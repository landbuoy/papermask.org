// Shared viewer for the papermask spaces. Each space page sets window.SPACE:
//
//   model       path to the .glb written by tools/rhino-to-space.mjs
//   floor       height of the walking surface (default 0)
//   start       { at: [x, z], lookAt: [x, y, z] } where visitors begin
//   focus       [x, y, z] center of the main piece, lit by the spotlight
//   background  color around the model
//   ceiling     height above which the overview cuts the model away
//   layers      per-layer overrides: color, roughness, castShadow, concrete (true, or a
//               height below which the layer is concrete, with colorAbove for the rest),
//               and cutAbove
//               (hides that layer above a height in the overview)
//   saturation  strength of the model's colors: 1 keeps them, 0 makes them gray
//   building    path to a module that builds architecture around the model (see additions.js)
//   hide        Rhino material or layer names to leave out, usually replaced by the building
//   pulp        { layers, except, dye } gives layers a paper pulp surface. `except` lists
//               Rhino material names to skip; dye runs from 0 (plain paper) to 1 (full color).
//
// Positions are meters with Y up. From Rhino inches: [x, z, -y] * 0.0254.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { makePulp } from './pulp.js?v=1';
import { makeConcrete, addDaylight, makeShafts, makeOutdoors } from './surfaces.js?v=3';

const cfg = window.SPACE || {};
const EYE = 1.524; // 5 feet
const RADIUS = 0.2;
const WALK = 2.6;
const CELL = 0.1;

const stage = document.getElementById('spaceStage');
const hint = document.getElementById('spaceHint');
const toggle = document.getElementById('spaceToggle');
const stick = document.getElementById('spaceStick');
const nub = document.getElementById('spaceStickNub');
const touch = matchMedia('(pointer: coarse)').matches || matchMedia('(hover: none)').matches;
document.body.classList.toggle('spaceTouch', touch);

const floorY = cfg.floor || 0;
const background = new THREE.Color(cfg.background || '#15121a');

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
} catch (e) {
  hint.textContent = 'this space needs WebGL, which your browser has turned off';
  throw e;
}
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = cfg.exposure || 1;
renderer.localClippingEnabled = true;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
stage.appendChild(renderer.domElement);
const canvas = renderer.domElement;

const scene = new THREE.Scene();
scene.background = background;
scene.fog = new THREE.Fog(background, 30, 90);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.35;
pmrem.dispose();

const camera = new THREE.PerspectiveCamera(65, 1, 0.05, 400);
camera.rotation.order = 'YXZ';

const orbit = new OrbitControls(camera, canvas);
orbit.enabled = false;
orbit.enableDamping = true;
orbit.maxPolarAngle = Math.PI * 0.49;
orbit.addEventListener('change', () => { dirty = true; });

let dirty = true;
let mode = 'walk';
let grid = null;
let bounds = new THREE.Box3();
const player = { x: 0, y: floorY, z: 0, yaw: 0, pitch: 0, stair: null };
const levels = new Map(); // floor height -> walkable grid
let stairs = [];
let lifts = [];
let keepOuts = [];
const LANE = 0.15; // body radius on stairs and in doorways
const keys = new Set();
const stickVec = { x: 0, y: 0 };
let cutaway = [];
let model = null;
let outdoors = []; // sky and light shafts, shown only while walking inside

// ---------- model ----------

function bake(mesh) {
  // Quantized meshes carry a transform; flatten them into plain world-space floats.
  const src = mesh.geometry;
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) {
    const a = src.getAttribute(name);
    if (!a) continue;
    const arr = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) arr[i * a.itemSize + k] = a.getComponent(i, k);
    out.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
  }
  if (src.index) out.setIndex(new THREE.BufferAttribute(Uint32Array.from(src.index.array), 1));
  out.applyMatrix4(mesh.matrixWorld);
  src.dispose();
  return out;
}

function layerOf(o) {
  for (; o; o = o.parent) if (o.userData && o.userData.layer) return o.userData.layer;
  return '';
}

// Pulls a color toward a middle gray of similar brightness.
function mute(color) {
  const s = cfg.saturation ?? 1;
  if (s === 1) return color;
  const c = color.getRGB({}, THREE.SRGBColorSpace);
  const gray = 0.5 + ((c.r * 0.3 + c.g * 0.59 + c.b * 0.11) - 0.5) * 0.6;
  const mix = (v) => THREE.MathUtils.clamp(gray + (v - gray) * s, 0, 1);
  return color.setRGB(mix(c.r), mix(c.g), mix(c.b), THREE.SRGBColorSpace);
}

function buildModel(gltf) {
  gltf.scene.updateMatrixWorld(true);
  const root = new THREE.Group();
  gltf.scene.traverse((o) => {
    if (!o.geometry) return;
    const layer = layerOf(o);
    const over = (cfg.layers && cfg.layers[layer]) || {};
    const geo = bake(o);
    let obj;
    if (o.isLine) {
      obj = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: over.color || mute(o.material.color.clone()) }));
    } else {
      const mat = o.material.clone();
      if (over.color) mat.color.set(over.color);
      else mute(mat.color);
      mat.roughness = over.roughness ?? Math.max(0.35, mat.roughness);
      // GLTFLoader turns depth writing off for blended materials. Nearly opaque ones
      // (Rhino's red plastic is 93%) are drawn solid, so depth writing has to come back.
      if (mat.opacity > 0.85) { mat.opacity = 1; mat.transparent = false; }
      mat.depthWrite = !mat.transparent;
      mat.side = THREE.DoubleSide;
      const pulp = cfg.pulp;
      if (pulp && pulp.layers.includes(layer) && !(pulp.except || []).includes(mat.name)) makePulp(mat, pulp.dye);
      if (over.concrete) makeConcrete(mat, over.concrete === true ? undefined : over.concrete, over.colorAbove);
      obj = new THREE.Mesh(geo, mat);
      obj.castShadow = over.castShadow ?? true;
      obj.receiveShadow = true;
    }
    obj.name = layer;
    if (over.cutAbove !== undefined) obj.userData.cut = new THREE.Plane(new THREE.Vector3(0, -1, 0), over.cutAbove);
    root.add(obj);
  });
  return root;
}

// ---------- collision ----------

function buildGrid(root, floorY) {
  const minX = bounds.min.x - 1, minZ = bounds.min.z - 1;
  const cell = Math.max(CELL, Math.max(bounds.max.x - minX, bounds.max.z - minZ) / 1500);
  const w = Math.ceil((bounds.max.x + 1 - minX) / cell), h = Math.ceil((bounds.max.z + 1 - minZ) / cell);
  const floor = new Uint8Array(w * h), solid = new Uint8Array(w * h);
  const col = (x) => Math.min(w - 1, Math.max(0, Math.floor((x - minX) / cell)));
  const row = (z) => Math.min(h - 1, Math.max(0, Math.floor((z - minZ) / cell)));
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const lo = floorY + 0.3, hi = floorY + 1.8;

  const mark = (x, y, z) => { if (y >= lo && y <= hi) solid[row(z) * w + col(x)] = 1; };
  const edge = (p, q) => {
    if (Math.max(p.y, q.y) < lo || Math.min(p.y, q.y) > hi) return;
    const n = Math.ceil(p.distanceTo(q) / (cell * 0.7)) || 1;
    for (let i = 0; i <= n; i++) { const t = i / n; mark(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t, p.z + (q.z - p.z) * t); }
  };

  for (const m of root.children) {
    if (!m.isMesh || m.userData.noCollide) continue;
    const pos = m.geometry.attributes.position, idx = m.geometry.index;
    const count = idx ? idx.count : pos.count;
    for (let i = 0; i < count; i += 3) {
      a.fromBufferAttribute(pos, idx ? idx.getX(i) : i);
      b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1);
      c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2);
      const y0 = Math.min(a.y, b.y, c.y), y1 = Math.max(a.y, b.y, c.y);
      if (y1 < floorY - 0.2 || y0 > hi) continue;

      if (y1 - y0 < 0.05 && Math.abs(y0 - floorY) < 0.2) {
        const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
        if (Math.abs(d) < 1e-9) continue;
        const c0 = col(Math.min(a.x, b.x, c.x)), c1 = col(Math.max(a.x, b.x, c.x));
        const r0 = row(Math.min(a.z, b.z, c.z)), r1 = row(Math.max(a.z, b.z, c.z));
        for (let r = r0; r <= r1; r++) for (let k = c0; k <= c1; k++) {
          const x = minX + (k + 0.5) * cell, z = minZ + (r + 0.5) * cell;
          const u = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / d;
          const v = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d;
          if (u >= -1e-4 && v >= -1e-4 && u + v <= 1.0001) floor[r * w + k] = 1;
        }
        continue;
      }
      if (y1 < lo) continue;
      edge(a, b); edge(b, c); edge(c, a);
      // Large upright triangles can span the body band without an edge crossing it.
      for (const y of [lo, (lo + hi) / 2, hi]) {
        const hits = [];
        for (const [p, q] of [[a, b], [b, c], [c, a]]) {
          if ((p.y - y) * (q.y - y) < 0) { const t = (y - p.y) / (q.y - p.y); hits.push([p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t]); }
        }
        if (hits.length === 2) {
          const [[x0, z0], [x1, z1]] = hits;
          const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / (cell * 0.7)) || 1;
          for (let s = 0; s <= n; s++) mark(x0 + ((x1 - x0) * s) / n, y, z0 + ((z1 - z0) * s) / n);
        }
      }
    }
  }


  for (const o of keepOuts) {
    if (Math.abs(o.y - floorY) > 0.01) continue;
    for (let r = row(o.z0); r <= row(o.z1); r++) for (let k = col(o.x0); k <= col(o.x1); k++) solid[r * w + k] = 1;
  }

  const hasFloor = floor.includes(1);
  const reach = Math.ceil(RADIUS / cell);
  const open = new Uint8Array(w * h);
  for (let r = reach; r < h - reach; r++) for (let k = reach; k < w - reach; k++) {
    let ok = 1;
    for (let dr = -reach; dr <= reach && ok; dr++) for (let dk = -reach; dk <= reach; dk++) {
      if (dr * dr + dk * dk > reach * reach) continue;
      const i = (r + dr) * w + k + dk;
      if (solid[i] || (hasFloor && !floor[i])) { ok = 0; break; }
    }
    open[r * w + k] = ok;
  }
  return { minX, minZ, cell, w, h, open, col, row };
}

const isOpen = (x, z) => grid.open[grid.row(z) * grid.w + grid.col(x)] === 1;

function tryMove(x, z) {
  const s = player.stair;
  if (s && s.lift && s.lift.moving) return false;
  if (s) {
    if (s.fits(x, z, player.y, LANE)) player.y = s.find(x, z, player.y).height(x, z);
    else {
      const here = s.find(player.x, player.z, player.y);
      if (!s.ends.includes(here)) return false;
      const level = levels.get(here.flat);
      if (!level.open[level.row(z) * level.w + level.col(x)]) return false;
      grid = level;
      player.stair = null;
      player.y = here.flat;
    }
    player.x = x; player.z = z;
    return true;
  }
  for (const st of stairs) {
    const p = st.find(x, z, player.y);
    if (p && st.ends.includes(p) && levels.get(p.flat) === grid && st.fits(x, z, player.y, LANE)) {
      player.stair = st;
      player.x = x; player.z = z;
      return true;
    }
  }
  if (!isOpen(x, z)) return false;
  player.x = x; player.z = z;
  return true;
}

function nearestOpen(x, z) {
  if (isOpen(x, z)) return [x, z];
  let best = [x, z], dist = Infinity;
  for (let r = 0; r < grid.h; r++) for (let k = 0; k < grid.w; k++) {
    if (!grid.open[r * grid.w + k]) continue;
    const px = grid.minX + (k + 0.5) * grid.cell, pz = grid.minZ + (r + 0.5) * grid.cell;
    const d = (px - x) ** 2 + (pz - z) ** 2;
    if (d < dist) { dist = d; best = [px, pz]; }
  }
  return best;
}

// ---------- lighting ----------

function addSun(day) {
  for (const m of model.children) {
    if (m.isMesh && m.material.isMeshStandardMaterial && !m.material.transparent) addDaylight(m.material, day);
  }
  const center = bounds.getCenter(new THREE.Vector3());
  const r = bounds.getSize(new THREE.Vector3()).length() / 2;
  const sun = new THREE.DirectionalLight(day.color, day.strength ?? 2);
  sun.target.position.copy(center);
  sun.position.copy(center).addScaledVector(day.sun, -r * 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: r * 0.5, far: r * 3.5 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);
  outdoors = [makeOutdoors(center, floorY), makeShafts(day)];
  scene.add(...outdoors);
  scene.fog = null;
}

function addLights(focus, day) {
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const span = Math.max(size.x, size.z);

  if (day) {
    scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d6d2, day.ambient ?? 1.2));
    addSun(day);
  } else scene.add(new THREE.HemisphereLight(0xfff4ec, 0x4a4250, 0.9));

  const fill = new THREE.DirectionalLight(day ? 0xffffff : 0xdfe6ff, day ? 0.5 : 0.7);
  fill.position.set(center.x + span * 0.4, 20, center.z - span * 0.5);
  fill.target.position.copy(center);
  scene.add(fill, fill.target);

  const top = Math.min((cfg.ceiling || floorY + 8) - 0.4, floorY + 6.8);
  const spot = new THREE.SpotLight(cfg.spotColor || 0xffe6d0, 90, 0, 0.8, 0.8, 1.6);
  spot.position.set(focus.x + 1.5, top, focus.z - 1.2);
  spot.target.position.set(focus.x, floorY, focus.z);
  spot.castShadow = true;
  spot.shadow.mapSize.set(2048, 2048);
  spot.shadow.camera.near = 0.5;
  spot.shadow.camera.far = 30;
  spot.shadow.bias = -0.0004;
  spot.shadow.normalBias = 0.02;
  scene.add(spot, spot.target);
  renderer.shadowMap.needsUpdate = true;
}

// ---------- views ----------

function setHint() {
  if (mode === 'walk' && player.stair && player.stair.lift) hint.textContent = player.stair.lift.ridden ? 'step out of the elevator' : 'stand inside the elevator to ride';
  else if (mode === 'walk') hint.textContent = touch ? 'drag to look · use the stick to walk' : 'drag to look · wasd / arrows to walk · shift to hurry';
  else hint.textContent = touch ? 'drag to turn · pinch to zoom' : 'drag to turn · scroll to zoom · right-drag to slide';
}

function placeCamera() {
  camera.position.set(player.x, player.y + EYE, player.z);
  camera.rotation.set(player.pitch, player.yaw, 0);
  dirty = true;
}

function setMode(next) {
  mode = next;
  const walk = mode === 'walk';
  orbit.enabled = !walk;
  renderer.clippingPlanes = walk ? [] : cutaway;
  for (const o of model.children) {
    if (o.userData.cut) o.material.clippingPlanes = walk ? [] : [o.userData.cut];
    if (o.userData.walkOnly) o.visible = walk;
  }
  for (const l of lifts) l.group.visible = walk;
  for (const o of outdoors) o.visible = walk;
  if (scene.fog) {
    scene.fog.near = walk ? 30 : 200;
    scene.fog.far = walk ? 90 : 400;
  }
  document.body.classList.toggle('spaceOverview', !walk);
  toggle.textContent = walk ? 'Overview' : 'Walk Inside';
  keys.clear();
  if (walk) placeCamera();
  else {
    const center = bounds.getCenter(new THREE.Vector3());
    center.y = floorY + 1;
    const size = bounds.getSize(new THREE.Vector3());
    const radius = Math.hypot(size.x, size.z) / 2;
    const fit = Math.min(THREE.MathUtils.degToRad(camera.fov) / 2, Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect));
    const dist = (radius / Math.sin(fit)) * 0.85;
    const dir = new THREE.Vector3(...(cfg.overviewFrom || [0.45, 0.75, -0.8])).normalize();
    orbit.target.copy(center);
    orbit.minDistance = 2;
    orbit.maxDistance = dist * 2.5;
    camera.position.copy(center).addScaledVector(dir, dist);
    orbit.update();
  }
  setHint();
  dirty = true;
}

// ---------- input ----------

let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  if (mode !== 'walk' || drag) return;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* pointer already released */ }
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const k = (THREE.MathUtils.degToRad(camera.fov) / innerHeight) * 1.3;
  player.yaw += (e.clientX - drag.x) * k;
  player.pitch = THREE.MathUtils.clamp(player.pitch + (e.clientY - drag.y) * k, -1.3, 1.3);
  drag.x = e.clientX; drag.y = e.clientY;
  placeCamera();
});
const endDrag = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

const MOVE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight'];
addEventListener('keydown', (e) => {
  if (mode !== 'walk' || e.ctrlKey || e.metaKey || e.altKey || !MOVE_KEYS.includes(e.code)) return;
  e.preventDefault();
  keys.add(e.code);
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

function moveStick(e) {
  const r = stick.getBoundingClientRect();
  let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  stickVec.x = x; stickVec.y = y;
  nub.style.transform = `translate(${x * 32}px, ${y * 32}px)`;
}
stick.addEventListener('pointerdown', (e) => { stick.setPointerCapture(e.pointerId); moveStick(e); });
stick.addEventListener('pointermove', (e) => { if (stick.hasPointerCapture(e.pointerId)) moveStick(e); });
stick.addEventListener('lostpointercapture', () => { stickVec.x = stickVec.y = 0; nub.style.transform = ''; });

toggle.addEventListener('click', () => { if (grid) setMode(mode === 'walk' ? 'overview' : 'walk'); toggle.blur(); });

function step(dt) {
  const on = (...c) => (c.some((k) => keys.has(k)) ? 1 : 0);
  const fwd = on('KeyW', 'ArrowUp') - on('KeyS', 'ArrowDown') - stickVec.y;
  const side = on('KeyD') - on('KeyA') + stickVec.x;
  const turn = on('ArrowLeft') - on('ArrowRight');
  if (!fwd && !side && !turn) return;
  player.yaw += turn * 1.8 * dt;
  const speed = (WALK * (on('ShiftLeft', 'ShiftRight') ? 2 : 1) * dt) / Math.max(1, Math.hypot(fwd, side));
  const s = Math.sin(player.yaw), c = Math.cos(player.yaw);
  const dx = (-s * fwd + c * side) * speed, dz = (-c * fwd - s * side) * speed;
  // Small substeps keep a fast stride from skipping over a stair entrance.
  const n = Math.ceil(Math.hypot(dx, dz) / 0.1) || 1;
  for (let i = 0; i < n; i++) {
    tryMove(player.x + dx / n, player.z);
    tryMove(player.x, player.z + dz / n);
  }
  placeCamera();
}

// ---------- elevators ----------

function updateLifts(dt) {
  for (const l of lifts) {
    const aboard = player.stair === l.route;
    if (aboard !== !!l.aboard) { l.aboard = aboard; l.wait = 0; if (!aboard) l.ridden = false; setHint(); }
    if (l.moving) {
      const d = l.target - l.y, v = 1.1 * dt;
      if (Math.abs(d) <= v) { l.y = l.target; l.moving = false; l.ridden = true; l.panel.visible = false; setHint(); }
      else l.y += Math.sign(d) * v;
      l.group.position.y = player.y = l.y;
      placeCamera();
    } else if (aboard) {
      const inside = player.x < l.cab.x1 - 0.35;
      l.wait = inside && !l.ridden ? l.wait + dt : 0;
      if (l.wait > 0.8) {
        l.target = l.stops.find((y) => y !== l.y);
        l.moving = true;
        l.panel.visible = true;
        dirty = true;
      }
    } else if (l.y !== player.y && l.stops.includes(player.y)) {
      // Call the cab to whichever floor the visitor is on.
      l.y = l.group.position.y = player.y;
      dirty = true;
    }
  }
}

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = camera.aspect < 1 ? 80 : 65;
  camera.updateProjectionMatrix();
  dirty = true;
}
addEventListener('resize', resize);
resize();

// ---------- start ----------

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
loader.load(cfg.model || 'model.glb', async (gltf) => {
  try {
    const root = (model = buildModel(gltf));
    scene.add(root);

    const colorOf = (c) => {
      const src = root.children.find((o) => o.material.name === c || o.name === c);
      return src ? src.material.color.clone() : new THREE.Color(c || '#888888');
    };
    let built = { meshes: [], routes: [], lifts: [], lights: [], keepOuts: [] };
    if (cfg.building) built = (await import(new URL(cfg.building, location.href).href)).build({ colorOf });
    const hide = cfg.hide || [];
    for (const o of [...root.children]) if (hide.includes(o.name) || hide.includes(o.material.name)) root.remove(o);
    for (const m of built.meshes) root.add(m);
    bounds.setFromObject(root);
    stairs = built.routes; lifts = built.lifts; keepOuts = built.keepOuts;
    for (const l of lifts) { l.group.position.y = l.y; scene.add(l.group); }
    for (const l of built.lights) scene.add(l);

    const heights = [floorY, ...stairs.flatMap((s) => s.ends.map((e) => e.flat)), ...lifts.flatMap((l) => l.stops)];
    for (const y of heights) if (!levels.has(y)) levels.set(y, buildGrid(root, y));
    grid = levels.get(floorY);

    const center = bounds.getCenter(new THREE.Vector3());
    const focus = new THREE.Vector3(...(cfg.focus || [center.x, floorY + 1.5, center.z]));
    addLights(focus, built.daylight);

    const start = cfg.start || { at: [center.x, center.z], lookAt: focus.toArray() };
    [player.x, player.z] = nearestOpen(...start.at);
    const [lx, ly, lz] = start.lookAt;
    player.yaw = Math.atan2(-(lx - player.x), -(lz - player.z));
    player.pitch = Math.atan2(ly - floorY - EYE, Math.hypot(lx - player.x, lz - player.z) || 1);

    cutaway = [new THREE.Plane(new THREE.Vector3(0, 1, 0), -(floorY - 0.4))];
    if (cfg.ceiling) cutaway.push(new THREE.Plane(new THREE.Vector3(0, -1, 0), cfg.ceiling));

    setMode('walk');
    toggle.hidden = false;

    let last = performance.now();
    renderer.setAnimationLoop((now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (mode === 'walk') { step(dt); updateLifts(dt); } else orbit.update();
      if (dirty) { renderer.render(scene, camera); dirty = false; }
    });
  } catch (e) { fail(e); }
}, (e) => {
  if (e.total) hint.textContent = `loading ${Math.round((e.loaded / e.total) * 100)}%`;
}, fail);

function fail(e) {
  console.error(e);
  hint.textContent = 'this space could not be loaded';
}

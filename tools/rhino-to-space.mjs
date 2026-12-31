// Converts the visible objects in a Rhino .3dm file into a .glb model for a papermask space.
//
//   cd tools
//   npm install                      (first time only)
//   node rhino-to-space.mjs "C:\path\to\model.3dm" puppet-dance
//
// Options:
//   --curves                 include curves as lines (left out by default)
//   --only "a,b"             use these layers instead of the layers saved as visible
//   --layer-colors           use layer colors instead of Rhino render materials
//   --out file.glb           write somewhere other than spaces/<name>/model.glb
//
// The output is in meters with Y up, and keeps the Rhino origin, so every space
// exported from the same master file lines up: Rhino (x, y, z) -> (x, z, -y).

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Document, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, simplify, meshopt, prune } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

const METERS = {
  Angstroms: 1e-10, Nanometers: 1e-9, Microns: 1e-6, Millimeters: 0.001, Centimeters: 0.01,
  Decimeters: 0.1, Meters: 1, Dekameters: 10, Hectometers: 100, Kilometers: 1000,
  Microinches: 2.54e-8, Mils: 2.54e-5, Inches: 0.0254, Feet: 0.3048, Yards: 0.9144, Miles: 1609.344,
};

function parseArgs(argv) {
  const opts = { curves: false, only: null, layerColors: false, out: null, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--curves') opts.curves = true;
    else if (a === '--layer-colors') opts.layerColors = true;
    else if (a === '--only') opts.only = argv[++i].split(',').map((s) => s.trim().toLowerCase());
    else if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else opts.files.push(a);
  }
  const [input, space] = opts.files;
  if (!input || (!space && !opts.out)) {
    console.error('Usage: node rhino-to-space.mjs <file.3dm> <space-name> [--curves] [--only "layer a,layer b"] [--layer-colors] [--out file.glb]');
    process.exit(1);
  }
  opts.input = path.resolve(input);
  opts.out = opts.out || path.join(here, '..', 'spaces', space, 'model.glb');
  return opts;
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const rgb8 = (c) => [c.r / 255, c.g / 255, c.b / 255];
const rgb1 = (c) => [c.r, c.g, c.b];
const hex = (c) => '#' + c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function multiply(a, b) {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
}
const determinant = (m) => m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);

function imageType(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  return null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rhino = await require('rhino3dm')();
  const model = rhino.File3dm.fromByteArray(new Uint8Array(fs.readFileSync(opts.input)));
  if (!model) throw new Error(`Could not read ${opts.input}`);

  const unitValue = model.settings().modelUnitSystem.value;
  const unitName = Object.keys(rhino.UnitSystem).find((k) => rhino.UnitSystem[k]?.value === unitValue);
  const scale = METERS[unitName] || 1;
  if (!METERS[unitName]) console.warn(`Warning: unknown units (${unitName}); treating them as meters.`);

  // Layers
  const layers = new Map();
  const layersById = new Map();
  const table = model.layers();
  for (let i = 0; i < table.count; i++) {
    const l = table.get(i);
    const layer = { name: l.fullPath, short: l.name, id: l.id, parentId: l.parentLayerId, visible: l.visible, color: rgb8(l.color), material: l.renderMaterialIndex };
    layers.set(l.index ?? i, layer);
    layersById.set(l.id, layer);
  }
  const chain = (l) => { const out = []; for (; l; l = layersById.get(l.parentId)) out.push(l); return out; };
  const layerOn = (l) => {
    if (!l) return false;
    if (opts.only) return chain(l).some((x) => opts.only.includes(x.name.toLowerCase()) || opts.only.includes(x.short.toLowerCase()));
    return chain(l).every((x) => x.visible);
  };

  const doc = new Document().setLogger(new Logger(Logger.Verbosity.ERROR));
  const buffer = doc.createBuffer();
  const scene = doc.createScene('space');
  const materials = new Map();
  const textures = new Map();
  const groups = new Map();
  const report = new Map();
  const count = (layer, key) => {
    if (!report.has(layer)) report.set(layer, { used: 0, curves: 0, skipped: 0, noMesh: 0 });
    report.get(layer)[key]++;
  };

  function loadTexture(file) {
    if (textures.has(file)) return textures.get(file);
    let buf = null;
    const embedded = model.getEmbeddedFileAsBase64(file);
    if (embedded) buf = Buffer.from(embedded, 'base64');
    else {
      const found = [file, path.join(path.dirname(opts.input), path.win32.basename(file))].find((f) => fs.existsSync(f));
      if (found) buf = fs.readFileSync(found);
    }
    const type = buf && imageType(buf);
    if (!type) console.warn(`Warning: texture not used (${buf ? 'only PNG and JPEG are supported' : 'file not found'}): ${file}`);
    const tex = type ? doc.createTexture(path.win32.basename(file)).setImage(new Uint8Array(buf)).setMimeType(type) : null;
    textures.set(file, tex);
    return tex;
  }

  function makeMaterial(key, { name, color, opacity = 1, roughness = 0.8, metalness = 0, emissive = [0, 0, 0], texture = null, uvw = null }) {
    if (materials.has(key)) return materials.get(key);
    const mat = doc.createMaterial(name)
      .setBaseColorFactor([...color.map(toLinear), opacity])
      .setRoughnessFactor(roughness)
      .setMetallicFactor(metalness)
      .setEmissiveFactor(emissive.map(toLinear))
      .setDoubleSided(true);
    if (opacity < 1) mat.setAlphaMode('BLEND');
    if (texture) mat.setBaseColorTexture(texture);
    const entry = { mat, texture, uvw };
    materials.set(key, entry);
    return entry;
  }

  function materialFor(attrs, layer, parent) {
    const src = attrs.materialSource.value;
    let index = layer.material;
    if (src === rhino.ObjectMaterialSource.MaterialFromObject.value) index = attrs.materialIndex;
    if (src === rhino.ObjectMaterialSource.MaterialFromParent.value && parent) return parent.material;

    const m = !opts.layerColors && index >= 0 ? model.materials().findIndex(index) : null;
    if (!m) {
      const cs = attrs.colorSource.value;
      let color = layer.color;
      if (cs === rhino.ObjectColorSource.ColorFromObject.value) color = rgb8(attrs.objectColor);
      if (cs === rhino.ObjectColorSource.ColorFromParent.value && parent) color = parent.color;
      return makeMaterial('c' + hex(color), { name: layer.name, color });
    }
    const key = 'm' + index;
    if (materials.has(key)) return materials.get(key);

    const pbr = m.physicallyBased();
    const spec = pbr.supported
      ? { color: rgb1(pbr.baseColor), opacity: pbr.opacity, roughness: pbr.roughness, metalness: pbr.metallic, emissive: rgb1(pbr.emissionColor) }
      : { color: rgb8(m.diffuseColor), opacity: 1 - m.transparency, roughness: 0.9 - 0.6 * Math.min(1, m.reflectivity), metalness: 0, emissive: rgb8(m.emissionColor) };
    const t = m.getTexture(rhino.TextureType.PBR_BaseColor) || m.getBitmapTexture();
    if (t && t.enabled && t.fileName) {
      spec.texture = loadTexture(t.fileName);
      if (spec.texture) { spec.color = [1, 1, 1]; spec.uvw = Array.from(t.uvwTransform.toFloatArray(true)); }
    }
    return makeMaterial(key, { name: m.name || key, ...spec });
  }

  function groupFor(layer, material, mode) {
    const key = `${layer.name}|${[...materials.values()].indexOf(material)}|${mode}`;
    if (!groups.has(key)) groups.set(key, { layer: layer.name, material, mode, pos: [], nor: [], uv: [], idx: [], n: 0 });
    return groups.get(key);
  }

  // Rhino point -> meters, Y up
  function place(m, x, y, z, out) {
    const X = m[0] * x + m[1] * y + m[2] * z + m[3];
    const Y = m[4] * x + m[5] * y + m[6] * z + m[7];
    const Z = m[8] * x + m[9] * y + m[10] * z + m[11];
    out.push(X * scale, Z * scale, -Y * scale);
  }

  function addMesh(g, mesh, m) {
    const b = mesh.toThreejsBuffers(false);
    const P = b.position, N = b.normal, I = b.index, UV = b.uv;
    const base = g.n, n = b.vertexCount;
    const uvw = g.material.uvw || IDENTITY;
    for (let i = 0; i < n; i++) {
      place(m, P[i * 3], P[i * 3 + 1], P[i * 3 + 2], g.pos);
      let nx = 0, ny = 0, nz = 1;
      if (N && N.length) {
        const x = N[i * 3], y = N[i * 3 + 1], z = N[i * 3 + 2];
        nx = m[0] * x + m[1] * y + m[2] * z; ny = m[4] * x + m[5] * y + m[6] * z; nz = m[8] * x + m[9] * y + m[10] * z;
        const len = Math.hypot(nx, ny, nz) || 1; nx /= len; ny /= len; nz /= len;
      }
      g.nor.push(nx, nz, -ny);
      if (g.material.texture) {
        const u = UV ? UV[i * 2] : 0, v = UV ? UV[i * 2 + 1] : 0;
        g.uv.push(uvw[0] * u + uvw[1] * v + uvw[3], 1 - (uvw[4] * u + uvw[5] * v + uvw[7]));
      }
    }
    const flip = determinant(m) < 0;
    for (let i = 0; i < I.length; i += 3) g.idx.push(base + I[i], base + I[i + (flip ? 2 : 1)], base + I[i + (flip ? 1 : 2)]);
    g.n += n;
  }

  function curvePoints(c) {
    if (typeof c.explode === 'function') return c.explode().flatMap((s, i) => curvePoints(s).slice(i ? 1 : 0));
    if (c.isLinear()) return [c.pointAtStart, c.pointAtEnd];
    const poly = c.isPolyline() ? c.tryGetPolyline() : null;
    if (poly && poly.count) return Array.from({ length: poly.count }, (_, i) => poly.get(i));
    const [t0, t1] = c.domain;
    const steps = Math.min(256, Math.max(16, c.spanCount * 8));
    return Array.from({ length: steps + 1 }, (_, i) => c.pointAt(t0 + ((t1 - t0) * i) / steps));
  }

  function meshesOf(geo, type) {
    const any = rhino.MeshType.Any;
    if (type === rhino.ObjectType.Mesh.value) return [geo];
    if (type === rhino.ObjectType.Extrusion.value) return [geo.getMesh(any)];
    if (type === rhino.ObjectType.Brep.value || type === rhino.ObjectType.Surface.value) {
      const faces = (type === rhino.ObjectType.Brep.value ? geo : geo.toBrep()).faces();
      return Array.from({ length: faces.count }, (_, i) => faces.get(i).getMesh(any));
    }
    if (type === rhino.ObjectType.SubD.value) return [null];
    return null;
  }

  function visit(obj, m, parent, depth) {
    const attrs = obj.attributes();
    const geo = obj.geometry();
    const layer = layers.get(attrs.layerIndex);
    if (!layer) return;
    if (attrs.mode.value === rhino.ObjectMode.Hidden.value || (!parent && !attrs.visible)) return;
    if (attrs.activeSpace.value === rhino.ActiveSpace.PageSpace.value) return;
    // Inside a block, geometry on the block's own layer follows the block.
    const visible = parent && (parent.layer === layer || opts.only) ? true : layerOn(layer);
    if (!visible) return;
    const top = parent ? parent.top : layer;
    const type = geo.objectType.value;

    if (type === rhino.ObjectType.InstanceReference.value) {
      const def = model.instanceDefinitions().findId(geo.parentIdefId);
      if (!def || depth > 16) { count(top.name, 'skipped'); return; }
      const xform = multiply(m, Array.from(geo.xform.toFloatArray(true)));
      const ctx = { layer, top, material: materialFor(attrs, layer, parent), color: rgb8(attrs.drawColor(model)) };
      for (const id of def.getObjectIds()) {
        const child = model.objects().findId(id);
        if (child) visit(child, xform, ctx, depth + 1);
      }
      return;
    }

    if (type === rhino.ObjectType.Curve.value) {
      count(top.name, 'curves');
      if (!opts.curves) return;
      const color = rgb8(attrs.drawColor(model));
      const g = groupFor(top, makeMaterial('l' + hex(color), { name: layer.name + ' lines', color }), 1);
      const pts = curvePoints(geo);
      pts.forEach((p, i) => { place(m, p[0], p[1], p[2], g.pos); if (i) g.idx.push(g.n + i - 1, g.n + i); });
      g.n += pts.length;
      return;
    }

    const meshes = meshesOf(geo, type);
    if (!meshes) { count(top.name, 'skipped'); return; }
    if (meshes.some((x) => !x)) count(top.name, 'noMesh');
    const usable = meshes.filter(Boolean);
    if (!usable.length) return;
    const g = groupFor(top, materialFor(attrs, layer, parent), 4);
    for (const mesh of usable) addMesh(g, mesh, m);
    count(top.name, 'used');
  }

  const objects = model.objects();
  for (let i = 0; i < objects.count; i++) {
    const obj = objects.get(i);
    if (!obj.attributes().isInstanceDefinitionObject) visit(obj, IDENTITY, null, 0);
  }

  const accessor = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const layerNodes = new Map();
  for (const g of groups.values()) {
    if (!g.idx.length) continue;
    if (!layerNodes.has(g.layer)) {
      const node = doc.createNode(g.layer).setExtras({ layer: g.layer });
      scene.addChild(node);
      layerNodes.set(g.layer, node);
    }
    const prim = doc.createPrimitive().setMode(g.mode).setMaterial(g.material.mat)
      .setAttribute('POSITION', accessor('VEC3', new Float32Array(g.pos)))
      .setIndices(accessor('SCALAR', new Uint32Array(g.idx)));
    if (g.mode === 4) prim.setAttribute('NORMAL', accessor('VEC3', new Float32Array(g.nor)));
    if (g.uv.length) prim.setAttribute('TEXCOORD_0', accessor('VEC2', new Float32Array(g.uv)));
    const mesh = doc.createMesh(g.material.mat.getName()).addPrimitive(prim);
    layerNodes.get(g.layer).addChild(doc.createNode(g.material.mat.getName()).setMesh(mesh).setExtras({ layer: g.layer }));
  }

  // Named views saved in Rhino travel with the model.
  const views = {};
  const named = model.namedViews();
  for (let i = 0; i < named.count; i++) {
    const v = named.get(i), vp = v.getViewport();
    const position = [], target = [];
    place(IDENTITY, ...vp.cameraLocation, position);
    place(IDENTITY, ...vp.targetPoint, target);
    views[v.name] = { position, target };
  }
  scene.setExtras({ source: path.basename(opts.input), units: unitName, views });

  let missing = 0;
  console.log(`${path.basename(opts.input)} (${unitName})`);
  for (const [name, r] of report) {
    missing += r.noMesh;
    const notes = [];
    if (r.curves) notes.push(`${r.curves} curves ${opts.curves ? 'included' : 'left out'}`);
    if (r.skipped) notes.push(`${r.skipped} unsupported objects left out`);
    if (r.noMesh) notes.push(`${r.noMesh} objects missing meshes`);
    console.log(`  ${name}: ${r.used} objects${notes.length ? ' (' + notes.join(', ') + ')' : ''}`);
  }
  if (missing) console.warn(`Warning: ${missing} objects have no saved render mesh. In Rhino, switch a viewport to Shaded, save without "Save Small", and convert again. SubD objects need to be turned into meshes first (Mesh command).`);
  if (!layerNodes.size) throw new Error('No visible geometry found.');

  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
  await doc.transform(
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio: 0, error: 0.0004 }),
    prune({ keepExtras: true }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  await io.write(opts.out, doc);
  console.log(`Wrote ${opts.out} (${(fs.statSync(opts.out).size / 1e6).toFixed(2)} MB)`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });

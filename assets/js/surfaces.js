// Concrete, glass, and daylight for the spaces. Positions are world meters;
// geometry is expected to be baked in world space, as space.js and additions.js do.

import * as THREE from 'three';

// Adds a shader change on top of any the material already has.
function patch(mat, key, fn) {
  const prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey();
  mat.onBeforeCompile = (shader, r) => { prev.call(mat, shader, r); fn(shader); };
  mat.customProgramCacheKey = () => `${prevKey}|${key}`;
  mat.needsUpdate = true;
  return mat;
}

function worldVaryings(shader) {
  if (shader.vertexShader.includes('vSurfPos')) return;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vSurfPos;\nvarying vec3 vSurfNormal;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurfPos = position;\nvSurfNormal = normal;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vSurfPos;\nvarying vec3 vSurfNormal;');
}

// ---------- concrete ----------

const SIZE = 512;

// Tileable value noise with `cells` lattice points across the texture.
function noise(rnd, cells) {
  const g = Float32Array.from({ length: cells * cells }, rnd);
  const out = new Float32Array(SIZE * SIZE);
  const s = (t) => t * t * (3 - 2 * t);
  for (let y = 0; y < SIZE; y++) {
    const fy = (y / SIZE) * cells, iy = Math.floor(fy), ty = s(fy - iy), jy = (iy + 1) % cells;
    for (let x = 0; x < SIZE; x++) {
      const fx = (x / SIZE) * cells, ix = Math.floor(fx), tx = s(fx - ix), jx = (ix + 1) % cells;
      const a = g[iy * cells + ix], b = g[iy * cells + jx], c = g[jy * cells + ix], d = g[jy * cells + jx];
      out[y * SIZE + x] = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }
  }
  return out;
}

function fbm(rnd, octaves) {
  const out = new Float32Array(SIZE * SIZE);
  let total = 0;
  for (const [cells, amp] of octaves) {
    const n = noise(rnd, cells);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
    total += amp;
  }
  return out.map((v) => Math.min(1, Math.max(0, 0.5 + (v / total - 0.5) * 2.2)));
}

let concreteMap = null;
function concreteTexture() {
  if (concreteMap) return concreteMap;
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const cloud = fbm(rnd, [[4, 1], [8, 0.7], [16, 0.5], [32, 0.3]]);
  const grain = fbm(rnd, [[32, 0.6], [64, 0.8], [128, 1], [256, 1]]);
  const pores = new Float32Array(SIZE * SIZE).fill(1);
  for (let i = 0; i < 900; i++) {
    const cx = Math.floor(rnd() * SIZE), cy = Math.floor(rnd() * SIZE), r = rnd() < 0.85 ? 1 : 2;
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
      const d = Math.hypot(x, y) / (r + 0.5);
      if (d < 1) pores[((cy + y + SIZE) % SIZE) * SIZE + ((cx + x + SIZE) % SIZE)] = d;
    }
  }
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < cloud.length; i++) {
    data[i * 4] = cloud[i] * 255;
    data[i * 4 + 1] = Math.min(1, grain[i] * 0.8 + rnd() * 0.2) * 255;
    data[i * 4 + 2] = pores[i] * 255;
    data[i * 4 + 3] = 255;
  }
  concreteMap = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  concreteMap.wrapS = concreteMap.wrapT = THREE.RepeatWrapping;
  concreteMap.magFilter = THREE.LinearFilter;
  concreteMap.minFilter = THREE.LinearMipmapLinearFilter;
  concreteMap.generateMipmaps = true;
  concreteMap.anisotropy = 8;
  concreteMap.needsUpdate = true;
  return concreteMap;
}

// Mottled concrete in the material's own color. `below` limits it to lower parts
// of a mesh, for layers that hold both a floor and a ceiling; `above` recolors the rest.
export function makeConcrete(mat, below = 1e4, above = mat.color) {
  const map = concreteTexture();
  const upper = new THREE.Color(above);
  mat.roughness = 0.75;
  mat.metalness = 0;
  return patch(mat, `concrete${below}`, (shader) => {
    worldVaryings(shader);
    shader.uniforms.concreteMap = { value: map };
    shader.uniforms.concreteAbove = { value: upper };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D concreteMap;\nuniform vec3 concreteAbove;')
      .replace('#include <color_fragment>', `#include <color_fragment>
float concreteTone = 0.5;
if (vSurfPos.y < ${below.toFixed(3)}) {
  vec3 n = abs(normalize(vSurfNormal));
  vec2 uv = n.y > 0.5 ? vSurfPos.xz : (n.x > n.z ? vSurfPos.zy : vSurfPos.xy);
  vec3 fine = texture2D(concreteMap, uv / 2.3).rgb;
  float broad = texture2D(concreteMap, mat2(0.8, 0.6, -0.6, 0.8) * uv / 7.1).r;
  concreteTone = fine.r * 0.55 + broad * 0.45;
  diffuseColor.rgb *= mix(0.8, 1.2, concreteTone) * mix(0.86, 1.14, fine.g) * mix(0.6, 1.0, fine.b);
} else diffuseColor.rgb = concreteAbove;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor + (concreteTone - 0.5) * 0.3, 0.3, 1.0);`);
  });
}

// ---------- glass ----------

export function makeGlass(color = '#cfe0e2') {
  const mat = new THREE.MeshStandardMaterial({
    color, roughness: 0.08, metalness: 0, transparent: true, opacity: 0.12,
    depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 1.5,
  });
  mat.forceSinglePass = true;
  return patch(mat, 'glass', (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
float facing = abs(dot(normalize(vViewPosition), normal));
diffuseColor.a = mix(0.5, diffuseColor.a, pow(facing, 0.6));
#include <opaque_fragment>`);
  });
}

// ---------- daylight ----------

const MAX_WINDOWS = 4;

// day: { windows: [{ min, max, inward }], sun: Vector3 (direction light travels),
//        color, inside: Box3, shade: Box3 (kept out of the daylight),
//        shelter: Box3 (area under a slab, where little daylight reaches) }
export function addDaylight(mat, day) {
  const n = Math.min(MAX_WINDOWS, day.windows.length);
  const uniforms = (day.uniforms ||= {
    dayMin: { value: day.windows.slice(0, n).map((w) => w.min) },
    dayMax: { value: day.windows.slice(0, n).map((w) => w.max) },
    dayIn: { value: day.windows.slice(0, n).map((w) => w.inward) },
    dayColor: { value: new THREE.Color(day.color).multiplyScalar(day.glow ?? 1) },
    dayInsideMin: { value: day.inside.min }, dayInsideMax: { value: day.inside.max },
    dayShadeMin: { value: day.shade.min }, dayShadeMax: { value: day.shade.max },
    dayShelterMin: { value: day.shelter.min }, dayShelterMax: { value: day.shelter.max },
  });
  return patch(mat, `day${n}`, (shader) => {
    worldVaryings(shader);
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 dayMin[${n}];
uniform vec3 dayMax[${n}];
uniform vec3 dayIn[${n}];
uniform vec3 dayColor, dayInsideMin, dayInsideMax, dayShadeMin, dayShadeMax, dayShelterMin, dayShelterMax;
float dayBox(vec3 p, vec3 lo, vec3 hi) {
  vec3 s = step(lo, p) * step(p, hi);
  return s.x * s.y * s.z;
}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
{
  vec3 wn = inverseTransformDirection(normal, viewMatrix);
  vec3 p = vSurfPos + wn * 0.05;
  float open = dayBox(p, dayInsideMin, dayInsideMax) * (1.0 - dayBox(p, dayShadeMin, dayShadeMax));
  if (open > 0.0) {
    float sum = 0.0;
    for (int i = 0; i < ${n}; i++) {
      vec3 c = (dayMin[i] + dayMax[i]) * 0.5;
      float depth = dot(p - c, dayIn[i]);
      if (depth <= 0.0) continue;
      vec3 q = mix(clamp(p, dayMin[i], dayMax[i]), c, 0.25);
      vec3 L = q - p;
      float d = length(L);
      float face = clamp(dot(wn, L / max(d, 0.001)) * 0.7 + 0.3, 0.0, 1.0);
      sum += face / (1.0 + d * d / 30.0);
    }
    sum *= mix(1.0, 0.25, dayBox(p, dayShelterMin, dayShelterMax));
    reflectedLight.indirectDiffuse += dayColor * sum * material.diffuseColor;
  }
}`);
  });
}

// Soft shafts of light falling inward from each pane.
export function makeShafts(day) {
  const pos = [], uv = [], fade = [];
  const sun = day.sun;
  for (const w of day.windows) {
    if (sun.dot(w.inward) <= 0.05) continue;
    const alongX = w.max.x - w.min.x > w.max.z - w.min.z;
    const len = alongX ? w.max.x - w.min.x : w.max.z - w.min.z;
    for (let i = 0; i < w.bays; i++) {
      const at = (f, y) => new THREE.Vector3(alongX ? w.min.x + len * f : w.min.x, y, alongX ? w.min.z : w.min.z + len * f);
      const f0 = (i + 0.06) / w.bays, f1 = (i + 0.94) / w.bays;
      const lo = w.min.y + 0.05, hi = w.max.y - 0.05;
      const corners = [at(f0, lo), at(f1, lo), at(f1, hi), at(f0, hi)];
      const reach = w.reach ?? 7;
      const far = corners.map((c) => c.clone().addScaledVector(sun, reach));
      for (let k = 0; k < 4; k++) {
        const j = (k + 1) % 4;
        const quad = [[corners[k], 0, 0], [corners[j], 1, 0], [far[j], 1, 1], [far[k], 0, 1]];
        for (const v of [0, 1, 2, 0, 2, 3]) {
          const [p, u, t] = quad[v];
          pos.push(p.x, p.y, p.z); uv.push(u, t); fade.push(w.shaft ?? 1);
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('strength', new THREE.Float32BufferAttribute(fade, 1));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: { tint: { value: new THREE.Color(day.color) }, amount: { value: day.shafts ?? 0.05 } },
    vertexShader: `
attribute float strength;
varying vec2 vUv; varying float vS; varying vec3 vW; varying vec3 vN;
void main() {
  vUv = uv; vS = strength; vW = position; vN = normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: `
uniform vec3 tint; uniform float amount;
varying vec2 vUv; varying float vS; varying vec3 vW; varying vec3 vN;
void main() {
  vec3 toEye = cameraPosition - vW;
  float dist = length(toEye);
  float facing = abs(dot(normalize(vN), toEye / dist));
  float a = sin(vUv.x * 3.14159) * pow(1.0 - vUv.y, 1.5) * smoothstep(0.0, 0.06, vUv.y);
  a *= smoothstep(0.05, 0.6, facing) * smoothstep(0.5, 3.0, dist);
  gl_FragColor = vec4(tint * a * amount * vS, 1.0);
}`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  }));
  mesh.renderOrder = 1;
  return mesh;
}

// Sky and ground seen through the windows.
export function makeOutdoors(center, floorY) {
  const group = new THREE.Group();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: `varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
varying vec3 vD;
void main() {
  float h = normalize(vD).y;
  vec3 horizon = vec3(1.25, 1.22, 1.18), zenith = vec3(0.5, 0.72, 1.05), ground = vec3(0.36, 0.37, 0.33);
  vec3 c = h > 0.0 ? mix(horizon, zenith, smoothstep(0.0, 0.35, h)) : mix(horizon * 0.8, ground, smoothstep(0.0, 0.08, -h));
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  }));
  sky.position.set(center.x, floorY + 3, center.z);
  sky.renderOrder = -10;
  group.add(sky);
  return group;
}

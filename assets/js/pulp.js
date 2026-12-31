// A paper pulp surface: lumpy, fibrous, matte. The texture is generated once and
// projected from three directions in world space, so models need no UVs.

import * as THREE from 'three';

const SIZE = 512;
const TILE = 0.22; // meters covered by one repeat of the texture
const PAPER = new THREE.Color('#efe6d6');

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas() {
  const c = document.createElement('canvas');
  c.width = c.height = SIZE;
  return c.getContext('2d', { willReadFrequently: true });
}

// Draws a shape again across each edge so the texture tiles.
function wrapped(x, y, r, draw) {
  for (const ox of [-SIZE, 0, SIZE]) for (const oy of [-SIZE, 0, SIZE]) {
    const px = x + ox, py = y + oy;
    if (px > -r && px < SIZE + r && py > -r && py < SIZE + r) draw(px, py);
  }
}

function blobs(ctx, rnd, count, rMin, rMax, alpha) {
  for (let i = 0; i < count; i++) {
    const x = rnd() * SIZE, y = rnd() * SIZE, r = rMin + rnd() * (rMax - rMin);
    const tone = rnd() < 0.5 ? 0 : 255;
    wrapped(x, y, r, (px, py) => {
      const g = ctx.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, `rgba(${tone},${tone},${tone},${alpha})`);
      g.addColorStop(1, `rgba(${tone},${tone},${tone},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(px - r, py - r, r * 2, r * 2);
    });
  }
}

function fibers(ctx, rnd, count, len, width, alpha) {
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const x = rnd() * SIZE, y = rnd() * SIZE, a = rnd() * Math.PI * 2, l = len * (0.4 + rnd());
    const bend = (rnd() - 0.5) * l * 0.6;
    const tone = rnd() < 0.55 ? 255 : 0;
    const dx = Math.cos(a) * l, dy = Math.sin(a) * l;
    ctx.strokeStyle = `rgba(${tone},${tone},${tone},${alpha})`;
    ctx.lineWidth = width * (0.6 + rnd() * 0.8);
    wrapped(x, y, l * 1.2, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.quadraticCurveTo(px + dx / 2 - Math.sin(a) * bend, py + dy / 2 + Math.cos(a) * bend, px + dx, py + dy);
      ctx.stroke();
    });
  }
}

// Wrapping box blur, so the softened texture still tiles.
function blur(src, r) {
  let a = src;
  for (const step of [1, SIZE]) {
    const b = new Float32Array(a.length);
    for (let line = 0; line < SIZE; line++) {
      const start = step === 1 ? line * SIZE : line;
      for (let i = 0; i < SIZE; i++) {
        let sum = 0;
        for (let k = -r; k <= r; k++) sum += a[start + ((i + k + SIZE) % SIZE) * step];
        b[start + i * step] = sum / (2 * r + 1);
      }
    }
    a = b;
  }
  return a;
}

function channel(draw, soften = 0) {
  const ctx = canvas();
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, SIZE, SIZE);
  draw(ctx);
  const d = ctx.getImageData(0, 0, SIZE, SIZE).data;
  let out = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4];
  if (soften) out = blur(out, soften);
  // Normalize by spread so one stray bright spot doesn't flatten the rest.
  let mean = 0, sq = 0;
  for (const v of out) mean += v / out.length;
  for (const v of out) sq += ((v - mean) ** 2) / out.length;
  const sd = Math.sqrt(sq) || 1;
  return out.map((v) => Math.min(1, Math.max(0, 0.5 + (v - mean) / (sd * 4.5))));
}

let texture = null;
function pulpTexture() {
  if (texture) return texture;
  const rnd = random(7);
  const lumps = channel((ctx) => {
    blobs(ctx, rnd, 300, 16, 40, 0.25);   // clumps
    blobs(ctx, rnd, 2200, 4, 11, 0.3);    // crumbs
  }, 2);
  const fuzz = channel((ctx) => {
    blobs(ctx, rnd, 5000, 1.5, 4, 0.3);
    fibers(ctx, rnd, 5000, 10, 1.2, 0.18);
  });
  const mottle = channel((ctx) => {
    blobs(ctx, rnd, 120, 30, 90, 0.25);   // uneven dye
    blobs(ctx, rnd, 700, 6, 16, 0.2);
  }, 2);
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < lumps.length; i++) {
    data[i * 4] = (lumps[i] * 0.75 + fuzz[i] * 0.25) * 255;
    data[i * 4 + 1] = mottle[i] * 255;
    data[i * 4 + 2] = fuzz[i] * 255;
    data[i * 4 + 3] = 255;
  }
  texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

// dye: 0 is plain paper, 1 is the model's full color.
export function makePulp(mat, dye = 0.5) {
  const map = pulpTexture();
  // Mix in sRGB so dark hues like blue don't wash out faster than yellow.
  const c = mat.color.getRGB({}, THREE.SRGBColorSpace), p = PAPER.getRGB({}, THREE.SRGBColorSpace);
  const mix = (k) => p[k] + (c[k] - p[k]) * dye;
  mat.color.setRGB(mix('r'), mix('g'), mix('b'), THREE.SRGBColorSpace);
  mat.roughness = 1;
  mat.metalness = 0;
  mat.envMapIntensity = 0.5;
  mat.customProgramCacheKey = () => 'pulp';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.pulpMap = { value: map };
    shader.uniforms.pulpPaper = { value: PAPER };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPulpPos;\nvarying vec3 vPulpNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPulpPos = position;\nvPulpNormal = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D pulpMap;
uniform vec3 pulpPaper;
varying vec3 vPulpPos;
varying vec3 vPulpNormal;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 pulpW = pow(abs(normalize(vPulpNormal)), vec3(4.0));
pulpW /= pulpW.x + pulpW.y + pulpW.z;
vec3 pulpP = vPulpPos / ${TILE.toFixed(3)};
vec3 pulp = texture2D(pulpMap, pulpP.zy).rgb * pulpW.x
          + texture2D(pulpMap, pulpP.xz).rgb * pulpW.y
          + texture2D(pulpMap, pulpP.xy).rgb * pulpW.z;
// A coarser, skewed sample keeps the mottling visible from across the room.
vec2 coarse = texture2D(pulpMap, vec2(vPulpPos.x + vPulpPos.z * 0.7, vPulpPos.y - vPulpPos.z * 0.4) * 0.9).rg;
float pulpH = pulp.r * 0.7 + coarse.r * 0.3;
float pale = smoothstep(0.35, 0.9, pulp.g * 0.5 + coarse.g * 0.5);
diffuseColor.rgb = mix(diffuseColor.rgb, pulpPaper, pale * 0.4 + smoothstep(0.6, 1.0, pulp.b) * 0.25);
diffuseColor.rgb *= mix(0.6, 1.2, pulpH) * mix(0.85, 1.1, pulp.b);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  float h = pulp.r * 0.0025 + coarse.r * 0.006;
  vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
  vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
  float det = dot(sx, r1) * faceDirection;
  vec3 grad = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  normal = normalize(abs(det) * normal - grad);
}`);
  };
  return mat;
}

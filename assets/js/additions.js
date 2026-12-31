// Tools for building architecture in code around a space's Rhino model.
// A space's building module calls these with plan coordinates in Rhino inches
// (x east, y north, z up) and returns what it built.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeConcrete, makeGlass } from './surfaces.js?v=3';

export const IN = 0.0254;
const RISER = 7;
const RAIL = 38;

// Rhino inches -> three.js meters
const wx = (x) => x * IN, wy = (z) => z * IN, wz = (y) => -y * IN;

function boxGeo(x0, y0, z0, x1, y1, z1) {
  const [a, b] = [Math.min(x0, x1), Math.max(x0, x1)], [c, d] = [Math.min(y0, y1), Math.max(y0, y1)];
  return new THREE.BoxGeometry((b - a) * IN, (z1 - z0) * IN, (d - c) * IN)
    .translate(wx((a + b) / 2), wy((z0 + z1) / 2), wz((c + d) / 2));
}

function barGeo(w, h, a, b) {
  const A = new THREE.Vector3(wx(a[0]), wy(a[2]), wz(a[1])), B = new THREE.Vector3(wx(b[0]), wy(b[2]), wz(b[1]));
  const g = new THREE.BoxGeometry(w * IN, h * IN, A.distanceTo(B));
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), B.clone().sub(A).normalize()));
  const c = A.add(B).multiplyScalar(0.5);
  return g.translate(c.x, c.y, c.z);
}

export function createBuilder(styles) {
  const batches = new Map();
  const routes = [];
  const lifts = [];
  const lights = [];
  const keepOuts = [];
  const windows = [];
  let daylight = null;
  const rect = ([x0, y0, z0, x1, y1, z1]) => new THREE.Box3(new THREE.Vector3(wx(x0), wy(z0), wz(y1)), new THREE.Vector3(wx(x1), wy(z1), wz(y0)));

  const add = (style, geo) => {
    if (!batches.has(style)) batches.set(style, []);
    batches.get(style).push(geo);
  };

  const b = {
    box(style, x0, y0, z0, x1, y1, z1) {
      if (Math.abs(x1 - x0) < 0.01 || Math.abs(y1 - y0) < 0.01 || z1 - z0 < 0.01) return;
      add(style, boxGeo(x0, y0, z0, x1, y1, z1));
    },

    // A wall filling the rectangle, with openings [{ from, to, z0, z1 }] measured along its length.
    wall(style, x0, y0, x1, y1, z0, z1, openings = []) {
      const alongX = x1 - x0 > y1 - y0;
      const [s0, s1] = alongX ? [x0, x1] : [y0, y1];
      const seg = (a, c, lo, hi) => (alongX ? b.box(style, a, y0, lo, c, y1, hi) : b.box(style, x0, a, lo, x1, c, hi));
      const cuts = [...new Set([s0, s1, ...openings.flatMap((o) => [o.from, o.to])])].sort((p, q) => p - q);
      for (let i = 0; i < cuts.length - 1; i++) {
        const a = cuts[i], c = cuts[i + 1];
        const holes = openings.filter((o) => o.from <= a && o.to >= c).sort((p, q) => p.z0 - q.z0);
        let z = z0;
        for (const o of holes) { seg(a, c, z, o.z0); z = Math.max(z, o.z1); }
        seg(a, c, z, z1);
      }
    },

    // A framed glass wall along the line from (x0, y0) to (x1, y1).
    // `light` names the side daylight enters toward ('n', 's', 'e', 'w') for exterior glass.
    glaze(style, frame, [x0, y0], [x1, y1], z0, z1, { openings = [], bay = 57.5, light, reach } = {}) {
      const alongX = y0 === y1;
      const [s0, s1] = alongX ? [x0, x1] : [y0, y1];
      const at = (t) => (alongX ? [x0, y0 - t, x1, y0 + t] : [x0 - t, y0, x0 + t, y1]);
      const seg = (st, a, c, lo, hi, t) => (alongX ? b.box(st, a, y0 - t, lo, c, y0 + t, hi) : b.box(st, x0 - t, a, lo, x0 + t, c, hi));
      const f = 2.5, t = 1.25;
      b.wall(style, ...at(0.25), z0, z1, openings);
      const run = (a, c) => {
        seg(frame, a, c, z0, z0 + f, t);
        const n = Math.max(1, Math.round((c - a) / bay));
        for (let i = 0; i <= n; i++) {
          const s = Math.min(c - f / 2, Math.max(a + f / 2, a + ((c - a) * i) / n));
          seg(frame, s - f / 2, s + f / 2, z0, z1, t);
        }
      };
      seg(frame, s0, s1, z1 - f, z1, t);
      let s = s0;
      for (const o of [...openings].sort((p, q) => p.from - q.from)) {
        run(s, o.from);
        seg(frame, o.from, o.to, o.z1, o.z1 + f, t);
        s = o.to;
      }
      run(s, s1);
      if (light) {
        const box = rect([x0, y0, z0, x1, y1, z1]);
        const [dx, dy] = { n: [0, 1], s: [0, -1], e: [1, 0], w: [-1, 0] }[light];
        windows.push({ min: box.min, max: box.max, inward: new THREE.Vector3(dx, 0, -dy), bays: Math.max(1, Math.round((s1 - s0) / bay)), reach: reach && reach * IN });
      }
    },

    // A framed glass door leaf, hinged like leaf().
    glassLeaf(style, frame, x, y, dx, dy, len, z, h = 84) {
      b.leaf(style, x, y, dx, dy, len, z, h);
      const part = (a, c, lo, hi) => {
        const ax = x + dx * a, ay = y + dy * a, cx = x + dx * c, cy = y + dy * c;
        if (dx) b.box(frame, ax, y - 1.2, z + lo, cx, y + 1.2, z + hi);
        else b.box(frame, x - 1.2, ay, z + lo, x + 1.2, cy, z + hi);
      };
      part(0, 2.5, 0, h); part(len - 2.5, len, 0, h);
      part(0, len, 0, 6); part(0, len, h - 2.5, h); part(0, len, 40, 42);
    },

    // Daylight through the exterior glazing. `sun` is the direction [x, y, z] the
    // light travels; boxes are [x0, y0, z0, x1, y1, z1].
    daylight({ sun, inside, shade, shelter, ...rest }) {
      daylight = { ...rest, windows, sun: new THREE.Vector3(sun[0], sun[2], -sun[1]).normalize(), inside: rect(inside), shade: rect(shade), shelter: rect(shelter) };
    },

    // A door leaf hinged at (x, y), extending `len` in direction (dx, dy).
    leaf(style, x, y, dx, dy, len, z, h = 84) {
      const t = 1;
      const ex = x + dx * len, ey = y + dy * len;
      if (dx) b.box(style, x, y - t, z, ex, y + t, z + h);
      else b.box(style, x - t, y, z, x + t, ey, z + h);
    },

    column(style, x, y, r, z0, z1) {
      add(style, new THREE.CylinderGeometry(r * IN, r * IN, (z1 - z0) * IN, 20).translate(wx(x), wy((z0 + z1) / 2), wz(y)));
    },

    ibeam(style, x, y, z0, z1) {
      b.box(style, x - 7, y - 7, z0, x + 7, y - 5.5, z1);
      b.box(style, x - 7, y + 5.5, z0, x + 7, y + 7, z1);
      b.box(style, x - 0.6, y - 6, z0, x + 0.6, y + 6, z1);
    },

    // A horizontal I-beam centered on the line from (x0, y0) to (x1, y1), hanging below `top`.
    beam(style, [x0, y0], [x1, y1], top, depth = 14, width = 10) {
      const part = (half, lo, hi) => (y0 === y1
        ? b.box(style, x0, y0 - half, lo, x1, y0 + half, hi)
        : b.box(style, x0 - half, y0, lo, x0 + half, y1, hi));
      const t = 1.25;
      part(width / 2, top - t, top);
      part(width / 2, top - depth, top - depth + t);
      part(0.4, top - depth + t, top - t);
    },

    rail(style, a, c) {
      const up = (p, h) => [p[0], p[1], p[2] + h];
      add(style, barGeo(2, 2, up(a, RAIL), up(c, RAIL)));
      add(style, barGeo(1.2, 1.2, up(a, RAIL / 2), up(c, RAIL / 2)));
      const n = Math.max(1, Math.round(Math.hypot(c[0] - a[0], c[1] - a[1]) / 40));
      for (let i = 0; i <= n; i++) {
        const f = i / n, x = a[0] + (c[0] - a[0]) * f, y = a[1] + (c[1] - a[1]) * f, z = a[2] + (c[2] - a[2]) * f;
        b.box(style, x - 0.8, y - 0.8, z, x + 0.8, y + 0.8, z + RAIL);
      }
    },

    // Blocks ordinary walking on the floor at height z (routes still pass).
    keepOut([x0, y0, x1, y1], z) {
      keepOuts.push({ x0: wx(x0), x1: wx(x1), z0: wz(y1), z1: wz(y0), y: wy(z) });
    },

    light(x, y, z, intensity = 12, range = 400) {
      const l = new THREE.PointLight(0xfff0e0, intensity, range * IN, 1.4);
      l.position.set(wx(x), wy(z), wz(y));
      lights.push(l);
    },

    // A walkable route through touching rectangles. Each part is
    // { area: [x0, y0, x1, y1], z: h | [low, high], up: 'n'|'s'|'e'|'w', rail: 'nsew', draw: false }
    // The first and last parts are flat and overlap the floors they join.
    route(style, railStyle, parts) {
      const out = parts.map((p) => {
        const [x0, y0, x1, y1] = p.area;
        const [za, zb] = Array.isArray(p.z) ? p.z : [p.z, p.z];
        const dir = p.up || 'e';
        const alongX = dir === 'e' || dir === 'w';
        const fwd = dir === 'e' || dir === 'n';
        const len = alongX ? x1 - x0 : y1 - y0, wid = alongX ? y1 - y0 : x1 - x0;
        const at = (s, t) => {
          const u = fwd ? s : len - s;
          return alongX ? [x0 + u, y0 + t] : [x0 + t, y0 + u];
        };
        const height = (x, y) => {
          const u = alongX ? x - x0 : y - y0;
          return za + (zb - za) * Math.min(1, Math.max(0, (fwd ? u : len - u) / len));
        };
        if (p.draw !== false) {
          const rise = zb - za;
          if (rise > 0) {
            const n = Math.max(1, Math.round(rise / RISER)), d = len / n;
            for (let i = 0; i < n; i++) {
              const top = za + (rise * (i + 1)) / n;
              const [ax, ay] = at(i * d, 0), [cx, cy] = at((i + 1) * d, wid);
              b.box(style, ax, ay, Math.max(0, top - rise / n - 5), cx, cy, top);
            }
          } else b.box(style, x0, y0, za - 8, x1, y1, za);
        }
        for (const side of p.rail || '') {
          const e = 1.5;
          const [ax, ay, cx, cy] = { w: [x0 + e, y0, x0 + e, y1], e: [x1 - e, y0, x1 - e, y1], s: [x0, y0 + e, x1, y0 + e], n: [x0, y1 - e, x1, y1 - e] }[side];
          b.rail(railStyle, [ax, ay, height(ax, ay)], [cx, cy, height(cx, cy)]);
        }
        return { x0: wx(x0), x1: wx(x1), z0: wz(y1), z1: wz(y0), flat: za === zb ? wy(za) : null, height: (x, z) => wy(height(x / IN, -z / IN)) };
      });
      routes.push(makeRoute(out));
    },

    // An elevator cab that carries whoever stands in it to the other stop.
    // cab and door are [x0, y0, x1, y1]; the door is on the cab's east side.
    lift({ cab, door, stops, style, doorStyle }) {
      const [x0, y0, x1, y1] = cab;
      const group = new THREE.Group();
      const g = [];
      const t = 2, h = 100;
      g.push(boxGeo(x0, y0, -4, x1, y1, 0), boxGeo(x0, y0, h, x1, y1, h + 4));
      g.push(boxGeo(x0 - t, y0 - t, 0, x0, y1 + t, h), boxGeo(x0, y0 - t, 0, x1, y0, h), boxGeo(x0, y1, 0, x1, y1 + t, h));
      g.push(boxGeo(x1, y0, 0, x1 + t, door[1], h), boxGeo(x1, door[3], 0, x1 + t, y1, h), boxGeo(x1, door[1], 84, x1 + t, door[3], h));
      const shell = new THREE.Mesh(mergeGeometries(g), material(styles[style]));
      const lamp = new THREE.Mesh(boxGeo(x0 + 30, y0 + 20, h - 1, x1 - 30, y1 - 20, h), new THREE.MeshBasicMaterial({ color: 0xfff1dc }));
      const panel = new THREE.Mesh(boxGeo(x1 + 2, door[1], 0, x1 + 4, door[3], 84), material(styles[doorStyle]));
      panel.visible = false;
      group.add(shell, lamp, panel);
      group.userData.walkOnly = true;

      const rect = ([a, c, d, e]) => ({ x0: wx(a), x1: wx(d), z0: wz(e), z1: wz(c) });
      const lift = { group, panel, stops: stops.map(wy), y: wy(stops[0]), cab: rect(cab), door: rect(door) };
      const part = (r) => ({ ...r, get flat() { return lift.y; }, height: () => lift.y });
      lift.route = makeRoute([part(lift.door), part(lift.cab)]);
      lift.route.ends = [lift.route.parts[0]];
      lift.route.lift = lift;
      lifts.push(lift);
      routes.push(lift.route);
    },

    finish() {
      const meshes = [];
      for (const [name, geos] of batches) {
        const s = styles[name];
        const m = new THREE.Mesh(mergeGeometries(geos), material(s));
        geos.forEach((g) => g.dispose());
        m.name = name;
        m.receiveShadow = !s.glass;
        m.castShadow = !!daylight && !s.glass;
        if (s.glass) m.renderOrder = 2;
        if (s.collide === false) m.userData.noCollide = true;
        if (s.walkOnly) m.userData.walkOnly = true;
        if (s.cutAbove !== undefined) m.userData.cut = new THREE.Plane(new THREE.Vector3(0, -1, 0), wy(s.cutAbove));
        meshes.push(m);
      }
      return { meshes, routes, lifts, lights, keepOuts, daylight };
    },
  };
  return b;
}

function material(s) {
  if (s.glass) return makeGlass(s.color);
  const m = new THREE.MeshStandardMaterial({ color: s.color, roughness: s.roughness ?? 0.85, metalness: s.metalness ?? 0 });
  return s.concrete ? makeConcrete(m) : m;
}

function makeRoute(parts) {
  // Parts may pass over one another, so pick the one closest in height to `y`.
  const find = (x, z, y) => {
    let best = null, gap = 0.5;
    for (const p of parts) {
      if (x < p.x0 || x > p.x1 || z < p.z0 || z > p.z1) continue;
      const d = Math.abs(p.height(x, z) - y);
      if (d < gap) { gap = d; best = p; }
    }
    return best;
  };
  const ring = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
  return {
    parts, find,
    ends: [parts[0], parts[parts.length - 1]],
    fits: (x, z, y, r) => !!find(x, z, y) && ring.every(([dx, dz]) => find(x + dx * r, z + dz * r, y)),
  };
}

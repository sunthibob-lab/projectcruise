import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { extrudeProfile } from '../vehicle/CarVisual.js';

/**
 * Low-poly bodies for the traffic types. Each model is a few merged geometries
 * drawn instanced: `paint` (tinted per car), `detail` (glass, trim, lamps),
 * `lights` (brake lights), `sigL` / `sigR` (turn signals) and an optional light bar.
 * Body space: forward is -z, wheel mounts come from the physics config.
 */
export function part(geo, color, { x = 0, y = 0, z = 0, rx = 0, ry = 0 } = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  g.clearGroups();
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
const box = (w, h, d, color, o) => part(new THREE.BoxGeometry(w, h, d), color, o);

const GLASS = 0x27333f, TRIM = 0x1e2024, LAMP = 0xfff4d6, RED = 0xff2a18, AMBER = 0xffa31a;

/** A pillar from (ax, ay) to (bx, by) in the side profile (x forward, y up). */
function pillar(ax, ay, bx, by, xs, th = 0.06) {
  const len = Math.hypot(bx - ax, by - ay);
  const rx = Math.atan2(ax - bx, by - ay); // top leans toward the rear (+z)
  return xs.map((x) => box(th, len, th, 0xffffff, { x, y: (ay + by) / 2, z: -(ax + bx) / 2, rx }));
}

/**
 * spec: { width, lower, glass: { profile, width }, roof: { w, y, z, len },
 *   pillars: [[ax,ay,bx,by]...], pillarX, head: { x, y, z }, tail: { x, y, z, w, h },
 *   paint: [geo], detail: [geo], sig: { x, front, rear, y }, bar: { y, z } }
 */
function build(s) {
  const paint = [part(extrudeProfile(s.lower, s.width, 0.05), 0xffffff)];
  if (s.roof) paint.push(box(s.roof.w, 0.05, s.roof.len, 0xffffff, { y: s.roof.y, z: s.roof.z }));
  for (const p of s.pillars || []) paint.push(...pillar(...p, [-s.pillarX, s.pillarX]));
  paint.push(...(s.paint || []));
  const detail = [];
  if (s.glass) detail.push(part(extrudeProfile(s.glass.profile, s.glass.width, 0.03), GLASS));
  const h = s.head, t = s.tail;
  detail.push(
    box(s.width * 0.9, 0.14, 0.1, TRIM, { y: h.y - 0.28, z: h.z + 0.04 }),
    box(s.width * 0.9, 0.16, 0.1, TRIM, { y: t.y - 0.32, z: t.z - 0.0 }),
    box(0.34, 0.09, 0.05, LAMP, { x: -h.x, y: h.y, z: h.z }),
    box(0.34, 0.09, 0.05, LAMP, { x: h.x, y: h.y, z: h.z }),
    ...(s.detail || []),
  );
  const lights = [
    box(t.w, t.h, 0.05, RED, { x: -t.x, y: t.y, z: t.z + 0.02 }),
    box(t.w, t.h, 0.05, RED, { x: t.x, y: t.y, z: t.z + 0.02 }),
  ];
  const sg = s.sig;
  const lamp = (x, z) => box(0.2, 0.08, 0.06, AMBER, { x, y: sg.y, z });
  const out = {
    paint: mergeGeometries(paint),
    detail: mergeGeometries(detail),
    lights: mergeGeometries(lights),
    sigL: mergeGeometries([lamp(-sg.x, sg.front), lamp(-sg.x, sg.rear)]),
    sigR: mergeGeometries([lamp(sg.x, sg.front), lamp(sg.x, sg.rear)]),
  };
  if (s.bar) {
    out.barL = mergeGeometries([box(0.5, 0.1, 0.22, 0xffffff, { x: -0.3, y: s.bar.y, z: s.bar.z })]);
    out.barR = mergeGeometries([box(0.5, 0.1, 0.22, 0xffffff, { x: 0.3, y: s.bar.y, z: s.bar.z })]);
    out.barBase = mergeGeometries([box(1.3, 0.05, 0.3, TRIM, { y: s.bar.y - 0.07, z: s.bar.z })]);
  }
  return out;
}

const SEDAN = () => build({
  width: 1.78,
  lower: [[-2.12, -0.3], [2.06, -0.3], [2.16, -0.04], [2.0, 0.16], [1.05, 0.27], [-1.65, 0.3], [-2.1, 0.26], [-2.16, -0.06]],
  glass: { profile: [[1.0, 0.26], [0.3, 0.76], [-0.9, 0.78], [-1.6, 0.3]], width: 1.5 },
  roof: { w: 1.4, y: 0.79, z: 0.25, len: 1.25 },
  pillars: [[1.0, 0.26, 0.3, 0.76]],
  pillarX: 0.72,
  head: { x: 0.62, y: 0.07, z: -2.14 },
  tail: { x: 0.6, y: 0.12, z: 2.18, w: 0.4, h: 0.1 },
  sig: { x: 0.72, y: 0.07, front: -2.12, rear: 2.17 },
});

const SUV = () => build({
  width: 1.9,
  lower: [[-2.3, -0.3], [2.25, -0.3], [2.36, -0.05], [2.2, 0.3], [1.35, 0.44], [-2.2, 0.46], [-2.34, 0.3], [-2.36, -0.05]],
  glass: { profile: [[1.25, 0.44], [0.7, 1.1], [-2.0, 1.12], [-2.3, 0.46]], width: 1.76 },
  roof: { w: 1.7, y: 1.14, z: 0.72, len: 2.72 },
  pillars: [[1.25, 0.44, 0.7, 1.1], [-1.0, 0.44, -1.0, 1.1]],
  pillarX: 0.85,
  paint: [
    box(0.06, 0.06, 2.4, 0x1e2024, { x: -0.78, y: 1.2, z: 0.7 }),
    box(0.06, 0.06, 2.4, 0x1e2024, { x: 0.78, y: 1.2, z: 0.7 }),
  ],
  detail: [box(1.0, 0.22, 0.05, TRIM, { y: 0.08, z: -2.37 })],
  head: { x: 0.68, y: 0.14, z: -2.36 },
  tail: { x: 0.7, y: 0.2, z: 2.36, w: 0.34, h: 0.22 },
  sig: { x: 0.78, y: 0.14, front: -2.35, rear: 2.35 },
});

const PICKUP = () => build({
  width: 1.96,
  lower: [[-2.66, -0.3], [2.55, -0.3], [2.68, -0.05], [2.5, 0.3], [1.6, 0.45], [-0.5, 0.46], [-0.55, 0.2], [-2.6, 0.2], [-2.66, -0.05]],
  glass: { profile: [[0.95, 0.46], [0.45, 1.08], [-0.45, 1.1], [-0.6, 0.46]], width: 1.8 },
  roof: { w: 1.7, y: 1.12, z: 0.0, len: 0.98 },
  pillars: [[0.95, 0.46, 0.45, 1.08]],
  pillarX: 0.87,
  paint: [
    box(0.08, 0.34, 2.05, 0xffffff, { x: -0.93, y: 0.37, z: 1.55 }),
    box(0.08, 0.34, 2.05, 0xffffff, { x: 0.93, y: 0.37, z: 1.55 }),
    box(1.9, 0.34, 0.08, 0xffffff, { y: 0.37, z: 2.62 }),
    box(1.9, 0.34, 0.08, 0xffffff, { y: 0.37, z: 0.58 }),
  ],
  detail: [box(1.7, 0.03, 1.9, 0x2a2c30, { y: 0.21, z: 1.58 })], // bed liner
  head: { x: 0.72, y: 0.12, z: -2.68 },
  tail: { x: 0.8, y: 0.22, z: 2.67, w: 0.2, h: 0.24 },
  sig: { x: 0.86, y: 0.12, front: -2.66, rear: 2.66 },
});

const SPORTS = () => build({
  width: 1.9,
  lower: [[-2.08, -0.22], [2.0, -0.22], [2.12, -0.06], [1.9, 0.1], [0.9, 0.16], [-1.6, 0.2], [-2.04, 0.14], [-2.1, -0.04]],
  glass: { profile: [[0.8, 0.16], [0.2, 0.52], [-0.7, 0.52], [-1.3, 0.2]], width: 1.5 },
  roof: { w: 1.3, y: 0.53, z: 0.3, len: 0.85 },
  pillars: [[0.8, 0.16, 0.2, 0.52]],
  pillarX: 0.7,
  paint: [box(1.7, 0.05, 0.3, 0xffffff, { y: 0.34, z: 2.0 }), box(0.06, 0.2, 0.2, 0xffffff, { x: -0.7, y: 0.25, z: 2.0 }), box(0.06, 0.2, 0.2, 0xffffff, { x: 0.7, y: 0.25, z: 2.0 })],
  detail: [box(1.6, 0.04, 0.3, TRIM, { y: -0.2, z: -2.1 })],
  head: { x: 0.68, y: 0.02, z: -2.12 },
  tail: { x: 0.65, y: 0.07, z: 2.08, w: 0.5, h: 0.07 },
  sig: { x: 0.78, y: 0.02, front: -2.1, rear: 2.06 },
});

const VAN = () => {
  const m = build({
    width: 1.92,
    lower: [[-2.45, -0.3], [2.38, -0.3], [2.5, 0.0], [2.42, 0.42], [1.85, 0.6], [1.25, 1.42], [-2.45, 1.45]],
    pillars: [],
    pillarX: 0,
    detail: [
      box(1.72, Math.hypot(0.6, 0.82), 0.04, GLASS, { y: 1.01, z: -1.58, rx: Math.atan2(0.6, 0.82) }),
      box(0.04, 0.5, 0.75, GLASS, { x: -0.965, y: 1.05, z: -0.85 }),
      box(0.04, 0.5, 0.75, GLASS, { x: 0.965, y: 1.05, z: -0.85 }),
      box(0.02, 1.2, 0.02, TRIM, { y: 0.6, z: 2.47 }),
    ],
    head: { x: 0.68, y: 0.28, z: -2.5 },
    tail: { x: 0.86, y: 0.45, z: 2.47, w: 0.14, h: 0.4 },
    sig: { x: 0.88, y: 0.28, front: -2.49, rear: 2.48 },
  });
  return m;
};

const BUS = () => {
  const L = 9.5, W = 2.5, H0 = -0.55, H1 = 2.5;
  const detail = [];
  // Window band on both sides, a big windshield and a destination sign.
  for (const sx of [-1, 1]) {
    for (let z = -3.9; z <= 4.1; z += 2.0) detail.push(box(0.04, 0.85, 1.7, GLASS, { x: sx * (W / 2 + 0.01), y: 1.55, z }));
  }
  detail.push(
    box(W - 0.2, 1.1, 0.04, GLASS, { y: 1.55, z: -L / 2 - 0.005 }),
    box(1.2, 0.22, 0.04, 0x111418, { y: 2.2, z: -L / 2 - 0.02 }),
    box(1.2, 0.2, 0.04, 0xffb347, { y: 2.2, z: -L / 2 - 0.045 }),
    box(W, 0.12, 0.2, TRIM, { y: H0 + 0.2, z: -L / 2 }),
    box(W, 0.16, 0.2, TRIM, { y: H0 + 0.2, z: L / 2 }),
    box(0.05, 1.4, 0.9, 0x20252b, { x: W / 2 + 0.03, y: 0.7, z: -2.9 }), // door
  );
  return build({
    width: W,
    lower: [[-L / 2, H0], [L / 2 - 0.1, H0], [L / 2, H0 + 0.3], [L / 2, H1 - 0.2], [L / 2 - 0.2, H1], [-L / 2 + 0.3, H1], [-L / 2, H1 - 0.3]],
    paint: [box(W + 0.02, 0.35, L - 0.2, 0xffffff, { y: 0.1 }), box(W - 0.4, 0.06, L - 1.0, 0xdddddd, { y: H1 + 0.05 })],
    detail,
    head: { x: 0.85, y: 0.05, z: -L / 2 - 0.02 },
    tail: { x: 0.9, y: 0.35, z: L / 2 + 0.02, w: 0.2, h: 0.5 },
    sig: { x: 1.05, y: 0.05, front: -L / 2 - 0.02, rear: L / 2 + 0.02 },
    pillars: [],
    pillarX: 0,
  });
};

const POLICE = () => {
  const m = build({
    width: 1.82,
    lower: [[-2.2, -0.3], [2.14, -0.3], [2.24, -0.04], [2.08, 0.16], [1.1, 0.27], [-1.7, 0.3], [-2.18, 0.26], [-2.24, -0.06]],
    glass: { profile: [[1.05, 0.26], [0.35, 0.78], [-0.95, 0.8], [-1.65, 0.3]], width: 1.54 },
    roof: { w: 1.44, y: 0.81, z: 0.3, len: 1.3 },
    pillars: [[1.05, 0.26, 0.35, 0.78]],
    pillarX: 0.74,
    detail: [
      // White doors and a stripe; the paint (instance colour) is dark.
      box(1.84, 0.34, 1.35, 0xf2f2f2, { y: 0.0, z: 0.05 }),
      box(1.84, 0.1, 0.9, 0xf2f2f2, { y: -0.02, z: 1.55 }),
      box(1.6, 0.06, 0.05, 0xf2f2f2, { y: 0.2, z: -2.22 }),
    ],
    head: { x: 0.64, y: 0.07, z: -2.22 },
    tail: { x: 0.62, y: 0.12, z: 2.26, w: 0.4, h: 0.1 },
    sig: { x: 0.74, y: 0.07, front: -2.2, rear: 2.25 },
    bar: { y: 0.9, z: 0.15 },
  });
  return m;
};

export const MODELS = { sedan: SEDAN, suv: SUV, pickup: PICKUP, sports: SPORTS, van: VAN, bus: BUS, police: POLICE };

export function wheelModel() {
  const r = 0.34, w = 0.24;
  const tire = new THREE.CylinderGeometry(r, r, w, 16).rotateZ(Math.PI / 2);
  const rim = new THREE.CylinderGeometry(r * 0.62, r * 0.62, w + 0.012, 8).rotateZ(Math.PI / 2);
  const spoke = new THREE.BoxGeometry(w + 0.02, r * 1.15, 0.06);
  const spoke2 = new THREE.BoxGeometry(w + 0.02, 0.06, r * 1.15);
  return mergeGeometries([part(tire, 0x18181a), part(rim, 0xaeb3ba), part(spoke, 0x8d9299), part(spoke2, 0x8d9299)]);
}

import * as THREE from 'three';
import { SURFACES } from '../physics/PhysicsWorld.js';
import { restHeight } from '../vehicle/Cars.js';
import { TYPES } from '../traffic/TrafficTypes.js';
import { TrafficRenderer } from '../traffic/TrafficRenderer.js';

/**
 * Roadside lay-bys and the cars parked in them.
 *
 * A lay-by is a notch cut into a block's sidewalk (the road surface continues into it),
 * two parking slots long. The layout is deterministic and shared by the city builder
 * (geometry, markings, colliders), the parked cars and the tests.
 */
export const BAY_DEPTH = 2.4; // how far the notch cuts into the sidewalk
export const SLOT_LEN = 6.4;
export const BAY_SLOTS = 2;
export const BAY_LEN = SLOT_LEN * BAY_SLOTS;
const BAY_OFFSET = -1; // start of the bay relative to the block's mid line (keeps clear of street lamps)
const NO_BAYS = new Set(['1,4', '4,1', '0,0', '3,2']); // park, lot, plaza blocks
const PARKED_TYPES = [['sedan', 0.4], ['suv', 0.2], ['pickup', 0.15], ['sports', 0.1], ['van', 0.15]];

function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Block sides that carry a bus shelter (see RoadProps); lay-bys avoid them. */
function shelterSides(grid) {
  const set = new Set();
  for (let a = 1; a < grid; a += 2) {
    for (let b = 0; b < grid; b += 2) set.add(`${a},${b},w`); // block (i=a, j=b), low-x side
    for (let b = 1; b < grid; b += 2) set.add(`${b},${a},n`); // block (i=b, j=a), low-z side
  }
  return set;
}

/**
 * @returns lay-bys: { i, j, side: 'n'|'s'|'w'|'e', a0, a1 (absolute range along the side),
 *   x0, x1, z0, z1 (notch rectangle), heading: [hx, hz] of traffic on that side of the road }
 */
export function computeLayBys(roadLines, roadWidth, blockSize, grid, seed = 77) {
  const r = rng(seed);
  const L = roadLines, R = roadWidth / 2;
  const avoid = shelterSides(grid);
  const out = [];
  for (let i = 0; i < grid; i++) {
    for (let j = 0; j < grid; j++) {
      if (NO_BAYS.has(`${i},${j}`)) continue;
      const sides = ['n', 's', 'w', 'e'].filter((s) => !avoid.has(`${i},${j},${s}`));
      // two lay-bys per block on randomly chosen sides
      for (let k = 0; k < 2 && sides.length; k++) {
        const side = sides.splice(Math.floor(r() * sides.length), 1)[0];
        const bx0 = L[i] + R, bz0 = L[j] + R;
        const bx1 = bx0 + blockSize, bz1 = bz0 + blockSize;
        const midX = (bx0 + bx1) / 2, midZ = (bz0 + bz1) / 2;
        const bay = { i, j, side };
        if (side === 'w' || side === 'e') {
          bay.a0 = midZ + BAY_OFFSET; bay.a1 = bay.a0 + BAY_LEN;
          bay.x0 = side === 'w' ? bx0 : bx1 - BAY_DEPTH; bay.x1 = bay.x0 + BAY_DEPTH;
          bay.z0 = bay.a0; bay.z1 = bay.a1;
          bay.heading = side === 'w' ? [0, -1] : [0, 1]; // east of a road: northbound (-z)
        } else {
          bay.a0 = midX + BAY_OFFSET; bay.a1 = bay.a0 + BAY_LEN;
          bay.z0 = side === 'n' ? bz0 : bz1 - BAY_DEPTH; bay.z1 = bay.z0 + BAY_DEPTH;
          bay.x0 = bay.a0; bay.x1 = bay.a1;
          bay.heading = side === 'n' ? [1, 0] : [-1, 0];
        }
        out.push(bay);
      }
    }
  }
  return out;
}

/** Rectangles that make up a block's sidewalk with its lay-by notches cut out. */
export function slabPieces(i, j, bays, roadLines, roadWidth, blockSize) {
  const R = roadWidth / 2, D = BAY_DEPTH;
  const x0 = roadLines[i] + R, z0 = roadLines[j] + R, x1 = x0 + blockSize, z1 = z0 + blockSize;
  const mine = bays.filter((b) => b.i === i && b.j === j);
  const pieces = [];
  const rect = (ax0, ax1, az0, az1) => {
    if (ax1 - ax0 > 0.01 && az1 - az0 > 0.01) pieces.push({ cx: (ax0 + ax1) / 2, cz: (az0 + az1) / 2, sx: ax1 - ax0, sz: az1 - az0 });
  };
  rect(x0 + D, x1 - D, z0 + D, z1 - D); // core
  const strip = (side, lo, hi, fixed0, fixed1, alongX) => {
    // cut the notches of this side out of [lo, hi]
    let cur = lo;
    const cuts = mine.filter((b) => b.side === side).sort((a, b) => a.a0 - b.a0);
    for (const c of cuts) {
      alongX ? rect(cur, c.a0, fixed0, fixed1) : rect(fixed0, fixed1, cur, c.a0);
      cur = c.a1;
    }
    alongX ? rect(cur, hi, fixed0, fixed1) : rect(fixed0, fixed1, cur, hi);
  };
  strip('n', x0, x1, z0, z0 + D, true);
  strip('s', x0, x1, z1 - D, z1, true);
  strip('w', z0 + D, z1 - D, x0, x0 + D, false);
  strip('e', z0 + D, z1 - D, x1 - D, x1, false);
  return pieces;
}

/** Parked cars: static colliders + a one-off instanced render (they never move). */
export class ParkedCars {
  constructor(scene, physics, bays, seed = 311) {
    const r = rng(seed);
    this.cars = [];
    const pickType = () => {
      let u = r();
      for (const [name, w] of PARKED_TYPES) if ((u -= w) <= 0) return name;
      return 'sedan';
    };
    for (const bay of bays) {
      const [hx, hz] = bay.heading;
      const alongX = bay.side === 'n' || bay.side === 's';
      // Centre line of the parked row: BAY_DEPTH/2 into the notch
      const cross = alongX
        ? (bay.side === 'n' ? bay.z0 + BAY_DEPTH / 2 : bay.z1 - BAY_DEPTH / 2)
        : (bay.side === 'w' ? bay.x0 + BAY_DEPTH / 2 : bay.x1 - BAY_DEPTH / 2);
      for (let s = 0; s < BAY_SLOTS; s++) {
        if (r() > 0.7) continue;
        const type = pickType();
        const t = TYPES[type];
        const cfg = t.cfg;
        const along = bay.a0 + SLOT_LEN * (s + 0.5) + (r() - 0.5) * 0.5;
        const lat = (r() - 0.5) * 0.2;
        const yaw = Math.atan2(-hx, -hz) + (r() - 0.5) * 0.06;
        const x = alongX ? along : cross + lat;
        const z = alongX ? cross + lat : along;
        const y = restHeight(cfg);
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        const pos = new THREE.Vector3(x, y, z);
        // Collision body: the same chassis box the driven car uses.
        const [chx, chy, chz] = cfg.chassisHalfExtents, [ox, oy, oz] = cfg.chassisOffset;
        const c = Math.cos(yaw), sn = Math.sin(yaw);
        const wx = x + ox * c + oz * sn, wz = z - ox * sn + oz * c;
        const collider = physics.addStaticBox(wx, y + oy, wz, chx, chy, chz, SURFACES.default, yaw, 0.6);
        // Wheel placement for the renderer (fixed at rest compression).
        const comp = Math.min(cfg.suspensionMaxCompression, (cfg.mass * 9.81) / 4 / cfg.springRate[0]);
        const wheels = cfg.wheelMounts.map((m) => ({ mount: new THREE.Vector3(m[0], m[1], m[2]), length: cfg.suspensionRestLength - comp, spin: 0, steer: 0 }));
        const vehicle = { position: pos, prevPosition: pos, quaternion: q, prevQuaternion: q, brake: 0, cfg, wheels };
        this.cars.push({ vehicle, style: type, color: t.paints[Math.floor(r() * t.paints.length)], signal: null, hazard: false, siren: false, braking: false, collider, bay, x, z, yaw });
      }
    }
    // Static: draw once with a private renderer (no per-frame cost).
    this.renderer = new TrafficRenderer(scene);
    this.renderer.update(this.cars, 1, 0);
  }
}

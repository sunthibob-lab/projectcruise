import * as THREE from 'three';
import { MeshBuilder } from './MeshBuilder.js';
import { SURFACES } from '../physics/PhysicsWorld.js';
import { facadeTexture, asphaltTexture, grassTexture, concreteTexture } from './Textures.js';
import { TrafficLights } from './TrafficLights.js';
import { LANE_OFFSETS } from '../traffic/Route.js';
import { RoadProps } from './RoadProps.js';
import { computeLayBys, slabPieces, ParkedCars, BAY_DEPTH, SLOT_LEN, BAY_SLOTS } from './Parking.js';

// ---- Layout ----
export const ROAD = 16; // road width (2 lanes each way, 4 m lanes)
export const BLOCK = 72; // block size including sidewalks
export const PITCH = ROAD + BLOCK;
export const SIDEWALK = 3.5;
export const CURB = 0.15;
export const GRID = 6; // blocks per side

function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const col = (hex) => new THREE.Color(hex);

/** Procedurally builds the city: visuals (merged meshes) + static colliders. */
export class City {
  constructor(scene, physics, seed = 1337) {
    this.scene = scene;
    this.physics = physics;
    this.rand = rng(seed);
    this.half = (GRID * PITCH) / 2;
    this.roadLines = []; // road centerlines (for spawns / future traffic)
    for (let i = 0; i <= GRID; i++) this.roadLines.push(i * PITCH - this.half);

    this.b = {
      office: new MeshBuilder(),
      resid: new MeshBuilder(),
      plain: new MeshBuilder(),
      sidewalk: new MeshBuilder(),
      grass: new MeshBuilder(),
      marking: new MeshBuilder(),
      water: new MeshBuilder(),
    };
    this.treePositions = [];
    this.lampPositions = [];
    this.benchPositions = [];

    this.layBys = computeLayBys(this.roadLines, ROAD, BLOCK, GRID);
    this.buildGround();
    this.buildRoadMarkings();
    this.buildBayMarkings();
    this.buildBlocks();
    this.buildBoundary();
    this.buildInstances();
    this.trafficLights = new TrafficLights(scene, physics, this.roadLines, ROAD);
    this.parked = new ParkedCars(scene, physics, this.layBys);
    this.roadProps = new RoadProps(scene, physics, this.roadLines, ROAD, CURB, this.half, this.b.marking);
    this.buildMeshes();
  }

  blockType(i, j) {
    const c = (GRID - 1) / 2;
    const d = Math.max(Math.abs(i - c), Math.abs(j - c));
    if (i === 1 && j === 4) return 'park';
    if (i === 4 && j === 1) return 'park';
    if (i === 0 && j === 0) return 'lot';
    if (i === 3 && j === 2) return 'plaza';
    if (d < 1.1) return 'downtown';
    if (d < 2.1) return this.rand() < 0.5 ? 'midrise' : 'shops';
    return 'residential';
  }

  // ------------------------------------------------------------------
  buildGround() {
    const p = this.physics;
    const ext = this.half + ROAD / 2;
    // City asphalt slab (top at y = 0)
    p.addStaticBox(0, -1, 0, ext, 1, ext, SURFACES.asphalt);
    // Countryside grass ring around the city
    const outer = ext + 120;
    for (const [x, z, hx, hz] of [
      [0, ext + 60, outer, 60], [0, -ext - 60, outer, 60],
      [ext + 60, 0, 60, ext], [-ext - 60, 0, 60, ext],
    ]) p.addStaticBox(x, -1, z, hx, 1, hz, SURFACES.grass);

    const asphalt = asphaltTexture();
    asphalt.repeat.set(ext / 4, ext / 4);
    const road = new THREE.Mesh(
      new THREE.PlaneGeometry(ext * 2, ext * 2).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: asphalt, roughness: 0.92, color: 0x9a9da3 }),
    );
    road.receiveShadow = true;
    this.scene.add(road);

    const grassTex = grassTexture();
    grassTex.repeat.set(outer / 6, outer / 6);
    const grass = new THREE.Mesh(
      new THREE.PlaneGeometry(outer * 2 + 400, outer * 2 + 400).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: grassTex, color: 0x6fae4f, roughness: 1 }),
    );
    grass.position.y = -0.02;
    grass.receiveShadow = true;
    this.scene.add(grass);
    this.outerExtent = outer;
  }

  buildRoadMarkings() {
    const m = this.b.marking;
    const white = col(0xf2f2f2), yellow = col(0xf2c418);
    const y = 0.012;
    const L = this.roadLines;
    for (const axis of ['x', 'z']) {
      for (let ci = 0; ci < L.length; ci++) {
        const c = L[ci];
        for (let k = 0; k < L.length - 1; k++) {
          const segK = k;
          const a = L[k] + ROAD / 2, b = L[k + 1] - ROAD / 2;
          const mid = (a + b) / 2, len = b - a;
          const put = (offset, along, w, l, color) => {
            if (axis === 'z') m.flat(c + offset, y, along, w, l, color);
            else m.flat(along, y, c + offset, l, w, color);
          };
          // Double yellow center line
          put(-0.18, mid, 0.12, len - 6, yellow);
          put(0.18, mid, 0.12, len - 6, yellow);
          // Dashed lane dividers
          for (const off of [-4, 4]) {
            for (let s = a + 6; s < b - 6; s += 9) put(off, s + 1.5, 0.12, 3, white);
          }
          // Edge lines
          put(-7.4, mid, 0.12, len - 6, white);
          put(7.4, mid, 0.12, len - 6, white);
          // Crosswalks + stop lines at both ends
          for (const [end, dir] of [[a, 1], [b, -1]]) {
            for (let s = -7; s <= 7; s += 1.2) put(s, end + dir * 1.8, 0.6, 3, white);
            // Stop line across the lanes that approach this end. Traffic heading towards the
            // intersection at this end drives on +offset on z roads and -offset on x roads
            // when it approaches the low end (dir > 0), and the opposite at the high end.
            const lowEnd = dir > 0;
            const side = axis === 'z' ? (lowEnd ? 1 : -1) : (lowEnd ? -1 : 1);
            const k = lowEnd ? segK : segK + 1; // index of the intersection at this end
            const ri = ci; // index of this road
            const signalised = k > 0 && k < GRID && ri > 0 && ri < GRID;
            const yieldApproach = !signalised && ri > 0 && ri < GRID && (k === 0 || k === GRID); // side street into the ring
            if (yieldApproach) {
              // Give-way "shark teeth" across the approach lanes
              for (let t = -3.5; t <= 3.5; t += 1.4) {
                const tipAlong = end + dir * 4.9, baseAlong = end + dir * 4.0; // apex towards the approaching driver
                const cx0 = c + side * 3.7 + t * 0.9;
                this.markTri(axis, [cx0 - 0.6, baseAlong], [cx0 + 0.6, baseAlong], [cx0, tipAlong], y, white);
              }
            } else {
              put(side * 3.7, end + dir * 4.0, 7.2, 0.45, white);
            }
            if (signalised) {
              // Lane arrows: inner lane left+straight, outer lane right+straight; a pure turn arrow further back.
              const travel = -dir; // direction of travel towards this end
              for (const [lane, kind, far] of [[0, 'left', false], [1, 'right', false], [0, 'turnL', true], [1, 'turnR', true]]) {
                const off = LANE_OFFSETS[lane];
                const cross = axis === 'z' ? c - travel * off : c + travel * off;
                const along = end + dir * (far ? 27 : 12.5);
                this.markArrow(axis, travel, cross, along, kind, y, white);
              }
            }
          }
        }
      }
    }
  }

  /** Flat triangle in the marking mesh. Points are [crossCoord, alongCoord] for road `axis`. */
  markTri(axis, p0, p1, p2, y, color) {
    const W = (p) => (axis === 'z' ? [p[0], y, p[1]] : [p[1], y, p[0]]);
    let [a, b, c] = [W(p0), W(p1), W(p2)];
    const cross = (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]);
    if (cross > 0) [b, c] = [c, b]; // keep the top face counter-clockwise seen from above
    this.b.marking.quad(a, b, c, c, [0, 1, 0], [0, 0, 1, 0, 0.5, 1, 0.5, 1], color);
  }

  /** Painted lane arrow. kind: straight | left | right (turn + straight) | turnL | turnR (turn only). */
  markArrow(axis, travel, cross, along, kind, y, color) {
    // Local frame: u forward (direction of travel), v to the driver's right.
    // World mapping for the road axis: z roads: forward = (0, travel), right = (-travel, 0); x roads: forward = (travel, 0), right = (0, travel)
    const W = (u, v) => {
      if (axis === 'z') return [cross + -travel * v, y, along + travel * u];
      return [along + travel * u, y, cross + travel * v];
    };
    const m = this.b.marking;
    const rect = (u0, u1, v0, v1) => {
      const a = W(u0, v0), b = W(u1, v0), c = W(u1, v1), d = W(u0, v1);
      const cr = (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]);
      cr > 0 ? m.quad(a, d, c, b, [0, 1, 0], [0, 0, 0, 1, 1, 1, 1, 0], color) : m.quad(a, b, c, d, [0, 1, 0], [0, 0, 1, 0, 1, 1, 0, 1], color);
    };
    const tri = (p, q, r) => {
      let a = W(...p), b = W(...q), c = W(...r);
      const cr = (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]);
      if (cr > 0) [b, c] = [c, b];
      m.quad(a, b, c, c, [0, 1, 0], [0, 0, 1, 0, 0.5, 1, 0.5, 1], color);
    };
    const sw = 0.14; // half shaft width
    if (kind === 'left' || kind === 'right') {
      const sgn = kind === 'left' ? -1 : 1; // v is positive to the right
      rect(-1.8, 0.7, -sw, sw); // shaft
      tri([0.6, -0.55], [0.6, 0.55], [1.9, 0]); // straight head
      rect(-0.45, -0.45 + 2 * sw, 0, sgn * 0.85); // side branch
      tri([-0.45 - 0.3, sgn * 0.85], [-0.45 + 2 * sw + 0.3, sgn * 0.85], [-0.45 + sw, sgn * 1.5]);
    } else if (kind === 'turnL' || kind === 'turnR') {
      const sgn = kind === 'turnL' ? -1 : 1;
      rect(-1.8, 0.2, -sw, sw); // shaft
      rect(0.2 - 2 * sw, 0.2, 0, sgn * 0.9); // bend to the side
      tri([-0.5, sgn * 0.9], [0.55, sgn * 0.9], [0.0, sgn * 1.6]);
    } else {
      rect(-1.8, 0.7, -sw, sw);
      tri([0.6, -0.55], [0.6, 0.55], [1.9, 0]);
    }
  }

  /** Painted parking bays inside each lay-by: tick lines between slots and a closing line. */
  buildBayMarkings() {
    const m = this.b.marking, white = col(0xf2f2f2), y = 0.012;
    for (const b of this.layBys) {
      const alongX = b.side === 'n' || b.side === 's';
      const nearRoad = alongX ? (b.side === 'n' ? b.z0 : b.z1) : (b.side === 'w' ? b.x0 : b.x1);
      for (let s = 0; s <= BAY_SLOTS; s++) {
        const a = b.a0 + s * SLOT_LEN;
        // line across the bay, from the road edge to the back of the notch
        const mid = nearRoad + (b.side === 'n' || b.side === 'w' ? 1 : -1) * BAY_DEPTH / 2;
        if (alongX) m.flat(a, y, mid, 0.12, BAY_DEPTH, white);
        else m.flat(mid, y, a, BAY_DEPTH, 0.12, white);
      }
    }
  }

  // ------------------------------------------------------------------
  buildBlocks() {
    for (let i = 0; i < GRID; i++) {
      for (let j = 0; j < GRID; j++) {
        const x0 = this.roadLines[i] + ROAD / 2;
        const z0 = this.roadLines[j] + ROAD / 2;
        const cx = x0 + BLOCK / 2, cz = z0 + BLOCK / 2;
        const type = this.blockType(i, j);
        if (type === 'lot') this.buildLot(cx, cz);
        else if (type === 'park') this.buildPark(cx, cz);
        else this.buildBuildingBlock(cx, cz, type, i, j);
      }
    }
  }

  sidewalkSlab(cx, cz, size, surface = SURFACES.concrete) {
    // Visual + collider for a raised slab (top at CURB).
    this.physics.addStaticBox(cx, CURB / 2 - 0.5, cz, size / 2, 0.5 + CURB / 2, size / 2, surface);
    this.b.sidewalk.box(cx, CURB / 2, cz, size, CURB, size, col(0xd9d6cf), { uvScale: [0.5, 0.5] });
  }

  addLampsAround(cx, cz) {
    const e = BLOCK / 2 - 0.6;
    for (let s = -BLOCK / 2 + 8; s <= BLOCK / 2 - 8; s += 22) {
      this.lampPositions.push([cx + s, cz - e, 0], [cx + s, cz + e, Math.PI], [cx - e, cz + s, Math.PI / 2], [cx + e, cz + s, -Math.PI / 2]);
    }
  }

  buildBuildingBlock(cx, cz, type, bi, bj) {
    // Sidewalk with the lay-by notches cut out.
    for (const pc of slabPieces(bi, bj, this.layBys, this.roadLines, ROAD, BLOCK)) {
      this.physics.addStaticBox(pc.cx, CURB / 2 - 0.5, pc.cz, pc.sx / 2, 0.5 + CURB / 2, pc.sz / 2, SURFACES.concrete);
      this.b.sidewalk.box(pc.cx, CURB / 2, pc.cz, pc.sx, CURB, pc.sz, col(0xd9d6cf), { uvScale: [0.5, 0.5] });
    }
    this.addLampsAround(cx, cz);
    const inner = BLOCK - SIDEWALK * 2;
    const r = this.rand;

    if (type === 'plaza') {
      // Open plaza with a fountain and a single landmark tower.
      this.b.plain.box(cx, CURB + 0.01, cz, inner, 0.02, inner, col(0xc9c2b4), { sides: false });
      this.addBuilding(cx + 18, cz - 18, 20, 20, 70, 'office', col(0xa8b8c8), 'stepped');
      this.b.plain.box(cx - 8, CURB + 0.4, cz + 8, 10, 0.8, 10, col(0xbdb6a8));
      this.b.water.box(cx - 8, CURB + 0.82, cz + 8, 8.6, 0.02, 8.6, col(0x4aa3c8), { sides: false });
      this.physics.addStaticBox(cx - 8, CURB + 0.4, cz + 8, 5, 0.4, 5, SURFACES.concrete);
      for (let k = 0; k < 6; k++) this.treePositions.push([cx - 25 + k * 6, cz + 25, 1 + r() * 0.3]);
      return;
    }

    // Split block into lots along its perimeter (buildings face the street).
    const lots = [];
    if (type === 'residential') {
      const n = 4;
      const s = inner / n;
      for (let a = 0; a < n; a++) {
        for (let b = 0; b < n; b++) {
          if (a > 0 && a < n - 1 && b > 0 && b < n - 1) continue; // backyard
          lots.push([cx - inner / 2 + s * (a + 0.5), cz - inner / 2 + s * (b + 0.5), s, s]);
        }
      }
    } else {
      const n = type === 'downtown' ? 2 : 3;
      const s = inner / n;
      for (let a = 0; a < n; a++) {
        for (let b = 0; b < n; b++) {
          if (n === 3 && a === 1 && b === 1) continue;
          lots.push([cx - inner / 2 + s * (a + 0.5), cz - inner / 2 + s * (b + 0.5), s, s]);
        }
      }
    }

    for (const [lx, lz, sx, sz] of lots) {
      const pad = type === 'residential' ? 3.5 : 1.5;
      const w = sx - pad * 2 - r() * 2;
      const d = sz - pad * 2 - r() * 2;
      if (type === 'downtown') {
        const h = 45 + r() * 70;
        const tint = [0xb9c4cf, 0x9fb2c4, 0xc9c1b3, 0x8fa3a8, 0xd0d4d8][Math.floor(r() * 5)];
        this.addBuilding(lx, lz, w, d, h, 'office', col(tint), r() < 0.5 ? 'stepped' : 'tower');
      } else if (type === 'midrise') {
        const h = 16 + r() * 26;
        const tint = [0xd8b48a, 0xc98f6d, 0xe0d2b4, 0xb9a48c, 0xa9b7a0][Math.floor(r() * 5)];
        this.addBuilding(lx, lz, w, d, h, r() < 0.5 ? 'resid' : 'office', col(tint), 'block');
      } else if (type === 'shops') {
        const h = 7 + r() * 8;
        const tint = [0xf0c27b, 0xe58f65, 0x8fc1a9, 0xf6e2b3, 0xd5a6bd][Math.floor(r() * 5)];
        this.addBuilding(lx, lz, w, d, h, 'resid', col(tint), 'shop');
      } else {
        const h = 5.5 + r() * 3.5;
        const tint = [0xf3e9d2, 0xc6dabf, 0xe8c4a0, 0xbfd7ea, 0xf2d0a9][Math.floor(r() * 5)];
        this.addBuilding(lx, lz, w * 0.8, d * 0.7, h, 'resid', col(tint), 'house');
        this.treePositions.push([lx + w * 0.45, lz + d * 0.45, 0.8 + r() * 0.4]);
      }
    }
    if (type === 'residential') {
      // Backyard trees
      for (let k = 0; k < 6; k++) {
        this.treePositions.push([cx + (r() - 0.5) * inner * 0.4, cz + (r() - 0.5) * inner * 0.4, 0.9 + r() * 0.5]);
      }
      this.b.grass.box(cx, CURB + 0.01, cz, inner * 0.5, 0.02, inner * 0.5, col(0x7cbf5a), { sides: false, uvScale: [0.25, 0.25] });
    }
  }

  addBuilding(x, z, w, d, h, facade, tint, style) {
    const base = CURB;
    const fb = facade === 'office' ? this.b.office : this.b.resid;
    const uv = facade === 'office' ? [1 / 3.2, 1 / 3.6] : [1 / 3.5, 1 / 3.2];
    const roofColor = tint.clone().multiplyScalar(0.7);
    this.physics.addStaticBox(x, base + h / 2, z, w / 2, h / 2, d / 2, SURFACES.concrete, 0, 0.5);

    if (style === 'stepped') {
      const h1 = h * 0.55, h2 = h * 0.3, h3 = h * 0.15;
      fb.box(x, base + h1 / 2, z, w, h1, d, tint, { uvScale: uv, topColor: roofColor, topTo: this.b.plain });
      fb.box(x, base + h1 + h2 / 2, z, w * 0.75, h2, d * 0.75, tint, { uvScale: uv, topColor: roofColor, topTo: this.b.plain });
      fb.box(x, base + h1 + h2 + h3 / 2, z, w * 0.5, h3, d * 0.5, tint, { uvScale: uv, topColor: roofColor, topTo: this.b.plain });
      this.b.plain.box(x, base + h + 3, z, 0.3, 6, 0.3, col(0x888888));
    } else if (style === 'tower') {
      fb.box(x, base + h / 2, z, w, h, d, tint, { uvScale: uv, topColor: roofColor, topTo: this.b.plain });
      this.b.plain.box(x, base + h + 1.2, z, w * 0.4, 2.4, d * 0.4, col(0x9a9a9a));
      // Lobby band
      this.b.plain.box(x, base + 2, z, w + 0.4, 4, d + 0.4, col(0x5d6f80), { top: false });
    } else if (style === 'shop') {
      fb.box(x, base + h / 2, z, w, h, d, tint, { uvScale: uv, topColor: roofColor, topTo: this.b.plain });
      // Awnings on all sides
      const aw = col([0xc0392b, 0x2e86c1, 0x27ae60, 0xf39c12][Math.floor(this.rand() * 4)]);
      this.b.plain.box(x, base + 3.2, z, w + 1.6, 0.15, d + 1.6, aw);
      this.b.plain.box(x, base + 1.5, z, w + 0.1, 3, d + 0.1, col(0x2c3e50), { top: false }); // shop windows
      this.b.plain.box(x, base + h + 0.4, z, w + 0.2, 0.8, d + 0.2, roofColor.clone().multiplyScalar(0.9), { top: true });
    } else if (style === 'house') {
      fb.box(x, base + h / 2, z, w, h, d, tint, { uvScale: uv, top: false });
      const roofC = col([0x8e3b2f, 0x5b5b66, 0x6d4c3d, 0x3f5d73][Math.floor(this.rand() * 4)]);
      const rot = w > d ? 0 : Math.PI / 2;
      const [rw, rd] = w > d ? [w + 0.8, d + 0.8] : [d + 0.8, w + 0.8];
      this.b.plain.gable(x, base + h, z, rw, rd, 2.6, roofC, rot);
      this.b.plain.box(x, base + h - 0.05, z, w, 0.1, d, roofC, { sides: false });
    } else {
      fb.box(x, base + h / 2, z, w, h, d, tint, { uvScale: uv, topColor: roofColor, topTo: this.b.plain });
      this.b.plain.box(x, base + h + 0.3, z, w + 0.3, 0.6, d + 0.3, roofColor, { top: true });
      if (this.rand() < 0.5) this.b.plain.box(x + w * 0.2, base + h + 1.5, z, 3, 2.4, 3, col(0x8c8c8c)); // AC unit
    }
  }

  buildPark(cx, cz) {
    const p = this.physics;
    const r = this.rand;
    // Sidewalk ring + grass interior (grass is lower grip)
    const inner = BLOCK - SIDEWALK * 2;
    const half = BLOCK / 2;
    for (const [x, z, hx, hz] of [
      [cx, cz - half + SIDEWALK / 2, half, SIDEWALK / 2], [cx, cz + half - SIDEWALK / 2, half, SIDEWALK / 2],
      [cx - half + SIDEWALK / 2, cz, SIDEWALK / 2, half - SIDEWALK], [cx + half - SIDEWALK / 2, cz, SIDEWALK / 2, half - SIDEWALK],
    ]) {
      p.addStaticBox(x, CURB / 2 - 0.5, z, hx, 0.5 + CURB / 2, hz, SURFACES.concrete);
      this.b.sidewalk.box(x, CURB / 2, z, hx * 2, CURB, hz * 2, col(0xd9d6cf), { uvScale: [0.5, 0.5] });
    }
    p.addStaticBox(cx, CURB / 2 - 0.5, cz, inner / 2, 0.5 + CURB / 2, inner / 2, SURFACES.grass);
    this.b.grass.box(cx, CURB / 2, cz, inner, CURB, inner, col(0x76b852), { uvScale: [0.25, 0.25] });
    // Dirt paths crossing the park
    this.b.plain.box(cx, CURB + 0.01, cz, inner, 0.02, 3, col(0xc8b48a), { sides: false });
    this.b.plain.box(cx, CURB + 0.01, cz, 3, 0.02, inner, col(0xc8b48a), { sides: false });
    // Pond
    this.b.water.box(cx + 15, CURB + 0.02, cz + 15, 16, 0.02, 12, col(0x3d8fb8), { sides: false });
    // Trees
    for (let k = 0; k < 40; k++) {
      const x = cx + (r() - 0.5) * (inner - 6);
      const z = cz + (r() - 0.5) * (inner - 6);
      if (Math.abs(x - cx) < 3 || Math.abs(z - cz) < 3) continue;
      if (Math.abs(x - cx - 15) < 10 && Math.abs(z - cz - 15) < 8) continue;
      this.treePositions.push([x, z, 0.8 + r() * 0.7]);
    }
    for (let k = -2; k <= 2; k++) if (k) this.benchPositions.push([cx + k * 7, cz + 2.6, 0], [cx + 2.6, cz + k * 7, Math.PI / 2]);
    this.addLampsAround(cx, cz);
  }

  /** Open asphalt test lot: ramps, speed bumps and cones for testing suspension. */
  buildLot(cx, cz) {
    const p = this.physics;
    const plain = this.b.plain;
    // Parking bay lines
    for (let k = -3; k <= 3; k++) this.b.marking.flat(cx + k * 3, 0.012, cz - 28, 0.12, 5, col(0xffffff));
    // Kicker ramps
    const ramp = (x, z, len, rise, width, rotY) => {
      const angle = Math.atan2(rise, len);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(angle, rotY, 0, 'YXZ'));
      const half = new THREE.Vector3(width / 2, 0.25, Math.hypot(len, rise) / 2);
      const center = new THREE.Vector3(0, rise / 2 - 0.25 * Math.cos(angle), 0).add(new THREE.Vector3(x, 0, z));
      p.addStaticBoxRotated(center, half, q, SURFACES.concrete);
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(width, 0.5, Math.hypot(len, rise)),
        new THREE.MeshStandardMaterial({ color: 0xe8b23a, roughness: 0.8 }),
      );
      mesh.position.copy(center);
      mesh.quaternion.copy(q);
      mesh.castShadow = mesh.receiveShadow = true;
      this.scene.add(mesh);
    };
    // Ramps rise toward -z (facing a car driving north/-z).
    ramp(cx - 12, cz + 8, 9, 1.3, 5, 0);
    ramp(cx + 12, cz - 4, 12, 2.2, 6, Math.PI);
    // Speed bumps (rounded via cylinders)
    for (let k = 0; k < 4; k++) {
      const z = cz - 10 + k * 5;
      const x = cx + 24;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI / 2));
      const desc = this.physics.RAPIER.ColliderDesc.cylinder(4, 0.35).setTranslation(x, -0.22, z).setRotation(q);
      const c = this.physics.world.createCollider(desc, this.physics.staticBody);
      this.physics.setSurface(c, SURFACES.asphalt);
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 8, 12).rotateZ(Math.PI / 2),
        new THREE.MeshStandardMaterial({ color: 0xf2c418, roughness: 0.8 }));
      m.position.set(x, -0.22, z);
      m.receiveShadow = true;
      this.scene.add(m);
    }
    // Dirt patch (lower grip)
    p.addStaticBox(cx - 18, -0.49, cz - 22, 12, 0.5, 8, SURFACES.dirt);
    plain.box(cx - 18, 0.006, cz - 22, 24, 0.012, 16, col(0xa77b4f), { sides: false });
    // Low concrete barriers around part of the lot
    for (let k = -3; k <= 3; k++) {
      plain.box(cx + k * 9, 0.4, cz + 33, 8, 0.8, 0.6, col(0xcfcfcf));
      p.addStaticBox(cx + k * 9, 0.4, cz + 33, 4, 0.4, 0.3, SURFACES.concrete);
    }
  }

  buildBoundary() {
    // Tree line + barrier wall just outside the grass ring.
    const e = this.half + ROAD / 2 + 100;
    const p = this.physics;
    for (const [x, z, hx, hz] of [[0, e, e, 1], [0, -e, e, 1], [e, 0, 1, e], [-e, 0, 1, e]]) {
      p.addStaticBox(x, 1.5, z, hx, 1.5, hz, SURFACES.concrete);
      this.b.plain.box(x, 1.5, z, hx * 2, 3, hz * 2, col(0x9aa0a6));
    }
    const r = this.rand;
    const inner = this.half + ROAD / 2 + 12;
    for (let k = 0; k < 220; k++) {
      const s = (r() - 0.5) * 2 * (e - 6);
      const o = inner + r() * (e - inner - 6);
      const side = k % 4;
      const [x, z] = side === 0 ? [s, o] : side === 1 ? [s, -o] : side === 2 ? [o, s] : [-o, s];
      this.treePositions.push([x, z, 1 + r() * 0.8, true]);
    }
  }

  buildInstances() {
    const p = this.physics;
    const dummy = new THREE.Object3D();
    // ---- Trees ----
    const n = this.treePositions.length;
    const trunk = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.18, 0.25, 2.4, 6).translate(0, 1.2, 0),
      new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 1 }), n);
    const canopy = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1.8, 0).translate(0, 3.6, 0),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }), n);
    const greens = [0x4f9d3a, 0x5fae45, 0x3f8a3a, 0x6cbf4f, 0x7a9e3a];
    this.treePositions.forEach(([x, z, s, ground], i) => {
      const y = ground ? 0 : CURB;
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, this.rand() * Math.PI * 2, 0);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      trunk.setMatrixAt(i, dummy.matrix);
      canopy.setMatrixAt(i, dummy.matrix);
      canopy.setColorAt(i, col(greens[i % greens.length]));
      p.addStaticCylinder(x, y + 1.2 * s, z, 1.2 * s, 0.22 * s, SURFACES.default);
    });
    trunk.castShadow = canopy.castShadow = true;
    canopy.receiveShadow = true;
    this.scene.add(trunk, canopy);

    // ---- Street lamps ----
    const lamps = this.lampPositions;
    const poleGeo = new THREE.CylinderGeometry(0.08, 0.11, 6, 6).translate(0, 3, 0);
    const armGeo = new THREE.BoxGeometry(0.08, 0.08, 1.6).translate(0, 5.9, 0.75);
    const headGeo = new THREE.BoxGeometry(0.35, 0.12, 0.6).translate(0, 5.85, 1.5);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x3d434a, roughness: 0.6, metalness: 0.4 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff1c4, emissiveIntensity: 0.4 });
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, lamps.length);
    const arms = new THREE.InstancedMesh(armGeo, poleMat, lamps.length);
    const heads = new THREE.InstancedMesh(headGeo, headMat, lamps.length);
    lamps.forEach(([x, z, rot], i) => {
      dummy.position.set(x, CURB, z);
      dummy.rotation.set(0, rot + Math.PI, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      poles.setMatrixAt(i, dummy.matrix);
      arms.setMatrixAt(i, dummy.matrix);
      heads.setMatrixAt(i, dummy.matrix);
      p.addStaticCylinder(x, CURB + 3, z, 3, 0.12, SURFACES.default);
    });
    poles.castShadow = true;
    this.scene.add(poles, arms, heads);

    // ---- Benches ----
    const bench = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 0.45, 0.6).translate(0, 0.22, 0),
      new THREE.MeshStandardMaterial({ color: 0x8a5a3c }), this.benchPositions.length);
    this.benchPositions.forEach(([x, z, rot], i) => {
      dummy.position.set(x, CURB, z);
      dummy.rotation.set(0, rot, 0);
      dummy.updateMatrix();
      bench.setMatrixAt(i, dummy.matrix);
    });
    this.scene.add(bench);
  }

  buildMeshes() {
    const officeTex = facadeTexture('office');
    const residTex = facadeTexture('resid');
    const concrete = concreteTexture();
    const grass = grassTexture();
    const mk = (builder, mat, { shadow = true, receive = true } = {}) => {
      const mesh = new THREE.Mesh(builder.build(), mat);
      mesh.castShadow = shadow;
      mesh.receiveShadow = receive;
      this.scene.add(mesh);
      return mesh;
    };
    mk(this.b.office, new THREE.MeshStandardMaterial({ map: officeTex, vertexColors: true, roughness: 0.6, metalness: 0.1 }));
    mk(this.b.resid, new THREE.MeshStandardMaterial({ map: residTex, vertexColors: true, roughness: 0.85 }));
    mk(this.b.plain, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true }));
    mk(this.b.sidewalk, new THREE.MeshStandardMaterial({ map: concrete, vertexColors: true, roughness: 0.95 }), { shadow: false });
    mk(this.b.grass, new THREE.MeshStandardMaterial({ map: grass, vertexColors: true, roughness: 1 }), { shadow: false });
    mk(this.b.water, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.1, metalness: 0.3 }), { shadow: false });
    const markMat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    mk(this.b.marking, markMat, { shadow: false });
  }

  /** Spawn point: right-hand lane of a road near the city center, heading north (-z). */
  spawnPoint() {
    const x = this.roadLines[3] + 2;
    const z = this.roadLines[3] + PITCH / 2;
    return { position: new THREE.Vector3(x, 0.8, z), yaw: 0 };
  }

  update(dt) {
    this.trafficLights.update(dt);
  }
}

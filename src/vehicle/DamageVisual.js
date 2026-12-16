import * as THREE from 'three';
import { TessellateModifier } from 'three/examples/jsm/modifiers/TessellateModifier.js';

/**
 * Visible damage for a CarVisual, driven entirely by VehicleDamage state (so it
 * looks the same in every camera, in the garage, and after swapping cars).
 *
 * - Dents: every body mesh gets its own copy of its geometry; vertices near a
 *   recorded impact are pushed in along the impact direction, with crumple noise
 *   so panels fold instead of moving as a block. Dents accumulate in place.
 * - Hood buckle, scuffed / scratched paint (vertex colours on painted panels).
 * - Headlights / taillights go dark and cracked, the windshield cracks (overlay
 *   that is also visible from the cockpit), mirrors and bumpers hang loose and
 *   come off (the game turns detached parts into physical debris).
 * - Wheels: bent rims wobble and lean, flat tires squash.
 */

const hash = (x, y, z) => {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
};
/** Smooth-ish value noise in [0,1]. */
function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(hash(xi, yi, zi), hash(xi + 1, yi, zi), u), l(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), u), v),
    l(l(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), u), l(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), u), v),
    w,
  );
}

let crackTexture = null;
function getCrackTexture() {
  if (crackTexture) return crackTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(235,245,255,0.95)';
  g.lineCap = 'round';
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const star = (cx, cy, rays, len) => {
    for (let i = 0; i < rays; i++) {
      let a = (i / rays) * Math.PI * 2 + rnd() * 0.5, x = cx, y = cy;
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(x, y);
      const segs = 4 + Math.floor(rnd() * 4);
      for (let s = 0; s < segs; s++) {
        a += (rnd() - 0.5) * 0.7;
        const l = (len / segs) * (0.6 + rnd() * 0.8);
        x += Math.cos(a) * l;
        y += Math.sin(a) * l;
        g.lineTo(x, y);
      }
      g.stroke();
    }
    // Concentric rings
    g.lineWidth = 1;
    for (let r = 8; r < len * 0.5; r += 9 + rnd() * 8) {
      g.beginPath();
      for (let i = 0; i <= rays; i++) {
        const a = (i / rays) * Math.PI * 2, rr = r * (0.8 + rnd() * 0.4);
        i ? g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr) : g.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      }
      g.stroke();
    }
  };
  star(70, 150, 11, 120);
  star(190, 90, 8, 90);
  crackTexture = new THREE.CanvasTexture(c);
  crackTexture.colorSpace = THREE.SRGBColorSpace;
  return crackTexture;
}

const _m4 = new THREE.Matrix4();
const _m3 = new THREE.Matrix3();
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();

export class DamageVisual {
  /**
   * @param visual CarVisual
   * @param parts { details: Mesh[] added by the design, mirrors: {mesh, side}[],
   *               heads: Mesh[], tails: Mesh[], windshield: {center, quat, w, h} }
   */
  constructor(visual, parts) {
    this.visual = visual;
    const body = visual.body;
    const cfg = visual.cfg;
    const d = visual.design;
    this.front = Math.max(...d.lower.map((p) => p[0]));
    this.rear = -Math.min(...d.lower.map((p) => p[0]));
    this.halfWidth = d.lowerWidth / 2;
    this.revision = -1;
    this.onDetach = null; // (meshes[], partName) => void
    this.state = null;

    const paintMats = new Set([visual.materials.paint, visual.materials.accent]);
    for (const m of paintMats) {
      m.vertexColors = true;
      m.needsUpdate = true;
    }

    // Deformable meshes: everything in the shell except the interior, lights and flames.
    body.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(body.matrixWorld).invert();
    const skip = new Set([visual.interior, ...(visual.flames?.items || []).map((it) => it.g)].filter(Boolean));
    this.meshes = [];
    const visit = (o) => {
      if (skip.has(o)) return;
      if (o.isMesh && o.geometry?.attributes.position && !parts.heads.includes(o) && !parts.tails.includes(o)) {
        o.geometry = o.geometry.clone();
        // Big low-poly panels have too few vertices to dent: subdivide them
        // (flat shading keeps the look identical until they deform).
        o.geometry.computeBoundingBox();
        const size = o.geometry.boundingBox.getSize(_p);
        if (Math.max(size.x, size.y, size.z) > 0.6) {
          const g = new TessellateModifier(0.3, 6).modify(o.geometry);
          o.geometry.dispose();
          o.geometry = g;
        }
        const pos = o.geometry.attributes.position;
        const toBody = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
        const toLocal = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().copy(toBody).invert());
        const bodyPos = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
          _p.fromBufferAttribute(pos, i).applyMatrix4(toBody);
          bodyPos[i * 3] = _p.x;
          bodyPos[i * 3 + 1] = _p.y;
          bodyPos[i * 3 + 2] = _p.z;
        }
        const painted = paintMats.has(o.material);
        if (painted) {
          const col = new Float32Array(pos.count * 3).fill(1);
          o.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
        }
        this.meshes.push({ mesh: o, base: pos.array.slice(), bodyPos, toLocal, painted, smooth: !o.material.flatShading });
      }
      for (const c of o.children) visit(c);
    };
    visit(body);
    this.vertexCount = this.meshes.reduce((n, e) => n + e.mesh.geometry.attributes.position.count, 0);

    // Bumper groups: design details at the very ends of the car, below the beltline.
    const beltY = d.cabin[0][1];
    const endParts = (sign) => parts.details.filter((m) => {
      const z = m.position.z * sign;
      const reach = sign < 0 ? this.front : this.rear;
      return z > reach * 0.82 && m.position.y < beltY;
    });
    this.bumpers = { frontBumper: endParts(-1), rearBumper: endParts(1) };
    this.mirrors = { mirrorL: parts.mirrors.filter((m) => m.side < 0).map((m) => m.mesh), mirrorR: parts.mirrors.filter((m) => m.side > 0).map((m) => m.mesh) };
    this.loose = [...this.bumpers.frontBumper, ...this.bumpers.rearBumper, ...this.mirrors.mirrorL, ...this.mirrors.mirrorR].map((mesh) => ({
      mesh,
      pos: mesh.position.clone(),
      rot: mesh.rotation.clone(),
    }));

    // Lights: one material per side so each can break on its own.
    const lightSet = (meshes, mat, prefix) => {
      const out = { L: [], R: [] };
      const mats = { L: mat.clone(), R: mat.clone() };
      for (const mesh of meshes) {
        const side = mesh.position.x < 0 ? 'L' : 'R';
        mesh.material = mats[side];
        out[side].push(mesh);
      }
      return { meshes: out, mats, base: mat, prefix };
    };
    this.heads = lightSet(parts.heads, visual.headMat, 'headlight');
    this.tails = lightSet(parts.tails, visual.tailMat, 'taillight');
    this.brokenLight = new THREE.MeshStandardMaterial({ color: 0x2b2d31, roughness: 0.35, metalness: 0.4, flatShading: true });

    // Windshield crack overlay (not part of the cabin glass, so it shows in the cockpit view too).
    const ws = parts.windshield;
    this.crack = new THREE.Mesh(
      new THREE.PlaneGeometry(ws.w, ws.h),
      new THREE.MeshBasicMaterial({ map: getCrackTexture(), transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.crack.position.copy(ws.center);
    this.crack.quaternion.copy(ws.quat);
    this.crack.visible = false;
    this.crack.renderOrder = 2;
    body.add(this.crack);

    // Engine smoke / steam anchor (for the particle system).
    const engineFront = cfg.engineLayout !== 'mid';
    this.engineAnchor = new THREE.Vector3(0, beltY + 0.05, engineFront ? -this.front * 0.7 : this.rear * 0.55);

    // Wheels: add a non-spinning "hub" group between pivot and spin for camber/wobble/squash.
    for (const wp of visual.wheelPivots) {
      const hub = new THREE.Group();
      wp.pivot.remove(wp.spin);
      hub.add(wp.spin);
      wp.pivot.add(hub);
      wp.hub = hub;
    }
  }

  /** Apply a damage state (VehicleDamage or its serialized form). Cheap if nothing changed. */
  apply(state, revision = null) {
    if (revision !== null && revision === this.revision) return;
    this.revision = revision ?? -1;
    this.state = state;
    const dents = state?.dents || [];
    const P = state?.parts || {};
    const detached = state?.detached || {};
    this.deform(dents, P.hood || 0);

    // Loose / detached parts
    for (const l of this.loose) {
      l.mesh.position.copy(l.pos);
      l.mesh.rotation.copy(l.rot);
      l.mesh.visible = true;
    }
    for (const name of ['frontBumper', 'rearBumper']) {
      const dmg = P[name] || 0;
      for (const mesh of this.bumpers[name]) {
        if (detached[name]) mesh.visible = false;
        else if (dmg > 0.5) {
          // Hanging off one side: one corner dropped, tilted down.
          const k = Math.min(1, (dmg - 0.5) / 0.35);
          mesh.position.y -= 0.07 * k;
          mesh.rotation.z += (mesh.position.x >= 0 ? 0.12 : -0.12) * k + 0.05 * k;
          mesh.rotation.x += (name === 'frontBumper' ? -0.25 : 0.25) * k;
        }
      }
    }
    for (const name of ['mirrorL', 'mirrorR']) for (const mesh of this.mirrors[name]) mesh.visible = !detached[name];

    // Lights
    for (const set of [this.heads, this.tails]) {
      for (const side of ['L', 'R']) {
        const broken = (P[set.prefix + side] || 0) >= 1;
        for (const mesh of set.meshes[side]) mesh.material = broken ? this.brokenLight : set.mats[side];
      }
    }
    const ws = P.windshield || 0;
    this.crack.visible = ws > 0.08;
    this.crack.material.opacity = Math.min(0.95, 0.25 + ws * 0.9);
    this.crack.scale.setScalar(Math.min(1, 0.45 + ws));
  }

  get headlightsWorking() {
    const P = this.state?.parts || {};
    return (P.headlightL < 1 ? 1 : 0) + (P.headlightR < 1 ? 1 : 0);
  }

  deform(dents, hood) {
    const front = this.front, hw = this.halfWidth;
    const beltY = this.visual.design.cabin[0][1];
    const aZ = -this.visual.design.cabin[0][0]; // windshield base (body z)
    let moved = 0;
    for (const e of this.meshes) {
      const pos = e.mesh.geometry.attributes.position;
      const arr = pos.array, bp = e.bodyPos, base = e.base;
      const col = e.painted ? e.mesh.geometry.attributes.color.array : null;
      let any = false;
      for (let i = 0, n = pos.count; i < n; i++) {
        const x = bp[i * 3], y = bp[i * 3 + 1], z = bp[i * 3 + 2];
        _d.set(0, 0, 0);
        let scuff = 0;
        for (const dt of dents) {
          const dx = x - dt.p[0], dy = y - dt.p[1], dz = z - dt.p[2];
          const R = 0.32 + dt.depth * 1.9;
          const dist2 = dx * dx + dy * dy + dz * dz;
          if (dist2 > R * R) continue;
          const f = (1 - Math.sqrt(dist2) / R) ** 2;
          const s = dt.seed * 50;
          const n = noise3(x * 7 + s, y * 7, z * 7);
          const push = dt.depth * f * (0.55 + 0.9 * n);
          _d.x -= dt.d[0] * push;
          _d.y -= dt.d[1] * push * 0.6;
          _d.z -= dt.d[2] * push;
          // Crumple: sideways folds.
          const k = dt.depth * f * 0.35;
          _d.x += (noise3(x * 11 + s, y * 11 + 3, z * 11) - 0.5) * k;
          _d.y += (noise3(x * 11 + 7, y * 11 + s, z * 11) - 0.5) * k;
          _d.z += (noise3(x * 11, y * 11 + 5, z * 11 + s) - 0.5) * k;
          scuff += f * Math.min(1, dt.depth * 6) * (0.6 + noise3(x * 23 + s, y * 23, z * 23) * 0.8);
        }
        // Hood buckles upward in a ridge between the nose and the windshield.
        if (hood > 0.25 && y > beltY - 0.12 && z < aZ) {
          const t = Math.min(1, Math.max(0, (z + front) / (aZ + front)));
          _d.y += (hood - 0.25) * 0.16 * Math.sin(Math.PI * t) * (1 - Math.min(1, Math.abs(x) / hw) * 0.6);
        }
        // Safety cell: pillars, roof and glass deform far less than the crumple zones,
        // which also keeps the cockpit view usable after a big hit.
        if (y > beltY - 0.05 && z > aZ - 0.15 && z < this.rear * 0.55) _d.multiplyScalar(0.3);
        const len = _d.length();
        if (len > 0.45) _d.multiplyScalar(0.45 / len);
        if (len > 1e-5) any = true;
        if (len > 0.01) moved++;
        _d.applyMatrix3(e.toLocal);
        arr[i * 3] = base[i * 3] + _d.x;
        arr[i * 3 + 1] = base[i * 3 + 1] + _d.y;
        arr[i * 3 + 2] = base[i * 3 + 2] + _d.z;
        if (col) {
          // Scuffed paint: darker, desaturated, with streaks.
          const s = Math.min(0.75, scuff);
          col[i * 3] = 1 - s * 0.6;
          col[i * 3 + 1] = 1 - s * 0.55 + s * 0.05;
          col[i * 3 + 2] = 1 - s * 0.5 + s * 0.1;
        }
      }
      pos.needsUpdate = true;
      if (col) e.mesh.geometry.attributes.color.needsUpdate = true;
      if (e.smooth) e.mesh.geometry.computeVertexNormals();
      e.mesh.geometry.computeBoundingSphere();
      e.dented = any;
    }
    this.movedVertices = moved;
  }

  /** Per frame: lights follow the car's light state unless broken; wheels wobble. */
  update() {
    const v = this.visual;
    for (const side of ['L', 'R']) {
      this.tails.mats[side].emissiveIntensity = v.tailMat.emissiveIntensity;
      this.heads.mats[side].emissiveIntensity = v.headMat.emissiveIntensity;
    }
    const s = this.state;
    const veh = v.vehicle;
    const R = v.cfg.wheelRadius;
    v.wheelPivots.forEach((wp, i) => {
      const bend = s?.bend?.[i] || 0;
      const toe = s?.toe?.[i] || 0;
      const w = veh?.wheels?.[i];
      const spin = w ? w.spin : 0;
      const side = i % 2 === 0 ? -1 : 1;
      // Camber from bent suspension, plus a once-per-revolution wobble from a bent rim.
      wp.hub.rotation.z = side * (Math.abs(toe) * 1.2 + bend * 0.06) + bend * 0.07 * Math.sin(spin);
      wp.hub.rotation.y = bend * 0.05 * Math.cos(spin);
      const flat = w ? w.radius / R : 1 - ((s?.tires?.[i] ?? 1) < 0.2 ? 0.12 : 0);
      wp.hub.scale.set(1, flat, 1);
    });
  }

  /** Meshes for a part that just came off (the game turns them into debris), then hides them. */
  detachedMeshes(name) {
    if (this.bumpers[name]) return this.bumpers[name];
    if (this.mirrors[name]) return this.mirrors[name];
    return [];
  }
}

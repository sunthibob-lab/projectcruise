import * as THREE from 'three';

/**
 * Accumulates simple quads/boxes into one BufferGeometry (one draw call)
 * with vertex colors and world-scaled UVs.
 */
export class MeshBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.col = [];
    this.idx = [];
  }

  /** Quad from 4 corners (counter-clockwise seen from the front). */
  quad(a, b, c, d, n, uvs, color) {
    const base = this.pos.length / 3;
    for (const p of [a, b, c, d]) this.pos.push(p[0], p[1], p[2]);
    for (let i = 0; i < 4; i++) {
      this.nrm.push(n[0], n[1], n[2]);
      this.col.push(color.r, color.g, color.b);
    }
    this.uv.push(...uvs);
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /**
   * Axis-aligned box. opts: { uvScale: [u per m, v per m], top, bottom, sides, topColor, rotY }
   */
  box(cx, cy, cz, sx, sy, sz, color, opts = {}) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const [us, vs] = opts.uvScale || [1, 1];
    const rot = opts.rotY || 0;
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const P = (x, y, z) => [cx + x * cs + z * sn, cy + y, cz - x * sn + z * cs];
    const N = (x, y, z) => [x * cs + z * sn, y, -x * sn + z * cs];
    const sides = opts.sides !== false;
    if (sides) {
      // +z
      this.quad(P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, hy, hz), P(-hx, hy, hz), N(0, 0, 1),
        [0, 0, sx * us, 0, sx * us, sy * vs, 0, sy * vs], color);
      // -z
      this.quad(P(hx, -hy, -hz), P(-hx, -hy, -hz), P(-hx, hy, -hz), P(hx, hy, -hz), N(0, 0, -1),
        [0, 0, sx * us, 0, sx * us, sy * vs, 0, sy * vs], color);
      // +x
      this.quad(P(hx, -hy, hz), P(hx, -hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), N(1, 0, 0),
        [0, 0, sz * us, 0, sz * us, sy * vs, 0, sy * vs], color);
      // -x
      this.quad(P(-hx, -hy, -hz), P(-hx, -hy, hz), P(-hx, hy, hz), P(-hx, hy, -hz), N(-1, 0, 0),
        [0, 0, sz * us, 0, sz * us, sy * vs, 0, sy * vs], color);
    }
    if (opts.top !== false) {
      const tc = opts.topColor || color;
      (opts.topTo || this).quad(P(-hx, hy, hz), P(hx, hy, hz), P(hx, hy, -hz), P(-hx, hy, -hz), N(0, 1, 0),
        [0, 0, sx * us, 0, sx * us, sz * us, 0, sz * us], tc);
    }
    if (opts.bottom) {
      this.quad(P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, -hy, hz), P(-hx, -hy, hz), N(0, -1, 0),
        [0, 0, 1, 0, 1, 1, 0, 1], color);
    }
  }

  /** Flat horizontal rectangle (for road markings), optionally rotated about Y. */
  flat(cx, y, cz, sx, sz, color, rotY = 0) {
    const hx = sx / 2, hz = sz / 2;
    const cs = Math.cos(rotY), sn = Math.sin(rotY);
    const P = (x, z) => [cx + x * cs + z * sn, y, cz - x * sn + z * cs];
    this.quad(P(-hx, hz), P(hx, hz), P(hx, -hz), P(-hx, -hz), [0, 1, 0], [0, 0, sx, 0, sx, sz, 0, sz], color);
  }

  /** Gabled roof along the X axis. */
  gable(cx, baseY, cz, sx, sz, h, color, rotY = 0) {
    const hx = sx / 2, hz = sz / 2;
    const cs = Math.cos(rotY), sn = Math.sin(rotY);
    const P = (x, y, z) => [cx + x * cs + z * sn, baseY + y, cz - x * sn + z * cs];
    const N = (x, y, z) => {
      const l = Math.hypot(x, y, z);
      return [(x * cs + z * sn) / l, y / l, (-x * sn + z * cs) / l];
    };
    const slope = Math.hypot(hz, h);
    this.quad(P(-hx, 0, hz), P(hx, 0, hz), P(hx, h, 0), P(-hx, h, 0), N(0, hz, h), [0, 0, sx, 0, sx, slope, 0, slope], color);
    this.quad(P(hx, 0, -hz), P(-hx, 0, -hz), P(-hx, h, 0), P(hx, h, 0), N(0, hz, -h), [0, 0, sx, 0, sx, slope, 0, slope], color);
    // Gable ends (triangles as degenerate quads)
    this.quad(P(hx, 0, hz), P(hx, 0, -hz), P(hx, h, 0), P(hx, h, 0), N(1, 0, 0), [0, 0, 1, 0, 0.5, 1, 0.5, 1], color);
    this.quad(P(-hx, 0, -hz), P(-hx, 0, hz), P(-hx, h, 0), P(-hx, h, 0), N(-1, 0, 0), [0, 0, 1, 0, 0.5, 1, 0.5, 1], color);
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

import * as THREE from 'three';

/**
 * Pooled CPU particles drawn as two THREE.Points batches: additive (sparks,
 * glass glints) and normal blending (dust, smoke, small chunks). One draw call
 * each, fixed-size buffers, nothing allocated per particle.
 */
const VERT = `
attribute float size;
attribute float alpha;
attribute vec3 color;
varying float vAlpha;
varying vec3 vColor;
uniform float scale;
void main() {
  vAlpha = alpha;
  vColor = color;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = size * scale / max(0.1, -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const FRAG = `
varying float vAlpha;
varying vec3 vColor;
uniform float soft;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  if (d > 1.0) discard;
  float a = vAlpha * mix(1.0, 1.0 - d * d, soft);
  gl_FragColor = vec4(vColor, a);
}`;

class Batch {
  constructor(scene, max, additive) {
    this.max = max;
    this.n = 0;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.grow = new Float32Array(max);
    this.a0 = new Float32Array(max);
    const g = (this.geo = new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { scale: { value: 600 }, soft: { value: additive ? 1 : 0.6 } },
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    scene.add(this.points);
  }

  emit(p, v, color, size, life, grav, drag, alpha = 1, grow = 0) {
    let i = this.n;
    if (i >= this.max) i = Math.floor(Math.random() * this.max); // full: overwrite a random one
    else this.n++;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([v.x, v.y, v.z], i * 3);
    this.col.set([color.r, color.g, color.b], i * 3);
    this.size[i] = size;
    this.life[i] = this.maxLife[i] = life;
    this.grav[i] = grav;
    this.drag[i] = drag;
    this.a0[i] = this.alpha[i] = alpha;
    this.grow[i] = grow;
  }

  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        // Swap-remove with the last particle.
        const j = --this.n;
        if (i !== j) {
          this.pos.copyWithin(i * 3, j * 3, j * 3 + 3);
          this.vel.copyWithin(i * 3, j * 3, j * 3 + 3);
          this.col.copyWithin(i * 3, j * 3, j * 3 + 3);
          for (const a of [this.size, this.life, this.maxLife, this.grav, this.drag, this.a0, this.grow, this.alpha]) a[i] = a[j];
        }
        continue;
      }
      const k = i * 3, dr = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[k] *= dr;
      this.vel[k + 1] = this.vel[k + 1] * dr - this.grav[i] * dt;
      this.vel[k + 2] *= dr;
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
      if (this.pos[k + 1] < 0.02 && this.vel[k + 1] < 0) {
        // Bounce off the road, losing most energy.
        this.pos[k + 1] = 0.02;
        this.vel[k + 1] *= -0.3;
        this.vel[k] *= 0.6;
        this.vel[k + 2] *= 0.6;
      }
      this.size[i] += this.grow[i] * dt;
      const t = this.life[i] / this.maxLife[i];
      this.alpha[i] = this.a0[i] * Math.min(1, t * 2.5);
      i++;
    }
    const g = this.geo;
    for (const name of ['position', 'color', 'size', 'alpha']) g.attributes[name].needsUpdate = true;
    g.setDrawRange(0, this.n);
  }
}

const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const rand = (a, b) => a + Math.random() * (b - a);

export class Particles {
  constructor(scene) {
    this.glow = new Batch(scene, 600, true);
    this.solid = new Batch(scene, 700, false);
  }

  setPixelScale(heightPx, fovDeg) {
    // World-size particles: pixels per metre at distance 1.
    const s = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
    this.glow.mat.uniforms.scale.value = s;
    this.solid.mat.uniforms.scale.value = s;
  }

  /** Random direction in the hemisphere around n, spread 0..1. */
  static dir(n, spread, out = _v) {
    out.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize().multiplyScalar(spread).add(n).normalize();
    return out;
  }

  /** Metal-on-metal / metal-on-concrete sparks. base: car velocity at impact. */
  sparks(p, normal, base, intensity) {
    const n = Math.min(60, Math.round(8 + intensity * 50));
    for (let i = 0; i < n; i++) {
      const d = Particles.dir(normal, 1.3);
      const s = rand(3, 9) * (0.5 + intensity);
      _p.set(base.x * 0.5 + d.x * s, base.y * 0.2 + d.y * s + 1.5, base.z * 0.5 + d.z * s);
      _c.setRGB(1, rand(0.55, 0.85), rand(0.15, 0.35));
      this.glow.emit(p, _p, _c, rand(0.03, 0.06), rand(0.25, 0.6), 9.8, 1.5, 1);
    }
  }

  dust(p, base, intensity, color = 0x9a9488) {
    const n = Math.min(26, Math.round(4 + intensity * 20));
    const c = _c.setHex(color);
    for (let i = 0; i < n; i++) {
      _p.set(base.x * 0.25 + rand(-1.5, 1.5), rand(0.3, 1.6), base.z * 0.25 + rand(-1.5, 1.5));
      const q = _v.copy(p).add({ x: rand(-0.4, 0.4), y: rand(-0.2, 0.2), z: rand(-0.4, 0.4) });
      this.solid.emit(q, _p, c, rand(0.35, 0.7), rand(0.8, 1.6), -0.2, 1.8, rand(0.25, 0.45), 1.2);
    }
  }

  glass(p, normal, base, count = 24) {
    for (let i = 0; i < count; i++) {
      const d = Particles.dir(normal, 1.0);
      const s = rand(1.5, 4.5);
      _p.set(base.x * 0.6 + d.x * s, d.y * s + 1.2, base.z * 0.6 + d.z * s);
      _c.setRGB(rand(0.6, 0.85), rand(0.8, 0.95), 1);
      this.glow.emit(p, _p, _c, rand(0.03, 0.05), rand(0.8, 1.5), 9.8, 0.4, 0.7);
    }
  }

  /** Small bits of paint / plastic. */
  chunks(p, normal, base, color, count = 10) {
    const c = _c.set(color);
    for (let i = 0; i < count; i++) {
      const d = Particles.dir(normal, 1.2);
      const s = rand(2, 5);
      _p.set(base.x * 0.6 + d.x * s, d.y * s + 2, base.z * 0.6 + d.z * s);
      this.solid.emit(p, _p, c, rand(0.05, 0.09), rand(1.2, 2.2), 9.8, 0.3, 1);
    }
  }

  /** Engine smoke (call every frame while damaged): level 0..1. */
  smoke(p, base, level, dt) {
    this._smokeAcc = (this._smokeAcc || 0) + dt * (4 + level * 22);
    while (this._smokeAcc >= 1) {
      this._smokeAcc -= 1;
      const g = level > 0.75 ? 0.12 : level > 0.4 ? 0.3 : 0.75; // white steam -> black smoke
      _c.setRGB(g, g, g * 1.02);
      _p.set(base.x * 0.3 + rand(-0.3, 0.3), rand(0.8, 1.6), base.z * 0.3 + rand(-0.3, 0.3));
      this.solid.emit(p, _p, _c, rand(0.25, 0.45), rand(1.2, 2.2), -0.6, 0.9, 0.18 + level * 0.3, 0.9);
    }
  }

  update(dt) {
    this.glow.update(dt);
    this.solid.update(dt);
  }
}

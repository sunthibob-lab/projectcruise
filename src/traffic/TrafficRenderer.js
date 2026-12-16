import * as THREE from 'three';
import { MODELS, wheelModel } from './TrafficModels.js';

const MAX_PER_STYLE = 64;

/**
 * Draws all traffic cars with a few instanced draw calls per vehicle type:
 * body paint, details, brake lights, turn signals (left / right, blinking) and
 * the police light bar. Wheels of all types share one instanced mesh.
 */
export class TrafficRenderer {
  constructor(scene) {
    this.scene = scene;
    const paintMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.25, flatShading: true });
    const detailMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.2, flatShading: true });
    const lightMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    const wheelMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, flatShading: true });

    const mk = (geo, mat, n, shadow, color = true) => {
      const m = new THREE.InstancedMesh(geo, mat, n);
      m.count = 0;
      m.frustumCulled = false; // instances span the whole city
      m.castShadow = shadow;
      m.receiveShadow = true;
      if (color) m.setColorAt(0, new THREE.Color());
      scene.add(m);
      return m;
    };
    this.styles = {};
    for (const [name, build] of Object.entries(MODELS)) {
      const g = build();
      const st = {
        paint: mk(g.paint, paintMat, MAX_PER_STYLE, true),
        detail: mk(g.detail, detailMat, MAX_PER_STYLE, false, false),
        lights: mk(g.lights, lightMat, MAX_PER_STYLE, false),
        sigL: mk(g.sigL, lightMat, MAX_PER_STYLE, false),
        sigR: mk(g.sigR, lightMat, MAX_PER_STYLE, false),
      };
      if (g.barL) {
        st.barL = mk(g.barL, lightMat, MAX_PER_STYLE, false);
        st.barR = mk(g.barR, lightMat, MAX_PER_STYLE, false);
        st.barBase = mk(g.barBase, detailMat, MAX_PER_STYLE, false, false);
      }
      this.styles[name] = st;
    }
    this.wheels = mk(wheelModel(), wheelMat, MAX_PER_STYLE * 4 * 2, true, false);

    this._m = new THREE.Matrix4();
    this._w = new THREE.Matrix4();
    this._pos = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._one = new THREE.Vector3(1, 1, 1);
    this._wq = new THREE.Quaternion();
    this._e = new THREE.Euler(0, 0, 0, 'YXZ');
    this._ws = new THREE.Vector3();
    this._wp = new THREE.Vector3();
    this._c = new THREE.Color();
    this.time = 0;
  }

  update(cars, alpha, dt = 1 / 60) {
    this.time += dt;
    const blink = Math.floor(this.time * 2.6) % 2 === 0;
    const flash = Math.floor(this.time * 5) % 2 === 0;
    const counts = {};
    let wheelCount = 0;
    for (const car of cars) {
      const v = car.vehicle;
      const st = this.styles[car.style];
      if (!st) continue;
      const i = (counts[car.style] = counts[car.style] || 0);
      counts[car.style]++;
      if (i >= MAX_PER_STYLE) continue;
      this._pos.lerpVectors(v.prevPosition, v.position, alpha);
      this._quat.slerpQuaternions(v.prevQuaternion, v.quaternion, alpha);
      const m = this._m.compose(this._pos, this._quat, this._one);
      st.paint.setMatrixAt(i, m);
      st.detail.setMatrixAt(i, m);
      st.lights.setMatrixAt(i, m);
      st.sigL.setMatrixAt(i, m);
      st.sigR.setMatrixAt(i, m);
      st.paint.setColorAt(i, this._c.set(car.color));
      const b = v.brake > 0.05 || car.braking ? 1.0 : 0.28;
      st.lights.setColorAt(i, this._c.setRGB(b, b, b));
      const hz = car.hazard;
      const on = blink ? 1 : 0.12;
      st.sigL.setColorAt(i, this._c.setScalar(hz || car.signal === 'left' ? on : 0.12));
      st.sigR.setColorAt(i, this._c.setScalar(hz || car.signal === 'right' ? on : 0.12));
      if (st.barL) {
        st.barL.setMatrixAt(i, m);
        st.barR.setMatrixAt(i, m);
        st.barBase.setMatrixAt(i, m);
        const lit = car.siren;
        st.barL.setColorAt(i, lit ? (flash ? this._c.setRGB(1, 0.05, 0.05) : this._c.setRGB(0.25, 0.02, 0.02)) : this._c.setRGB(0.25, 0.04, 0.04));
        st.barR.setColorAt(i, lit ? (flash ? this._c.setRGB(0.05, 0.12, 0.25) : this._c.setRGB(0.1, 0.3, 1)) : this._c.setRGB(0.04, 0.06, 0.25));
      }

      const sr = v.cfg.wheelRadius / 0.34, sw = v.cfg.wheelWidth / 0.24;
      this._ws.set(sw, sr, sr);
      for (const w of v.wheels) {
        this._e.set(-w.spin, w.steer, 0);
        this._wq.setFromEuler(this._e);
        this._w.compose(this._wp.set(w.mount.x, w.mount.y - w.length, w.mount.z), this._wq, this._ws);
        this.wheels.setMatrixAt(wheelCount++, this._w.premultiply(m));
      }
    }
    for (const [name, st] of Object.entries(this.styles)) {
      const n = Math.min(counts[name] || 0, MAX_PER_STYLE);
      for (const mesh of Object.values(st)) {
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    this.wheels.count = Math.min(wheelCount, this.wheels.instanceMatrix.count);
    this.wheels.instanceMatrix.needsUpdate = true;
  }
}

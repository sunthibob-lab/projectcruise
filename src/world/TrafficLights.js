import * as THREE from 'three';
import { SURFACES } from '../physics/PhysicsWorld.js';

const PHASES = [
  { name: 'NS_GREEN', t: 12, ns: 'green', ew: 'red' },
  { name: 'NS_YELLOW', t: 3, ns: 'yellow', ew: 'red' },
  { name: 'ALL_RED', t: 1.5, ns: 'red', ew: 'red' },
  { name: 'EW_GREEN', t: 12, ns: 'red', ew: 'green' },
  { name: 'EW_YELLOW', t: 3, ns: 'red', ew: 'yellow' },
  { name: 'ALL_RED', t: 1.5, ns: 'red', ew: 'red' },
];
const COLORS = { red: 0xff2a1a, yellow: 0xffb31a, green: 0x2aff6a };

/**
 * Signalized intersections (right-hand traffic). Visuals are instanced, the
 * signal state is shared by all intersections and exposed for future traffic AI.
 */
export class TrafficLights {
  constructor(scene, physics, roadLines, roadWidth) {
    this.phaseIndex = 0;
    this.timer = 0;
    this.mats = {};
    for (const g of ['ns', 'ew']) {
      this.mats[g] = {};
      for (const [c, hex] of Object.entries(COLORS)) {
        this.mats[g][c] = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: hex, emissiveIntensity: 0 });
      }
    }

    const approaches = [
      // [corner sx, corner sz, facing yaw, group]
      [1, 1, 0, 'ns'], // northbound traffic comes from +z
      [-1, -1, Math.PI, 'ns'],
      [-1, 1, -Math.PI / 2, 'ew'],
      [1, -1, Math.PI / 2, 'ew'],
    ];
    const o = roadWidth / 2 + 0.9;
    const items = [];
    // Inner intersections only (outer ring is unsignalized).
    for (let i = 1; i < roadLines.length - 1; i++) {
      for (let j = 1; j < roadLines.length - 1; j++) {
        for (const [sx, sz, yaw, group] of approaches) {
          items.push({ x: roadLines[i] + sx * o, z: roadLines[j] + sz * o, yaw, group });
        }
      }
    }

    const metal = new THREE.MeshStandardMaterial({ color: 0x2f3439, roughness: 0.5, metalness: 0.5 });
    const housingMat = new THREE.MeshStandardMaterial({ color: 0x1c1f22, roughness: 0.7 });
    const poleGeo = new THREE.CylinderGeometry(0.1, 0.13, 5.6, 8).translate(0, 2.8 + 0.15, 0);
    const armGeo = new THREE.BoxGeometry(5.2, 0.12, 0.12).translate(-2.6, 5.4, 0);
    const housingGeo = new THREE.BoxGeometry(0.42, 1.15, 0.3).translate(-4.6, 4.95, 0);
    const lampGeo = new THREE.CylinderGeometry(0.13, 0.13, 0.06, 10).rotateX(Math.PI / 2);

    const n = items.length;
    const poles = new THREE.InstancedMesh(poleGeo, metal, n);
    const arms = new THREE.InstancedMesh(armGeo, metal, n);
    const housings = new THREE.InstancedMesh(housingGeo, housingMat, n);
    poles.castShadow = arms.castShadow = housings.castShadow = true;
    const dummy = new THREE.Object3D();
    const lampOffsets = { red: 5.33, yellow: 4.95, green: 4.57 };
    const lampLists = { ns: { red: [], yellow: [], green: [] }, ew: { red: [], yellow: [], green: [] } };

    items.forEach((it, k) => {
      dummy.position.set(it.x, 0, it.z);
      dummy.rotation.set(0, it.yaw, 0);
      dummy.updateMatrix();
      poles.setMatrixAt(k, dummy.matrix);
      arms.setMatrixAt(k, dummy.matrix);
      housings.setMatrixAt(k, dummy.matrix);
      for (const c of Object.keys(lampOffsets)) {
        const m = new THREE.Matrix4().makeTranslation(-4.6, lampOffsets[c], 0.16);
        lampLists[it.group][c].push(dummy.matrix.clone().multiply(m));
      }
      physics.addStaticCylinder(it.x, 2.95, it.z, 2.8, 0.13, SURFACES.default);
    });
    scene.add(poles, arms, housings);

    for (const g of ['ns', 'ew']) {
      for (const c of Object.keys(lampOffsets)) {
        const list = lampLists[g][c];
        const mesh = new THREE.InstancedMesh(lampGeo, this.mats[g][c], list.length);
        list.forEach((m, k) => mesh.setMatrixAt(k, m));
        scene.add(mesh);
      }
    }
    this.apply();
  }

  get phase() {
    return PHASES[this.phaseIndex];
  }

  /** 'green' | 'yellow' | 'red' for a travel axis ('ns' or 'ew'). */
  signal(axis) {
    return this.phase[axis];
  }

  /** Seconds the axis stays red from now on (0 if it is not red), counting the all-red gaps. */
  redRemaining(axis) {
    if (this.phase[axis] !== 'red') return 0;
    let t = this.phase.t - this.timer;
    for (let k = 1; k < PHASES.length; k++) {
      const ph = PHASES[(this.phaseIndex + k) % PHASES.length];
      if (ph[axis] !== 'red') break;
      t += ph.t;
    }
    return t;
  }

  apply() {
    const p = this.phase;
    for (const g of ['ns', 'ew']) {
      for (const c of Object.keys(COLORS)) {
        const on = p[g] === c;
        this.mats[g][c].emissiveIntensity = on ? 2.2 : 0.04;
      }
    }
  }

  update(dt) {
    this.timer += dt;
    if (this.timer >= this.phase.t) {
      this.timer = 0;
      this.phaseIndex = (this.phaseIndex + 1) % PHASES.length;
      this.apply();
    }
  }
}

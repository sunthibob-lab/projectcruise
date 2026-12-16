import * as THREE from 'three';
import { GROUP, groups } from '../physics/PhysicsWorld.js';

/**
 * Detached car parts as real rigid bodies: they fly off with the car's velocity
 * plus the impact, tumble, and come to rest on the road. They collide with the
 * world only (cars drive through them instead of being damaged or launched by
 * them), live for a while, and the oldest are recycled.
 */
const MAX = 12;
const LIFE = 25;

export class Debris {
  constructor(scene, physics) {
    this.scene = scene;
    this.physics = physics;
    this.items = [];
  }

  /**
   * meshes: the car's part meshes (world transforms are read, then the meshes are hidden).
   * vel: world velocity of the car; push: extra impulse direction (world, unit).
   */
  spawn(meshes, vel, push, strength = 1) {
    const R = this.physics.RAPIER;
    const world = this.physics.world;
    for (const src of meshes) {
      if (!src.visible) continue;
      src.updateWorldMatrix(true, false);
      const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3();
      src.matrixWorld.decompose(pos, quat, scl);
      const geo = src.geometry.clone();
      geo.computeBoundingBox();
      const bb = geo.boundingBox;
      const center = bb.getCenter(new THREE.Vector3());
      geo.translate(-center.x, -center.y, -center.z);
      const half = bb.getSize(new THREE.Vector3()).multiplyScalar(0.5).multiply(scl);
      const mesh = new THREE.Mesh(geo, src.material);
      mesh.castShadow = true;
      this.scene.add(mesh);
      pos.add(center.multiply(scl).applyQuaternion(quat));
      src.visible = false;

      const body = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(pos.x, pos.y, pos.z)
          .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
          .setLinearDamping(0.15)
          .setAngularDamping(0.4)
          .setCcdEnabled(true),
      );
      const hx = Math.max(0.02, half.x), hy = Math.max(0.02, half.y), hz = Math.max(0.02, half.z);
      world.createCollider(
        R.ColliderDesc.cuboid(hx, hy, hz)
          .setDensity(180) // light plastic / sheet metal
          .setFriction(0.7)
          .setRestitution(0.25)
          .setCollisionGroups(groups(GROUP.PROP, GROUP.STATIC)),
        body,
      );
      const s = 2 + strength * 3;
      body.setLinvel({ x: vel.x * 0.8 + push.x * s + (Math.random() - 0.5), y: vel.y * 0.5 + 1.5 + Math.random() * 2, z: vel.z * 0.8 + push.z * s + (Math.random() - 0.5) }, true);
      body.setAngvel({ x: (Math.random() - 0.5) * 12, y: (Math.random() - 0.5) * 12, z: (Math.random() - 0.5) * 12 }, true);
      this.items.push({ mesh, body, age: 0 });
      if (this.items.length > MAX) this.remove(this.items.shift());
    }
  }

  remove(it) {
    this.scene.remove(it.mesh);
    it.mesh.geometry.dispose();
    this.physics.world.removeRigidBody(it.body);
  }

  update(dt) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      it.age += dt;
      const t = it.body.translation();
      if (it.age > LIFE || t.y < -20) {
        this.remove(it);
        this.items.splice(i, 1);
        continue;
      }
      const r = it.body.rotation();
      it.mesh.position.set(t.x, t.y, t.z);
      it.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }

  clear() {
    for (const it of this.items) this.remove(it);
    this.items.length = 0;
  }
}

import RAPIER from '@dimforge/rapier3d-compat';

/** Surface definitions: grip multiplies tire friction, rolling multiplies rolling resistance. */
export const SURFACES = {
  asphalt: { name: 'asphalt', grip: 1.0, rolling: 1.0, bumpiness: 0 },
  concrete: { name: 'concrete', grip: 0.95, rolling: 1.1, bumpiness: 0 },
  curb: { name: 'curb', grip: 0.9, rolling: 1.2, bumpiness: 0 },
  grass: { name: 'grass', grip: 0.62, rolling: 5.0, bumpiness: 0.012 },
  dirt: { name: 'dirt', grip: 0.72, rolling: 3.0, bumpiness: 0.008 },
  default: { name: 'default', grip: 0.9, rolling: 1.0, bumpiness: 0 },
};

// Collision groups (16-bit membership << 16 | 16-bit filter).
export const GROUP = {
  STATIC: 0x0001,
  VEHICLE: 0x0002,
  PROP: 0x0004,
};
export function groups(member, filter) {
  return ((member & 0xffff) << 16) | (filter & 0xffff);
}

export class PhysicsWorld {
  static async create() {
    await RAPIER.init();
    return new PhysicsWorld();
  }

  constructor() {
    this.RAPIER = RAPIER;
    this.dt = 1 / 120;
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = this.dt;
    this.surfaceByCollider = new Map();
    this.staticBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.eventQueue = new RAPIER.EventQueue(true);
    this.contactListeners = [];
    this.obstacles = []; // solid static boxes/cylinders above the pavement (for pedestrian steering)
  }

  setSurface(collider, surface) {
    this.surfaceByCollider.set(collider.handle, surface);
  }

  surfaceOf(collider) {
    return this.surfaceByCollider.get(collider.handle) || SURFACES.default;
  }

  /** Static box. `rotY` optional yaw in radians. */
  addStaticBox(x, y, z, hx, hy, hz, surface = SURFACES.default, rotY = 0, friction = 0.8) {
    const desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(x, y, z)
      .setFriction(friction)
      .setCollisionGroups(groups(GROUP.STATIC, 0xffff));
    if (rotY) {
      const s = Math.sin(rotY / 2);
      desc.setRotation({ x: 0, y: s, z: 0, w: Math.cos(rotY / 2) });
    }
    const col = this.world.createCollider(desc, this.staticBody);
    this.setSurface(col, surface);
    // Remember solid obstacles that stand above the pavement (pedestrians steer around them).
    if (y + hy > 0.45 && y - hy < 1.2) this.obstacles.push({ x, z, hx, hz, rot: rotY, top: y + hy });
    return col;
  }

  /** Static box with an arbitrary quaternion rotation (for ramps). */
  addStaticBoxRotated(pos, half, quat, surface = SURFACES.default, friction = 0.8) {
    const desc = RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
      .setFriction(friction)
      .setCollisionGroups(groups(GROUP.STATIC, 0xffff));
    const col = this.world.createCollider(desc, this.staticBody);
    this.setSurface(col, surface);
    return col;
  }

  addStaticCylinder(x, y, z, halfHeight, radius, surface = SURFACES.default) {
    const desc = RAPIER.ColliderDesc.cylinder(halfHeight, radius)
      .setTranslation(x, y, z)
      .setCollisionGroups(groups(GROUP.STATIC, 0xffff));
    const col = this.world.createCollider(desc, this.staticBody);
    this.setSurface(col, surface);
    if (y + halfHeight > 0.45 && y - halfHeight < 1.2) this.obstacles.push({ x, z, hx: radius, hz: radius, rot: 0, top: y + halfHeight, round: true });
    return col;
  }

  /** fn(collider1, collider2, forceMagnitude) for contact force events above a collider's threshold. */
  onContactForce(fn) {
    this.contactListeners.push(fn);
  }

  step() {
    this.world.step(this.eventQueue);
    this.eventQueue.drainContactForceEvents((e) => {
      const c1 = this.world.getCollider(e.collider1());
      const c2 = this.world.getCollider(e.collider2());
      const f = e.totalForceMagnitude();
      for (const fn of this.contactListeners) fn(c1, c2, f);
    });
  }

  removeBody(body) {
    for (let i = 0; i < body.numColliders(); i++) this.surfaceByCollider.delete(body.collider(i).handle);
    this.world.removeRigidBody(body);
  }
}

import * as THREE from 'three';

/**
 * Vehicle damage: impact detection, location-sensitive damage, and the
 * physical consequences for driving.
 *
 * DETECTION. The car's own forces (suspension, tires, aero) are applied as
 * impulses before the physics step, so the velocity the body *should* have after
 * the step is known. Whatever velocity change remains after Rapier's step is the
 * contact impulse from the world (walls, other cars, the ground under the
 * chassis), divided by this car's mass. That is real momentum transfer: a heavy
 * car loses less speed hitting a light one, and takes less damage.
 *
 * The velocity change is summed over a short sliding window. An impact episode
 * starts when it passes a threshold (small bumps never do), and damage is dealt
 * only when the episode's peak grows, so one continuous contact (scraping a wall,
 * pushing a car) can't keep re-damaging the car.
 *
 * LOCATION. Rapier's contact manifold gives the contact point and normal, so
 * damage lands on the hit zone, the nearest wheels and the parts there.
 *
 * CONSEQUENCES (see applyToVehicle and Vehicle.js): engine damage reduces torque
 * and top speed, causes misfires and finally stalls the engine; bent wheels get
 * toe misalignment (the car pulls) and wobble (a real vertical force that
 * shakes the car); suspension damage softens and sags the corner and slows the
 * steering; tire damage cuts grip, and a flat tire has a smaller rolling radius.
 */

const WINDOW = 10; // steps (~83 ms at 120 Hz)
export const IMPACT_THRESHOLD = 1.6; // m/s of velocity change that counts as an impact (sound, sparks)
export const DAMAGE_THRESHOLD = 3.0; // m/s before anything breaks (~10 km/h into a wall)
const PEAK_STEP = 0.25; // m/s the peak must grow before more damage is dealt
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();

export const CONDITION_LEVELS = [
  { min: 0.75, key: 'good', label: 'Good' },
  { min: 0.5, key: 'moderate', label: 'Moderate damage' },
  { min: 0.25, key: 'severe', label: 'Severe damage' },
  { min: -1, key: 'critical', label: 'Critical' },
];
export const levelOf = (x) => CONDITION_LEVELS.find((l) => x >= l.min);

/** Damage (0..1 of a zone) dealt by an impact with velocity change dv (m/s). */
export function damageFromDv(dv, toughness = 1) {
  if (dv <= DAMAGE_THRESHOLD) return 0;
  return Math.min(1.5, (Math.pow(dv - DAMAGE_THRESHOLD, 1.35) * 0.018) / toughness);
}

/** Condition of a saved damage state (garage display) without a vehicle. */
export function conditionOf(state) {
  if (!state) return { overall: 1, level: CONDITION_LEVELS[0], failed: false };
  const d = Object.create(VehicleDamage.prototype);
  Object.assign(d, state);
  return { overall: d.overall, level: d.level, failed: !!state.failed };
}

export class VehicleDamage {
  constructor(vehicle, { lite = false } = {}) {
    this.v = vehicle;
    this.cfg = vehicle.cfg;
    this.lite = lite; // traffic: no contact queries
    this.toughness = this.cfg.toughness ?? 1;
    this.engineZone = this.cfg.engineLayout === 'mid' ? 'rear' : 'front';
    this.listeners = [];
    this.ring = new Float32Array(WINDOW * 3);
    this.ringIdx = 0;
    this.sum = new THREE.Vector3();
    this.predicted = new THREE.Vector3();
    this.hasPrediction = false;
    this.episode = null;
    this.reset();
  }

  onImpact(fn) {
    this.listeners.push(fn);
  }

  reset() {
    this.engine = 1;
    this.tires = [1, 1, 1, 1];
    this.susp = [1, 1, 1, 1];
    this.toe = [0, 0, 0, 0]; // rad, bent steering/suspension geometry
    this.bend = [0, 0, 0, 0]; // 0..1 bent rim (wobble)
    this.zones = { front: 0, rear: 0, left: 0, right: 0 };
    this.parts = {
      frontBumper: 0, rearBumper: 0, hood: 0, doorL: 0, doorR: 0, windshield: 0,
      headlightL: 0, headlightR: 0, taillightL: 0, taillightR: 0, mirrorL: 0, mirrorR: 0,
    };
    this.detached = { frontBumper: false, rearBumper: false, mirrorL: false, mirrorR: false };
    this.dents = []; // { p:[x,y,z], d:[x,y,z] (toward the obstacle), depth }
    this.failed = false;
    this.failReason = '';
    this.misfireTime = 0;
    this.revision = (this.revision || 0) + 1;
    this.episode = null;
    this.ring.fill(0);
    this.sum.set(0, 0, 0);
    this.hasPrediction = false;
    if (this.v.wheels) this.applyToVehicle();
  }

  // ------------------------------------------------------------------ condition
  get tireHealth() {
    return this.tires.reduce((a, b) => a + b, 0) / 4;
  }
  get suspHealth() {
    let s = 0;
    for (let i = 0; i < 4; i++) s += this.susp[i] * (1 - Math.min(1, Math.abs(this.toe[i]) / 0.1) * 0.35) * (1 - this.bend[i] * 0.3);
    return s / 4;
  }
  get bodyHealth() {
    const z = Object.values(this.zones);
    const max = Math.max(...z), avg = z.reduce((a, b) => a + b, 0) / 4;
    return clamp01(1 - (0.6 * max + 0.4 * avg));
  }
  get overall() {
    return clamp01(0.35 * this.engine + 0.2 * this.tireHealth + 0.2 * this.suspHealth + 0.25 * this.bodyHealth);
  }
  get level() {
    return this.failed ? CONDITION_LEVELS[3] : levelOf(this.overall);
  }

  // ------------------------------------------------------------------ detection
  /** Called at the end of Vehicle.step(): velocity after our own impulses, plus gravity. */
  predict(dt) {
    const lv = this.v.body.linvel();
    this.predicted.set(lv.x, lv.y - 9.81 * dt, lv.z);
    this.hasPrediction = true;
  }

  /** Called after the physics step. */
  detect(dt) {
    if (!this.hasPrediction) return;
    this.hasPrediction = false;
    const lv = this.v.body.linvel();
    const dx = lv.x - this.predicted.x, dy = lv.y - this.predicted.y, dz = lv.z - this.predicted.z;
    const r = this.ring, k = this.ringIdx * 3;
    this.sum.x += dx - r[k];
    this.sum.y += dy - r[k + 1];
    this.sum.z += dz - r[k + 2];
    r[k] = dx;
    r[k + 1] = dy;
    r[k + 2] = dz;
    this.ringIdx = (this.ringIdx + 1) % WINDOW;
    const m = this.sum.length();

    if (m > IMPACT_THRESHOLD) {
      if (!this.episode) this.episode = { peak: IMPACT_THRESHOLD, quiet: 0, hits: 0 };
      const ep = this.episode;
      ep.quiet = 0;
      if (m > ep.peak + PEAK_STEP) {
        const before = damageFromDv(ep.peak, this.toughness);
        const after = damageFromDv(m, this.toughness);
        ep.peak = m;
        this.impact(after - before, m, ep.hits++ === 0);
      }
    } else if (this.episode) {
      this.episode.quiet += dt;
      if (this.episode.quiet > 0.25 && m < IMPACT_THRESHOLD * 0.6) this.episode = null;
    }
  }

  /** Contact info from Rapier: world point, world normal (pointing away from us), other collider. */
  queryContact() {
    const v = this.v;
    const world = v.physics.world;
    let best = null, bestImp = -1;
    world.contactPairsWith(v.collider, (other) => {
      world.contactPair(v.collider, other, (man, flipped) => {
        const n = man.numSolverContacts();
        if (!n) return;
        let imp = 0;
        for (let i = 0; i < man.numContacts(); i++) imp += man.contactImpulse(i);
        if (imp <= bestImp) return;
        bestImp = imp;
        const p = new THREE.Vector3();
        for (let i = 0; i < n; i++) {
          const sp = man.solverContactPoint(i);
          p.x += sp.x / n; p.y += sp.y / n; p.z += sp.z / n;
        }
        const nn = man.normal();
        const s = flipped ? -1 : 1; // normal from us (collider1) toward the other
        best = { point: p, normal: new THREE.Vector3(nn.x * s, nn.y * s, nn.z * s), other };
      });
    });
    return best;
  }

  classify(contact, dirWorld) {
    if (!contact) return dirWorld.y < -0.7 ? 'ground' : 'object';
    if (Math.abs(contact.normal.y) > 0.7) return 'ground';
    const other = contact.other;
    const parent = other.parent();
    if (parent && parent.isDynamic()) return 'vehicle';
    const surf = this.v.physics.surfaceOf(other).name;
    return surf === 'default' ? 'pole' : 'wall';
  }

  impact(amount, dv, first) {
    const v = this.v;
    // Direction from the car toward what it hit: opposite to the velocity change.
    const dirW = _v.copy(this.sum).normalize().negate();
    const contact = this.lite ? null : this.queryContact();
    if (contact && contact.normal.dot(dirW) > -0.2) dirW.lerp(contact.normal, 0.5).normalize();
    const kind = this.classify(contact, dirW);
    const invQ = _q.copy(v.quaternion).invert();
    const dirL = dirW.clone().applyQuaternion(invQ);
    let pL;
    if (contact) {
      pL = contact.point.clone().sub(v.position).applyQuaternion(invQ);
    } else {
      // No manifold (traffic): project the direction onto the chassis box.
      const [hx, hy, hz] = this.cfg.chassisHalfExtents;
      const [ox, oy, oz] = this.cfg.chassisOffset;
      const s = 1 / Math.max(Math.abs(dirL.x) / hx, Math.abs(dirL.y) / hy, Math.abs(dirL.z) / hz, 1e-6);
      pL = new THREE.Vector3(ox + dirL.x * s, oy + dirL.y * s, oz + dirL.z * s);
    }
    const ev = this.applyImpact(pL, dirL, amount, dv, kind);
    ev.first = first;
    ev.worldPoint = contact ? contact.point : pL.clone().applyQuaternion(v.quaternion).add(v.position);
    ev.worldNormal = dirW.clone();
    for (const fn of this.listeners) fn(ev);
    return ev;
  }

  /**
   * Deal `amount` of damage at body-space point pL. dirL: unit vector from the
   * car toward the obstacle (body space). Returns an event describing what broke.
   */
  applyImpact(pL, dirL, amount, dv = 0, kind = 'object') {
    const ev = { amount, dv, kind, broken: [], detached: [], localPoint: pL.clone(), localDir: dirL.clone() };
    if (amount <= 0) return ev;
    const c = this.cfg;
    const [hx, , hz] = c.chassisHalfExtents;
    const z = this.zones, P = this.parts;
    // Zone weights from where the contact is and which way the force came from.
    const fwd = Math.max(0, -dirL.z) + Math.max(0, (-pL.z / hz - 0.55) * 1.5);
    const back = Math.max(0, dirL.z) + Math.max(0, (pL.z / hz - 0.55) * 1.5);
    const left = Math.max(0, -dirL.x) + Math.max(0, (-pL.x / hx - 0.6) * 1.2);
    const right = Math.max(0, dirL.x) + Math.max(0, (pL.x / hx - 0.6) * 1.2);
    const sum = fwd + back + left + right || 1;
    const w = { front: fwd / sum, rear: back / sum, left: left / sum, right: right / sum };
    const vertical = Math.abs(dirL.y);
    const horiz = 1 - Math.max(0, (vertical - 0.5) / 0.5);
    const a = amount;
    for (const k of Object.keys(z)) z[k] = clamp01(z[k] + a * w[k] * horiz * 1.15);

    // Engine: hit hardest through its own zone; any big shock hurts a little.
    const before = this.engine;
    this.engine = clamp01(this.engine - a * w[this.engineZone] * horiz * 0.95 - Math.max(0, a - 0.12) * 0.15);
    if (this.engine < before - 0.02) ev.broken.push('engine');

    // Wheels near the contact: tires, suspension, alignment, bent rims.
    c.wheelMounts.forEach((m, i) => {
      const d = Math.hypot(m[0] - pL.x, m[2] - pL.z);
      const prox = clamp01(1 - d / 1.5) * horiz;
      if (prox <= 0) return;
      const h = a * prox;
      this.tires[i] = clamp01(this.tires[i] - h * 0.85);
      this.susp[i] = clamp01(this.susp[i] - h * 0.8);
      // A hit from the side pushes the wheel's leading edge inward: toe toward the hit.
      const side = Math.sign(dirL.x || 0.001) * (i < 2 ? 1 : -1);
      this.toe[i] = Math.max(-0.14, Math.min(0.14, this.toe[i] - side * h * 0.09));
      this.bend[i] = clamp01(this.bend[i] + h * 0.9);
      if (h > 0.12) ev.broken.push(`wheel${i}`);
    });
    // Landing on the chassis / rollover: suspension takes it; roof hits crack glass.
    if (dirL.y < -0.6) {
      for (let i = 0; i < 4; i++) {
        this.susp[i] = clamp01(this.susp[i] - a * 0.6);
        this.tires[i] = clamp01(this.tires[i] - a * 0.2);
      }
    }
    if (dirL.y > 0.6) {
      P.windshield = clamp01(P.windshield + a * 1.4);
      z.left = clamp01(z.left + a * 0.3);
      z.right = clamp01(z.right + a * 0.3);
    }

    // Parts
    const side = pL.x < 0 ? 'L' : 'R';
    const center = Math.abs(pL.x) < hx * 0.35;
    const breakPart = (name, add, breakAt = 1) => {
      const was = P[name];
      P[name] = clamp01(P[name] + add);
      if (was < breakAt && P[name] >= breakAt) ev.broken.push(name);
    };
    const af = a * w.front * horiz, ar = a * w.rear * horiz;
    if (af > 0) {
      breakPart('frontBumper', af * 1.8);
      breakPart('hood', af * 1.4);
      breakPart('windshield', af > 0.15 ? af * 0.9 : 0);
      for (const s of center ? ['L', 'R'] : [side]) if (af > 0.06) breakPart(`headlight${s}`, 1);
    }
    if (ar > 0) {
      breakPart('rearBumper', ar * 1.8);
      for (const s of center ? ['L', 'R'] : [side]) if (ar > 0.06) breakPart(`taillight${s}`, 1);
    }
    if (w.left * horiz > 0.3) {
      breakPart('doorL', a * w.left * 1.6);
      if (a * w.left > 0.05 && pL.z < 0.4) breakPart('mirrorL', 1);
    }
    if (w.right * horiz > 0.3) {
      breakPart('doorR', a * w.right * 1.6);
      if (a * w.right > 0.05 && pL.z < 0.4) breakPart('mirrorR', 1);
    }
    for (const [name, limit] of [['frontBumper', 0.85], ['rearBumper', 0.85], ['mirrorL', 1], ['mirrorR', 1]]) {
      if (!this.detached[name] && P[name] >= limit) {
        this.detached[name] = true;
        ev.detached.push(name);
      }
    }

    // Dent for the visuals (merged with a nearby one so damage accumulates in place).
    const depth = Math.min(0.32, a * 0.75 + 0.03);
    const near = this.dents.find((d) => Math.hypot(d.p[0] - pL.x, d.p[1] - pL.y, d.p[2] - pL.z) < 0.45);
    if (near) {
      near.depth = Math.min(0.42, near.depth + depth * 0.8);
    } else {
      this.dents.push({ p: [pL.x, pL.y, pL.z], d: [dirL.x, dirL.y, dirL.z], depth, seed: Math.random() });
      if (this.dents.length > 40) this.dents.shift();
    }

    this.checkFailure();
    this.revision++;
    this.applyToVehicle();
    ev.level = this.level;
    return ev;
  }

  checkFailure() {
    if (this.failed) return;
    if (this.engine <= 0.02) {
      this.failed = true;
      this.failReason = 'Engine failure';
    } else if (this.overall < 0.2) {
      this.failed = true;
      this.failReason = 'Vehicle wrecked';
    }
  }

  // ------------------------------------------------------------------ consequences
  /** Push damage into the wheel and drivetrain parameters the physics uses. */
  applyToVehicle() {
    const v = this.v, c = this.cfg;
    v.wheels.forEach((w, i) => {
      const t = this.tires[i], s = this.susp[i];
      const flat = t < 0.2;
      w.radius = c.wheelRadius * (flat ? 0.86 + 0.7 * t : 1);
      w.gripScale = w.baseGripScale * (flat ? 0.45 : 0.55 + 0.45 * t);
      w.rollMult = flat ? 5 : 1 + (1 - t) * 0.6;
      w.springRate = c.springRate[i] * (0.6 + 0.4 * s);
      w.damperBump = c.damperBump[i] * (0.35 + 0.65 * s);
      w.damperRebound = c.damperRebound[i] * (0.35 + 0.65 * s);
      w.restLength = c.suspensionRestLength - (1 - s) * 0.05;
      w.toe = this.toe[i];
      w.wobble = this.bend[i];
    });
    const front = (this.susp[0] + this.susp[1]) / 2;
    v.steerFactor = 0.45 + 0.55 * front; // rack speed and lock with bent steering
    v.dragFactor = 1 + (1 - this.bodyHealth) * 0.3;
    v.engineFactor = 0.3 + 0.7 * Math.pow(this.engine, 0.8);
    v.topSpeedFactor = 0.55 + 0.45 * this.engine;
    v.drivetrain.engineOn = !this.failed;
  }

  /** Per physics step: misfires from a damaged engine. Returns the torque scale. */
  engineTorqueScale(dt) {
    if (this.failed) return 0;
    if (this.misfireTime > 0) {
      this.misfireTime -= dt;
      return this.v.engineFactor * 0.15;
    }
    if (this.engine < 0.6 && Math.random() < (0.6 - this.engine) * 0.06) this.misfireTime = 0.05 + Math.random() * 0.12;
    return this.v.engineFactor;
  }

  // ------------------------------------------------------------------ persistence
  serialize() {
    return JSON.parse(JSON.stringify({
      engine: this.engine, tires: this.tires, susp: this.susp, toe: this.toe, bend: this.bend, zones: this.zones,
      parts: this.parts, detached: this.detached, dents: this.dents, failed: this.failed, failReason: this.failReason,
    }));
  }

  load(s) {
    if (!s) return;
    Object.assign(this, JSON.parse(JSON.stringify(s)));
    this.revision++;
    this.applyToVehicle();
  }
}


import * as THREE from 'three';
import { TireModel } from './TireModel.js';
import { Drivetrain } from './Drivetrain.js';
import { Nitro } from './Nitro.js';
import { VehicleDamage } from './Damage.js';
import { GROUP, groups } from '../physics/PhysicsWorld.js';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qSteer = new THREE.Quaternion();
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const DEFAULT_RAY_OFFSETS = [0, 0.6, -0.6];
// Suspension rays see the ground and other cars, never loose debris.
const RAY_GROUPS = groups(GROUP.VEHICLE, GROUP.STATIC | GROUP.VEHICLE);

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const moveToward = (x, target, maxDelta) =>
  x + clamp(target - x, -maxDelta, maxDelta);

/**
 * Physically simulated car built on a Rapier rigid body.
 *
 * Every fixed step, each of the four wheels:
 *  1. shape-casts a wheel-sized cylinder down its suspension axis,
 *  2. computes spring/damper/anti-roll force -> tire normal load,
 *  3. solves the wheel's spin with a semi-implicit integrator against
 *     drive/brake torque and the combined-slip tire force,
 *  4. applies suspension + tire forces as impulses at the contact patch.
 * Weight transfer, body roll/pitch, understeer/oversteer, wheelspin and
 * drifting all emerge from this; nothing is animated or faked.
 */
export class Vehicle {
  constructor(physics, cfg, position = new THREE.Vector3(), yaw = 0, { liteDamage = false } = {}) {
    this.physics = physics;
    this.cfg = cfg;
    const R = physics.RAPIER;
    this.R = R;

    // ---- Rigid body ----
    const rot = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, yaw);
    const bodyDesc = R.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w })
      .setCcdEnabled(true)
      .setLinearDamping(0.0)
      .setAngularDamping(0.05)
      .setCanSleep(false);
    this.body = physics.world.createRigidBody(bodyDesc);

    const [hx, hy, hz] = cfg.chassisHalfExtents;
    const [ox, oy, oz] = cfg.chassisOffset;
    const m = cfg.mass;
    const w = 2 * hx, h = 2 * hy, d = 2 * hz;
    const inertia = {
      x: (m / 12) * (h * h + d * d) * cfg.inertiaScale[0],
      y: (m / 12) * (w * w + d * d) * cfg.inertiaScale[1],
      z: (m / 12) * (w * w + h * h) * cfg.inertiaScale[2],
    };
    const com = cfg.centerOfMass;
    const colDesc = R.ColliderDesc.roundCuboid(hx - 0.08, hy - 0.08, hz - 0.08, 0.08)
      .setTranslation(ox, oy, oz)
      // Mass properties are given in the collider frame; shift the CoM back into body space.
      .setMassProperties(m, { x: com[0] - ox, y: com[1] - oy, z: com[2] - oz }, inertia, { x: 0, y: 0, z: 0, w: 1 })
      .setFriction(0.35)
      .setRestitution(0.1)
      .setCollisionGroups(groups(GROUP.VEHICLE, 0xffff))
      .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(8000);
    this.collider = physics.world.createCollider(colDesc, this.body);

    this.tire = new TireModel(cfg.tire);
    this.drivetrain = new Drivetrain(cfg);
    this.nitro = new Nitro(cfg.boost);

    // Static load per wheel for load sensitivity reference.
    const nominalLoad = (m * 9.81) / 4;
    this.wheels = cfg.wheelMounts.map((mount, i) => ({
      index: i,
      mount: new THREE.Vector3(...mount),
      isFront: i < 2,
      isLeft: i % 2 === 0,
      driven: cfg.drive === 'AWD' || (cfg.drive === 'RWD' ? i >= 2 : i < 2),
      springRate: cfg.springRate[i],
      damperBump: cfg.damperBump[i],
      damperRebound: cfg.damperRebound[i],
      gripScale: i < 2 ? cfg.frontGripScale : cfg.rearGripScale,
      baseGripScale: i < 2 ? cfg.frontGripScale : cfg.rearGripScale,
      // Damage-adjusted per-wheel values (see Damage.applyToVehicle).
      radius: cfg.wheelRadius,
      restLength: cfg.suspensionRestLength,
      rollMult: 1,
      toe: 0,
      wobble: 0,
      steer: 0,
      omega: 0,
      spin: 0, // visual rotation angle
      length: cfg.suspensionRestLength,
      compression: 0,
      prevCompression: 0,
      contact: false,
      contactPoint: new THREE.Vector3(),
      normal: new THREE.Vector3(0, 1, 0),
      groundCollider: null,
      surface: null,
      load: 0,
      nominalLoad,
      slipRatio: 0,
      slipAngle: 0,
      fx: 0,
      fy: 0,
      sliding: 0, // 0..1 how far past peak grip, for effects/audio
      driveTorque: 0,
      brakeTorque: 0,
      absFactor: 1,
      overCompression: 0,
    }));

    // ---- Controls (set by the game each frame) ----
    this.input = { throttle: 0, brake: 0, steer: 0, steerAngle: null, handbrake: 0, boost: false, shiftUp: false, shiftDown: false };
    // autoReverse: brake pedal selects reverse when stopped (player convenience; AI turns it off).
    this.assists = { abs: true, tcs: true, steering: true, autoGearbox: true, autoReverse: true };
    // Fewer suspension rays is cheaper (used for AI traffic).
    this.rayOffsets = cfg.rayOffsets || DEFAULT_RAY_OFFSETS;
    this.throttle = 0;
    this.brake = 0;
    this.handbrake = 0;
    this.steerInput = 0;
    this.steerAngle = 0;
    this.tcsFactor = 1;
    this.tcsActive = false;
    this.absActive = false;

    // ---- Derived state for HUD / camera / audio ----
    this.speed = 0;
    this.forwardSpeed = 0;
    this.lateralSpeed = 0;
    this.localAccel = new THREE.Vector3();
    this.prevVel = new THREE.Vector3();
    this.bodySlipAngle = 0;
    this.airborne = false;

    // ---- Interpolation ----
    this.prevPosition = new THREE.Vector3().copy(position);
    this.prevQuaternion = rot.clone();
    this.position = position.clone();
    this.quaternion = rot.clone();

    // Scratch
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._com = new THREE.Vector3();
    this._linvel = new THREE.Vector3();
    this._angvel = new THREE.Vector3();
    this._wheelFwd = new THREE.Vector3();
    this._wheelRight = new THREE.Vector3();
    this._force = new THREE.Vector3();
    this.rearSlipAngle = 0;

    // ---- Damage ----
    this.steerFactor = 1;
    this.dragFactor = 1;
    this.engineFactor = 1;
    this.topSpeedFactor = 1;
    this.damage = new VehicleDamage(this, { lite: liteDamage });
  }

  /** Teleport and zero all motion. */
  reset(position, yaw) {
    const q = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, yaw);
    this.body.setTranslation(position, true);
    this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const w of this.wheels) {
      w.omega = 0;
      w.compression = w.prevCompression = 0;
    }
    this.drivetrain.gear = this.drivetrain.targetGear = 1;
    this.drivetrain.shiftTimer = 0;
    this.drivetrain.boost = 0;
    this.nitro.level = 0;
    this.nitro.active = false;
    this.throttle = this.brake = 0;
    if (this.damage) {
      this.damage.episode = null;
      this.damage.hasPrediction = false;
      this.damage.ring.fill(0);
      this.damage.sum.set(0, 0, 0);
    }
    this.prevPosition.copy(position);
    this.position.copy(position);
    this.prevQuaternion.copy(q);
    this.quaternion.copy(q);
  }

  /** Puts the car back on its wheels where it stands (if stuck / flipped). */
  recover() {
    const t = this.body.translation();
    const fwd = this._fwd;
    const yaw = Math.atan2(-fwd.x, -fwd.z);
    this.reset(new THREE.Vector3(t.x, t.y + 1.2, t.z), yaw);
  }

  // ------------------------------------------------------------------
  //  Control processing
  // ------------------------------------------------------------------
  processControls(dt) {
    const inp = this.input;
    const dtr = this.drivetrain;
    dtr.automatic = this.assists.autoGearbox;
    const fs = this.forwardSpeed;

    let throttleIn = inp.throttle;
    let brakeIn = inp.brake;

    if (dtr.automatic && this.assists.autoReverse) {
      // GTA-style: brake pedal becomes reverse when stopped, and vice versa.
      const g = dtr.isShifting ? dtr.targetGear : dtr.gear;
      if (g >= 1) {
        if (fs < 0.6 && inp.brake > 0.1 && inp.throttle < 0.1) dtr.shiftTo(-1);
      } else if (g === -1) {
        if (fs > -0.6 && inp.throttle > 0.1 && inp.brake < 0.1) dtr.shiftTo(1);
        throttleIn = inp.brake;
        brakeIn = inp.throttle;
      }
    } else {
      if (inp.shiftUp) dtr.shiftUp();
      if (inp.shiftDown) dtr.shiftDown();
    }
    inp.shiftUp = inp.shiftDown = false;

    // Pedal response (keyboards are digital; real pedals are not instant).
    this.throttle = moveToward(this.throttle, throttleIn, dt * (throttleIn > this.throttle ? 5 : 9));
    this.brake = moveToward(this.brake, brakeIn, dt * (brakeIn > this.brake ? 7 : 10));
    this.handbrake = moveToward(this.handbrake, inp.handbrake, dt * 12);

    // ---- Steering ----
    const c = this.cfg;
    const speed = Math.abs(fs);
    const speedT = clamp(speed / 35, 0, 1);
    const target = clamp(inp.steer, -1, 1);
    const returning = Math.abs(target) < Math.abs(this.steerInput) || target * this.steerInput < 0;
    const rate = returning
      ? c.steerReturnSpeed
      : THREE.MathUtils.lerp(c.steerSpeed, c.steerSpeedHighSpeed, speedT) / c.maxSteerAngle;
    this.steerInput = moveToward(this.steerInput, target, rate * dt * this.steerFactor); // bent steering = slower response

    // Speed-sensitive lock: the angle that produces roughly the lateral
    // acceleration the tires can deliver, plus room for peak slip angle.
    const v2 = Math.max(speed * speed, 1e-3);
    const gripLimited = Math.atan((c.wheelBase * c.steerLatAccelTarget) / v2) + c.tire.peakSlipAngle * 0.55;
    const maxSteer = Math.min(c.maxSteerAngle, gripLimited) * (0.75 + 0.25 * this.steerFactor);
    let angle = -this.steerInput * maxSteer; // +input = right = negative yaw
    // Direct steering-angle command (AI drivers): goes through the same rack-speed
    // limit and Ackermann geometry, just bypasses the keyboard smoothing.
    const directSteer = typeof inp.steerAngle === 'number';
    if (directSteer) angle = inp.steerAngle;

    // Countersteer assist: point the front wheels along the rear axle's travel
    // when the car is sliding, like a driver's instinctive correction.
    if (this.assists.steering && fs > 3 && !directSteer) {
      const slip = this.rearSlipAngle;
      const assist = clamp(-slip * 0.85, -c.maxSteerAngle, c.maxSteerAngle);
      // Only blend in once the slide is meaningful, fade in smoothly.
      const k = clamp((Math.abs(slip) - 0.06) / 0.12, 0, 1);
      angle += assist * k;
    }
    angle = clamp(angle, -c.maxSteerAngle, c.maxSteerAngle);
    // Steering rack speed limit.
    this.steerAngle = moveToward(this.steerAngle, angle, dt * 7 * this.steerFactor);

    // Ackermann: inner wheel turns more.
    const a = this.steerAngle;
    if (Math.abs(a) > 1e-4) {
      const L = c.wheelBase, T = c.trackWidth;
      const radius = L / Math.tan(Math.abs(a));
      const inner = Math.atan(L / (radius - T / 2));
      const outer = Math.atan(L / (radius + T / 2));
      const inA = THREE.MathUtils.lerp(Math.abs(a), inner, c.ackermann) * Math.sign(a);
      const outA = THREE.MathUtils.lerp(Math.abs(a), outer, c.ackermann) * Math.sign(a);
      // Turning left (a>0): left wheel is inner.
      this.wheels[0].steer = a > 0 ? inA : outA;
      this.wheels[1].steer = a > 0 ? outA : inA;
    } else {
      this.wheels[0].steer = this.wheels[1].steer = 0;
    }
    this.wheels[2].steer = this.wheels[3].steer = 0;
    // Bent suspension/steering geometry: each wheel points slightly off.
    for (const w of this.wheels) w.steer += w.toe;
  }

  // ------------------------------------------------------------------
  //  Physics step (call before world.step())
  // ------------------------------------------------------------------
  step(dt) {
    const body = this.body;
    const c = this.cfg;
    const world = this.physics.world;

    this.prevPosition.copy(this.position);
    this.prevQuaternion.copy(this.quaternion);

    const t = body.translation();
    const r = body.rotation();
    const q = _q.set(r.x, r.y, r.z, r.w);
    const right = this._right.set(1, 0, 0).applyQuaternion(q);
    const up = this._up.set(0, 1, 0).applyQuaternion(q);
    const fwd = this._fwd.set(0, 0, -1).applyQuaternion(q);
    const wc = body.worldCom();
    const com = this._com.set(wc.x, wc.y, wc.z);
    const lv = body.linvel();
    const av = body.angvel();
    const linvel = this._linvel.set(lv.x, lv.y, lv.z);
    const angvel = this._angvel.set(av.x, av.y, av.z);

    this.forwardSpeed = linvel.dot(fwd);
    this.lateralSpeed = linvel.dot(right);
    this.speed = linvel.length();
    // Local acceleration (for camera / g-meter)
    _v.copy(linvel).sub(this.prevVel).divideScalar(dt);
    this.prevVel.copy(linvel);
    const invQ = _qSteer.copy(q).invert();
    this.localAccel.lerp(_v.applyQuaternion(invQ), 0.1);

    // Rear axle slip angle (positive = rear axle moving to the right of the nose).
    {
      const rearMid = _v.set(0, c.wheelMounts[2][1], c.wheelMounts[2][2]).applyQuaternion(q).add(_v2.set(t.x, t.y, t.z));
      const pv = this.pointVelocity(rearMid, com, linvel, angvel, _v2);
      const vf = pv.dot(fwd), vr = pv.dot(right);
      this.rearSlipAngle = Math.abs(vf) > 1 ? Math.atan2(vr, Math.abs(vf)) : 0;
      this.bodySlipAngle = this.speed > 1 ? Math.atan2(this.lateralSpeed, Math.abs(this.forwardSpeed)) : 0;
    }

    this.processControls(dt);

    // ---- 1. Suspension ray casts ----
    // Three rays per wheel sample the ground under the tire's lower arc
    // (center, ahead, behind). The highest required wheel position wins, so
    // the wheel rolls up curbs and steps smoothly instead of snapping.
    let groundedCount = 0;
    const R = this.R;
    const ray = this._ray || (this._ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }));
    ray.dir = { x: -up.x, y: -up.y, z: -up.z };
    for (const w of this.wheels) {
      const rad = w.radius;
      const rest = w.restLength;
      const minLen = rest - c.suspensionMaxCompression;
      const maxDist = rest + rad;
      const mountW = _v.copy(w.mount).applyQuaternion(q).add(_v2.set(t.x, t.y, t.z));
      _qSteer.setFromAxisAngle(AXIS_Y, w.steer);
      const wf = this._wf || (this._wf = new THREE.Vector3());
      wf.set(0, 0, -1).applyQuaternion(_qSteer).applyQuaternion(q);
      let bestLen = Infinity, bestHit = null, bestDx = 0;
      for (const k of this.rayOffsets) {
        const dx = k * rad;
        ray.origin = { x: mountW.x + wf.x * dx, y: mountW.y + wf.y * dx, z: mountW.z + wf.z * dx };
        const hit = world.castRayAndGetNormal(ray, maxDist, true, R.QueryFilterFlags.EXCLUDE_SENSORS, RAY_GROUPS, undefined, body);
        if (!hit) continue;
        if (hit.normal.x * up.x + hit.normal.y * up.y + hit.normal.z * up.z < 0.3) continue;
        const len = hit.timeOfImpact - Math.sqrt(rad * rad - dx * dx);
        if (len < bestLen) {
          bestLen = len;
          bestHit = hit;
          bestDx = dx;
        }
      }
      w.prevCompression = w.compression;
      if (bestHit && bestLen < rest) {
        w.contact = true;
        w.length = Math.max(minLen, bestLen);
        w.compression = rest - w.length;
        w.overCompression = Math.max(0, minLen - bestLen);
        const o = ray.origin;
        const toi = bestHit.timeOfImpact;
        w.contactPoint.set(o.x - up.x * toi, o.y - up.y * toi, o.z - up.z * toi);
        if (bestDx !== 0) w.contactPoint.addScaledVector(wf, -bestDx); // keep force line under the hub
        w.normal.set(bestHit.normal.x, bestHit.normal.y, bestHit.normal.z);
        w.groundCollider = bestHit.collider;
        w.surface = this.physics.surfaceOf(bestHit.collider);
        groundedCount++;
      } else {
        w.contact = false;
        // Droop the wheel smoothly to full extension.
        w.length = moveToward(w.length, rest, dt * 3);
        w.compression = 0;
        w.overCompression = 0;
        w.groundCollider = null;
        w.surface = null;
        w.load = 0;
      }
    }
    this.airborne = groundedCount === 0;

    // ---- 2. Suspension forces (spring + damper + anti-roll) ----
    const arF = (this.wheels[0].compression - this.wheels[1].compression) * c.antiRollFront;
    const arR = (this.wheels[2].compression - this.wheels[3].compression) * c.antiRollRear;
    for (const w of this.wheels) {
      if (!w.contact) continue;
      const spring = w.compression * w.springRate;
      let compVel = (w.compression - w.prevCompression) / dt;
      const damping = compVel > 0 ? w.damperBump : w.damperRebound;
      const damper = clamp(compVel * damping, -c.maxDamperForce, c.maxDamperForce);
      const ar = (w.isFront ? arF : arR) * (w.isLeft ? 1 : -1);
      let bump = 0;
      if (w.overCompression > 0) bump = w.overCompression * c.bumpStopRate + Math.max(0, compVel) * 3000;
      const wobble = w.wobble > 0 ? w.wobble * w.nominalLoad * 0.35 * Math.sin(w.spin) * Math.min(1, Math.abs(w.omega) / 8) : 0;
      w.load = Math.max(0, spring + damper + ar + bump + wobble);
      // Suspension force pushes along the contact normal at the contact patch.
      this.applyImpulse(_v2.copy(w.normal).multiplyScalar(w.load * dt), w.contactPoint);
    }

    // ---- 3. Drivetrain ----
    const driven = this.wheels.filter((w) => w.driven);
    let avgOmega = 0, maxSlip = 0;
    for (const w of driven) {
      avgOmega += w.omega;
      maxSlip = Math.max(maxSlip, w.slipRatio);
    }
    avgOmega /= driven.length;

    // Traction control: cut throttle when driven wheels spin up.
    let thr = this.throttle;
    if (this.assists.tcs && Math.abs(this.forwardSpeed) < 70) {
      const limit = c.tire.peakSlipRatio * 1.6;
      if (maxSlip > limit && thr > 0.05) this.tcsFactor = Math.max(0.15, this.tcsFactor - dt * 6);
      else this.tcsFactor = Math.min(1, this.tcsFactor + dt * 2.5);
      thr *= this.tcsFactor;
      this.tcsActive = this.tcsFactor < 0.95;
    } else {
      this.tcsFactor = 1;
      this.tcsActive = false;
    }

    // ---- Nitrous: only injects while the engine is pulling forward in gear ----
    const dtr = this.drivetrain;
    const wantBoost = !!this.input.boost && this.throttle > 0.3 && dtr.gear > 0 && this.handbrake < 0.3;
    const boostLevel = this.nitro.update(dt, wantBoost);
    dtr.boost = boostLevel * (this.nitro.cfg.torque - 1);
    dtr.torqueScale = this.damage.engineTorqueScale(dt);

    // Electronic speed limiter (each car's top speed). Nitro lifts it a little.
    if (c.topSpeedKmh) {
      const limit = (c.topSpeedKmh * this.topSpeedFactor * (1 + boostLevel * this.nitro.cfg.topSpeedBonus)) / 3.6;
      thr *= clamp((limit + 0.3 - this.forwardSpeed) / 1.0, 0, 1);
    }

    const clutchOverride = this.handbrake > 0.3 ? 0 : 1;
    const axleTorque = this.drivetrain.update(dt, thr, avgOmega, this.forwardSpeed, clutchOverride, maxSlip, this.brake > 0.1);
    const coupledInertia = this.drivetrain.coupledInertia / driven.length;
    for (const w of driven) w.driveTorque = axleTorque / driven.length;
    // Limited slip differential: transfer torque from faster to slower wheel.
    for (let i = 0; i + 1 < driven.length; i += 2) {
      const a = driven[i], b = driven[i + 1];
      const lsd = clamp((a.omega - b.omega) * c.lsdLockTorque, -2000, 2000);
      a.driveTorque -= lsd;
      b.driveTorque += lsd;
    }

    // ---- 4. Tires ----
    this.absActive = false;
    const cfgT = c.tire;
    const tanPeakAngle = Math.tan(cfgT.peakSlipAngle);
    const SUB = 3;
    const h = dt / SUB;
    for (const w of this.wheels) {
      const rad = w.radius;
      const inertia = c.wheelInertia + (w.driven ? coupledInertia : 0);
      // Brake torque
      let brakeT = this.brake * (w.isFront ? c.brakeTorqueFront : c.brakeTorqueRear);
      if (!w.isFront) brakeT += this.handbrake * c.handbrakeTorque;
      w.brakeTorque = brakeT;

      if (!w.contact || w.load <= 0) {
        // Free-spinning wheel in the air.
        let wt = w.driven ? w.driveTorque : 0;
        w.omega += (wt / inertia) * dt;
        const bd = (brakeT / inertia) * dt;
        w.omega = Math.abs(w.omega) <= bd ? 0 : w.omega - Math.sign(w.omega) * bd;
        w.omega *= 0.998;
        w.spin += w.omega * dt;
        w.fx = w.fy = 0;
        w.sliding = 0;
        continue;
      }

      // Contact frame on the ground plane.
      const n = w.normal;
      _qSteer.setFromAxisAngle(AXIS_Y, w.steer);
      const wheelFwd = this._wheelFwd.set(0, 0, -1).applyQuaternion(_qSteer).applyQuaternion(q);
      wheelFwd.addScaledVector(n, -wheelFwd.dot(n)).normalize();
      const wheelRight = this._wheelRight.crossVectors(wheelFwd, n).normalize();

      const pv = this.pointVelocity(w.contactPoint, com, linvel, angvel, _v2);
      // Moving ground (e.g. traffic car roof): use relative velocity.
      const gb = w.groundCollider.parent();
      if (gb && gb.isDynamic()) {
        const gv = gb.velocityAtPoint(w.contactPoint);
        pv.x -= gv.x; pv.y -= gv.y; pv.z -= gv.z;
      }
      const vLong = pv.dot(wheelFwd);
      const vLat = pv.dot(wheelRight);
      const vRef = Math.max(Math.abs(vLong), cfgT.lowSpeedRef);

      const surf = w.surface;
      // Tire compound vs. surface (e.g. all-terrain tires bite better on grass and dirt).
      const surfGrip = surf.grip * (cfgT.surfaceGrip?.[surf.name] ?? 1);
      const muLat = this.tire.frictionCoefficient(w.load, w.nominalLoad, surfGrip) * w.gripScale;
      const muLong = muLat * cfgT.muLongScale;
      const fzLat = muLat * w.load;
      const fzLong = muLong * w.load;
      const sy = vLat / vRef / tanPeakAngle;
  
      // ABS: per-wheel pressure modulation that holds slip near the peak.
      if (this.assists.abs && brakeT > 0 && this.handbrake < 0.1 && Math.abs(vLong) > 1.0) {
        const curSlip = ((w.omega * rad - vLong) / vRef) * Math.sign(vLong);
        if (curSlip < -cfgT.peakSlipRatio * 1.05) w.absFactor = Math.max(0.2, w.absFactor - dt * 14);
        else w.absFactor = Math.min(1, w.absFactor + dt * 5);
        if (w.absFactor < 0.98) this.absActive = true;
        brakeT *= w.absFactor;
      } else {
        w.absFactor = 1;
      }

      let fxSum = 0, fySum = 0;
      for (let s = 0; s < SUB; s++) {
        // Linearize the tire force around the current slip using the secant
        // slope, then integrate wheel spin implicitly (stable at any speed).
        let sx = (w.omega * rad - vLong) / vRef / cfgT.peakSlipRatio;
        let rho = Math.hypot(sx, sy);
        const K = (fzLong * this.tire.secant(rho)) / (vRef * cfgT.peakSlipRatio);
        const drive = w.driven ? w.driveTorque : 0;
        const denom = inertia + h * K * rad * rad;
        const base = inertia * w.omega + h * K * vLong * rad;
        let omegaNew = (base + h * drive) / denom;
        if (brakeT > 0) {
          const dir = Math.sign(omegaNew) || Math.sign(vLong) || 1;
          const braked = (base + h * (drive - brakeT * dir)) / denom;
          omegaNew = Math.sign(braked) !== dir && dir !== 0 ? 0 : braked;
        }
        w.omega = omegaNew;

        sx = (w.omega * rad - vLong) / vRef / cfgT.peakSlipRatio;
        rho = Math.hypot(sx, sy);
        const f = this.tire.secant(rho);
        fxSum += fzLong * f * sx;
        fySum += -fzLat * f * sy;
      }
      let fx = fxSum / SUB;
      let fy = fySum / SUB;

      // Rolling resistance.
      fx -= cfgT.rollingResistance * surf.rolling * (cfgT.surfaceRolling?.[surf.name] ?? 1) * w.rollMult * w.load * clamp(vLong / 0.2, -1, 1);

      w.fx = fx;
      w.fy = fy;
      w.slipRatio = (w.omega * rad - vLong) / vRef;
      w.slipAngle = Math.atan2(vLat, Math.abs(vLong));
      const sxN = w.slipRatio / cfgT.peakSlipRatio;
      w.sliding = clamp(Math.hypot(sxN, sy) - 1, 0, 3);
      w.spin += w.omega * dt;

      // Apply tire force at the contact patch, lifted slightly toward the CoM.
      const applyPt = _v.copy(w.contactPoint);
      const lift = ((com.x - applyPt.x) * up.x + (com.y - applyPt.y) * up.y + (com.z - applyPt.z) * up.z) * c.tireForceLift;
      applyPt.addScaledVector(up, lift);
      const F = this._force.set(0, 0, 0).addScaledVector(wheelFwd, fx).addScaledVector(wheelRight, fy);
      this.applyImpulse(F.multiplyScalar(dt), applyPt);
      // Newton's third law on dynamic ground.
      if (gb && gb.isDynamic()) {
        gb.applyImpulseAtPoint({ x: -F.x, y: -F.y, z: -F.z }, w.contactPoint, true);
      }
    }

    // ---- 5. Aerodynamics ----
    const v2 = this.speed * this.speed;
    if (this.speed > 0.1) {
      const drag = _v.copy(linvel).multiplyScalar(-c.dragCoefficient * this.dragFactor * this.speed * dt);
      body.applyImpulse(drag, true);
      const down = _v.copy(up).multiplyScalar(-c.downforceCoefficient * v2 * dt);
      body.applyImpulse(down, true);
    }
    // Velocity the body would have after the step if nothing else touched it.
    this.damage.predict(dt);
  }

  /** Called after world.step() to capture the new transform. */
  postStep() {
    const t = this.body.translation();
    const r = this.body.rotation();
    this.position.set(t.x, t.y, t.z);
    this.quaternion.set(r.x, r.y, r.z, r.w);
    this.damage.detect(this.physics.dt);
  }

  pointVelocity(p, com, linvel, angvel, out) {
    // v + w x (p - com)
    const rx = p.x - com.x, ry = p.y - com.y, rz = p.z - com.z;
    out.set(
      linvel.x + angvel.y * rz - angvel.z * ry,
      linvel.y + angvel.z * rx - angvel.x * rz,
      linvel.z + angvel.x * ry - angvel.y * rx,
    );
    return out;
  }

  applyImpulse(imp, point) {
    this.body.applyImpulseAtPoint({ x: imp.x, y: imp.y, z: imp.z }, { x: point.x, y: point.y, z: point.z }, true);
  }

  // ---- Convenience getters for HUD / audio ----
  get rpm() {
    return this.drivetrain.rpm;
  }
  get gearLabel() {
    const d = this.drivetrain;
    const g = d.gear;
    if (g === -1) return 'R';
    if (g === 0) return 'N';
    return String(g);
  }
  get kmh() {
    return Math.abs(this.forwardSpeed) * 3.6;
  }
}

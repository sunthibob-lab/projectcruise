import * as THREE from 'three';
import { laneCoord, LANE_OFFSETS } from './Route.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();

import { PERSONALITIES } from './TrafficTypes.js';

// Intelligent Driver Model base parameters (scaled per vehicle type and driver personality).
const IDM_A = 2.0; // max acceleration m/s^2
const IDM_B = 2.6; // comfortable braking m/s^2
const IDM_T = 1.3; // time headway s
const IDM_S0 = 2.5; // jam distance m
const CORRIDOR = 2.1; // half width of the lane corridor checked for obstacles
const LOOK = 55; // obstacle look-ahead distance

/**
 * AI driver for one traffic car. It only produces pedal and steering-angle
 * commands; the car itself is the full physics vehicle.
 */
export class TrafficDriver {
  constructor(vehicle, route, opts = {}) {
    this.vehicle = vehicle;
    this.route = route;
    this.idx = 0;
    this.s = 0;
    this.lateralError = 0;
    this.halfLength = vehicle.cfg.chassisHalfExtents[2];
    this.halfWidth = vehicle.cfg.chassisHalfExtents[0];
    this.rearAxleZ = vehicle.cfg.wheelMounts[2][2];
    this.wheelBase = vehicle.cfg.wheelBase;
    this.cruise = route.cruise;
    // Personality and vehicle type decide how this driver follows, accelerates and brakes.
    this.persona = PERSONALITIES[opts.persona || 'normal'];
    const P = this.persona;
    this.A = IDM_A * (opts.accel ?? 1) * P.accel;
    this.B = IDM_B * (opts.brake ?? 1) * P.brake;
    this.T = IDM_T * P.headway / 1.3;
    this.S0 = P.gap;
    this.fullAccel = opts.fullAccel ?? 3.3; // measured full-throttle acceleration of the vehicle
    this.maxSteer = Math.min(0.78, vehicle.cfg.maxSteerAngle * 0.97);
    this.patience = (opts.patience ?? 1) * P.patience;
    this.signal = null; // 'left' | 'right' | null (turn signal)
    this.hazard = false;
    this.shock = 0; // seconds of shaken braking after being hit
    this.hardBrake = 0; // set when the car brakes hard for the player (consumed for honking)
    this.threat = null;
    this.lite = false;
    this.liteSpeed = 0;
    this.liteBrake = false;
    this.leftWait = 0;
    this.leftYieldNow = false;
    this.litePos = new THREE.Vector3();
    this.liteFwd = new THREE.Vector3(0, 0, -1);
    this.liteOff = new THREE.Vector3(); // decaying offset from the route centre line
    this.liteYawOff = 0;
    this.liteY = 0;
    this.clearedStops = new Set();
    this.busState = { id: 0, t: 0 }; // dwell timer while stopped at a bus stop
    this.busEvent = null; // { type: 'arrive' | 'depart', stop } for the traffic manager
    this.dwelling = false;
    this.pursuit = false; // police chasing the player
    this.replanTimer = 0;
    this.yellowDecision = new Map();
    this.stuckTime = 0;
    this.offRouteTime = 0;
    this.flippedTime = 0;
    this.state = 'drive';
    this.leaderGap = Infinity;
    this.waitingFor = null;
    this.redRuns = 0;
    this.leader = null;
    this.blockedTime = 0;
    this.passing = null; // agent we are pulling around
    this.passingTime = 0;
  }

  /**
   * Switch to / from pursuit driving: faster, harder braking and acceleration, tighter following,
   * junctions chosen towards the target (a { x, z } object that is updated by the caller), and red
   * lights treated as give-way when the cross traffic is clear.
   */
  setPursuit(on, target = null, topSpeed = 30) {
    if (on === this.pursuit) return;
    const old = this.route.cruise;
    this.pursuit = on;
    this.replanTimer = 0;
    if (on) {
      this.base = { A: this.A, B: this.B, T: this.T, S0: this.S0, cruise: this.cruise };
      this.A *= 1.35; this.B *= 1.2; this.T *= 0.75; this.S0 = 2.0;
      this.cruise = this.route.cruise = Math.max(old, topSpeed);
      this.route.target = target;
    } else if (this.base) {
      Object.assign(this, { A: this.base.A, B: this.base.B, T: this.base.T, S0: this.base.S0 });
      this.cruise = this.route.cruise = this.base.cruise;
      this.route.target = null;
    }
    // Already planned points keep their old speed limit: lift / lower them to the new cruise speed.
    for (const p of this.route.pts) if (p.v >= Math.min(old, this.cruise) - 0.01 && p.v <= Math.max(old, this.cruise) + 0.01) p.v = this.cruise;
  }

  /** Catch-up: pursuers far behind the player drive faster (arcade rubber band). */
  setChaseSpeed(v) {
    if (!this.pursuit) return;
    for (const p of this.route.pts) if (p.v >= this.cruise - 0.01) p.v = v;
    this.cruise = this.route.cruise = v;
  }

  /** Project a point onto the route near the current index. Returns { s, i, dist, lateral }. */
  project(x, z) {
    const pts = this.route.pts;
    let best = null;
    const i0 = Math.max(0, this.idx - 1);
    const i1 = Math.min(pts.length - 2, this.idx + 10);
    for (let i = i0; i <= i1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      const len2 = dx * dx + dz * dz || 1e-6;
      const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / len2, 0, 1);
      const px = a.x + dx * t, pz = a.z + dz * t;
      const d = Math.hypot(x - px, z - pz);
      if (!best || d < best.dist) {
        // lateral sign: positive when the point is to the right of the path
        const cross = (dx * (z - a.z) - dz * (x - a.x)) / Math.sqrt(len2);
        best = { s: a.s + (b.s - a.s) * t, i, dist: d, lateral: -cross };
      }
    }
    return best;
  }

  pointAt(s) {
    const pts = this.route.pts;
    for (let i = Math.max(0, this.idx - 1); i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (b.s >= s) {
        const t = clamp((s - a.s) / (b.s - a.s || 1), 0, 1);
        return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
      }
    }
    const l = pts[pts.length - 1];
    return { x: l.x, z: l.z };
  }

  /**
   * @param ctx { agents: [{ vehicle, halfLength }], signals, dt }
   */
  update(dt, ctx) {
    const v = this.vehicle;
    const lite = this.lite;
    const pos = lite ? this.litePos : v.position;
    if (lite) {
      // Simplified mode (far from the player): no physics body, the car just follows its route.
      _fwd.set(this.liteFwd.x, 0, this.liteFwd.z);
      _right.set(-this.liteFwd.z, 0, this.liteFwd.x);
    } else {
      _q.copy(v.quaternion);
      _fwd.set(0, 0, -1).applyQuaternion(_q);
      _right.set(1, 0, 0).applyQuaternion(_q);
    }
    const fwd = _fwd, right = _right;
    const speed = lite ? this.liteSpeed : Math.max(0, v.forwardSpeed);

    // ---- Where are we on the route? ----
    if (lite) {
      const pts = this.route.pts;
      while (this.idx < pts.length - 2 && pts[this.idx + 1].s <= this.s) this.idx++;
      this.lateralError = 0;
    } else {
      const proj = this.project(pos.x, pos.z);
      this.idx = proj.i;
      this.s = proj.s;
      this.lateralError = proj.dist;
    }
    const removed = this.route.trim(this.s, this.idx);
    this.idx -= removed;
    this.route.ensure(this.s + 120);
    if (this.pursuit) {
      this.replanTimer -= dt;
      if (this.replanTimer <= 0 && this.route.replan(this.s)) this.replanTimer = 2.5;
      else if (this.replanTimer <= 0) this.replanTimer = 0.5;
    }
    const laneChangeWait = this.checkLaneChanges(ctx);

    // ---- Steering: pure pursuit from the rear axle ----
    if (!lite) {
      const rx = pos.x + fwd.x * -this.rearAxleZ, rz = pos.z + fwd.z * -this.rearAxleZ;
      const ld = clamp(4 + speed * 0.55, 5, 16);
      const tgt = this.pointAt(this.s + ld - this.rearAxleZ * 0.5);
      const dx = tgt.x - rx, dz = tgt.z - rz;
      const fwdComp = dx * fwd.x + dz * fwd.z;
      const leftComp = -(dx * right.x + dz * right.z);
      const alpha = Math.atan2(leftComp, fwdComp);
      const dist = Math.hypot(dx, dz) || 1;
      v.input.steerAngle = clamp(Math.atan((2 * this.wheelBase * Math.sin(alpha)) / dist), -this.maxSteer, this.maxSteer);
    }

    // ---- Speed planning: curvature / per-point speed limits ----
    const pts = this.route.pts;
    // A damaged car limps along; the worse the damage, the slower.
    const dmg = v.damage;
    const hurt = dmg ? Math.max(0, 1 - dmg.overall * 1.15) : 0;
    let vDesired = this.cruise * (1 - hurt * 0.7);
    const B = this.B;
    for (let j = this.idx + 1; j < pts.length; j++) {
      const d = pts[j].s - this.s;
      if (d > 70) break;
      const vj = Math.sqrt(pts[j].v * pts[j].v + 2 * B * Math.max(0, d - 3));
      if (vj < vDesired) vDesired = vj;
    }

    // Chasing a player who has stopped: roll up beside them and halt (that is how they get busted).
    this.arrest = false;
    if (this.pursuit && ctx.player) {
      const pl = ctx.player.vehicle;
      if (pl.speed < 3.5) {
        const pdx = pl.position.x - pos.x, pdz = pl.position.z - pos.z, pd = Math.hypot(pdx, pdz);
        if (pd < 50) {
          vDesired = Math.min(vDesired, Math.max(1.5, (pd - 6) * 0.45));
          if (pd < 8.5 && this.leaderGap > pd) this.arrest = true;
        }
      }
    }

    // Pulling around a blockage: crawl until we are clear of it sideways.
    if (this.passing) {
      const op = this.passing.vehicle.position;
      const ddx = op.x - pos.x, ddz = op.z - pos.z;
      const lon = ddx * fwd.x + ddz * fwd.z;
      const lat = Math.abs(ddx * right.x + ddz * right.z);
      if (lon < -(this.halfLength * 2 + 2) || lat > 3.4 || this.passingTime > 25) this.passing = null;
      else vDesired = Math.min(vDesired, lat > 2.4 ? 5 : 2.2);
      this.passingTime += dt;
    }

    // ---- Leader: nearest obstacle inside the route corridor ahead ----
    let gap = Infinity, vLead = 0;
    this.leader = null;
    this.waitingFor = null;
    for (const ag of ctx.agents) {
      if (ag.vehicle === v) continue;
      const op = ag.vehicle.position;
      const ddx = op.x - pos.x, ddz = op.z - pos.z;
      if (ddx * ddx + ddz * ddz > LOOK * LOOK) continue;
      if (ddx * fwd.x + ddz * fwd.z < -2) continue; // behind us
      let hit = this.corridorHit(op.x, op.z, ag.halfWidth ?? 0.9);
      if (!hit && ag.isPed) {
        // Backstop for turning cars: whoever is right in front of the nose (along the real heading) counts.
        const fd = ddx * fwd.x + ddz * fwd.z - this.halfLength;
        const lat = Math.abs(ddx * right.x + ddz * right.z);
        if (fd > -0.3 && fd < 5 + speed * 1.4 && lat < this.halfWidth + 1.1) hit = { s: this.s + fd + this.halfLength, tx: fwd.x, tz: fwd.z };
      }
      if (!hit) continue;
      const g = hit.s - this.s - this.halfLength - ag.halfLength;
      if (hit.s - this.s < 1.0) continue;
      if (g < gap) {
        gap = g;
        const ov = ag.vel || ag.vehicle.body.linvel();
        vLead = Math.max(0, ov.x * hit.tx + ov.z * hit.tz);
        this.waitingFor = ag.isPlayer ? 'player' : ag.isPed ? 'ped' : 'car';
        this.leader = ag;
      }
    }
    this.leaderGap = gap;
    this.leftYieldNow = false;

    // ---- Stop lines (signals, yields, don't block the box) ----
    const front = this.s + this.halfLength;
    for (let j = this.idx; j < pts.length; j++) {
      const p = pts[j];
      if (p.s - this.s > 90) break;
      if (!p.stop || this.clearedStops.has(p.stop.id)) continue;
      const dStop = p.s - front;
      if (dStop < -0.5) {
        this.clearedStops.add(p.stop.id);
        if (p.stop.type === 'signal' && ctx.signals.signal(p.stop.axis) === 'red' && !this.yellowDecision.has(p.stop.id)) this.redRuns++;
        continue;
      }
      if (p.stop.type === 'bus') {
        const bsx = this.busState;
        if (bsx.id !== p.stop.id && dStop < 3.8 && speed < 0.4) {
          this.busState = { id: p.stop.id, t: p.stop.dwell / this.persona.patience * (0.9 + 0.2 * (this.patience % 1)) };
          this.busEvent = { type: 'arrive', stop: p.stop };
        }
        if (this.busState.id === p.stop.id) {
          this.busState.t -= dt;
          if (this.busState.t <= 0) {
            this.clearedStops.add(p.stop.id);
            this.busState = { id: 0, t: 0 };
            this.busEvent = { type: 'depart', stop: p.stop };
            continue;
          }
        }
      }
      const must = this.mustStop(p.stop, dStop, speed, gap, ctx);
      if (must) {
        const g = Math.max(0.05, dStop + 0.5);
        if (g < gap) {
          gap = g;
          vLead = 0;
          this.waitingFor = p.stop.type;
        }
      }
      break; // only the next stop line matters
    }

    this.leftWait = this.leftYieldNow ? this.leftWait + dt : 0;
    if (laneChangeWait !== null) {
      const g = Math.max(0.05, laneChangeWait - this.s - this.halfLength + 2);
      if (g < gap) {
        gap = g;
        vLead = 0;
        this.waitingFor = 'merge';
      }
    }

    // ---- IDM longitudinal control ----
    const v0 = Math.max(0.5, vDesired);
    const A = this.A;
    let acc = A * (1 - Math.pow(speed / v0, 4));
    if (gap < Infinity) {
      const dv = speed - vLead;
      // Keep extra room behind the player (unpredictable, and leaves space to pull around them).
      const s0 = this.waitingFor === 'player' ? (this.pursuit ? 4 : 5) : this.waitingFor === 'ped' ? 4.5 : this.S0;
      const sStar = s0 + Math.max(0, speed * this.T + (speed * dv) / (2 * Math.sqrt(A * B)));
      acc -= A * Math.pow(sStar / Math.max(gap, 0.1), 2);
    }
    // Collision course with the player (cut-in, wrong lane, running a light): brake hard.
    this.threat = this.playerThreat(ctx, speed);
    if (this.threat) acc = Math.min(acc, -this.threat.decel);
    acc = clamp(acc, -9, A);
    if (acc < -4.5 && (this.waitingFor === 'player' || this.threat)) this.hardBrake = 1;

    const holding = (speed < 0.4 && acc < 0.6) || (this.arrest && speed < 2.5);

    // Pass a stationary obstacle (parked player, wreck) via the adjacent lane.
    const lead = this.leader;
    const leadStuck = lead && (lead.isPlayer || (lead.driver && lead.driver.stuckTime > 8 && !['signal', 'yield', 'car', 'merge'].includes(lead.driver.waitingFor)));
    if (speed < 0.5 && (this.waitingFor === 'player' || this.waitingFor === 'car') && leadStuck && lead.vehicle.speed < 0.3) {
      this.blockedTime += dt;
      if (this.blockedTime > 6 * this.patience && this.adjacentLaneClear(ctx) && this.route.overtake(this.s)) {
        this.blockedTime = 0;
        this.passing = lead;
        this.passingTime = 0;
      }
    } else {
      this.blockedTime = 0;
    }
    if (holding) {
      v.input.throttle = 0;
      v.input.brake = 0.35;
    } else if (acc >= -0.25) {
      v.input.throttle = clamp(acc / (this.fullAccel * 0.73) + 0.12, 0, 1);
      v.input.brake = 0;
    } else {
      v.input.throttle = 0;
      v.input.brake = clamp(-acc / 9, 0, 1);
    }
    v.input.handbrake = 0;

    // Just hit something: stop and look around before driving on.
    if (this.shock > 0) {
      this.shock -= dt;
      v.input.throttle = 0;
      v.input.brake = Math.max(v.input.brake, 0.7);
    }
    // Wrecked: no drive, hazards on.
    const disabled = !!dmg?.failed;
    if (disabled) {
      v.input.throttle = 0;
      v.input.brake = 0;
    }
    this.dwelling = this.busState.id !== 0;
    this.hazard = disabled || this.dwelling || (this.shock > 0 && speed < 2) || (hurt > 0.45 && speed < 3);
    this.signal = this.currentSignal();

    // ---- Health checks used by the traffic manager to recycle cars ----
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(_q);
    this.flippedTime = up.y < 0.5 ? this.flippedTime + dt : 0;
    this.offRouteTime = this.lateralError > 5 ? this.offRouteTime + dt : 0;
    const waitingLegit = this.waitingFor === 'signal' || this.waitingFor === 'yield' || this.waitingFor === 'car' || this.waitingFor === 'ped' || this.waitingFor === 'bus';
    this.stuckTime = speed < 0.3 && !(waitingLegit && this.waitingFor !== 'car') ? this.stuckTime + dt : 0;
    if (speed >= 0.3) this.stuckTime = 0;

    if (lite) this.advanceLite(dt, acc, holding);
  }

  /** Integrate the simplified motion of a far-away car along its route. */
  advanceLite(dt, acc, holding) {
    const v = this.vehicle;
    let sp = this.liteSpeed;
    sp = holding ? 0 : Math.max(0, sp + clamp(acc, -9, this.A) * dt);
    this.liteSpeed = sp;
    this.liteBrake = holding || acc < -0.25;
    this.s += sp * dt;
    const p = this.pointAt(this.s), q = this.pointAt(this.s + 1.5);
    const k = Math.exp(-dt / 1.2);
    this.liteOff.multiplyScalar(k);
    this.liteYawOff *= k;
    const dx = q.x - p.x, dz = q.z - p.z;
    if (dx * dx + dz * dz > 1e-8) {
      const yaw = Math.atan2(dx, dz) + this.liteYawOff;
      this.liteFwd.set(Math.sin(yaw), 0, Math.cos(yaw));
    }
    this.litePos.set(p.x + this.liteOff.x, this.liteY || v.position.y, p.z + this.liteOff.z);
    // Wheels keep turning so the car doesn't look frozen if it is seen from afar.
    for (const w of v.wheels) w.spin += (sp / v.cfg.wheelRadius) * dt;
  }

  /** Turn signal for the current route position (from planned turns and lane changes). */
  currentSignal() {
    const zones = this.route.signalZones;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (this.s >= z.from && this.s <= z.to) return z.side;
    }
    return null;
  }

  /**
   * Is the player on a collision course with us within the next ~2.5 s? Returns the
   * deceleration needed, or null. Cars brake for cut-ins and red-light runners.
   */
  playerThreat(ctx, speed) {
    const pa = ctx.player;
    if (!pa || speed < 1.5 || this.lite) return null;
    const v = this.vehicle, pos = v.position, pp = pa.vehicle.position;
    const dx = pp.x - pos.x, dz = pp.z - pos.z;
    if (dx * dx + dz * dz > 38 * 38) return null;
    const pv = pa.vehicle.body.linvel(), cv = v.body.linvel();
    const rvx = pv.x - cv.x, rvz = pv.z - cv.z;
    const rs2 = rvx * rvx + rvz * rvz;
    if (rs2 < 6) return null;
    const t = -(dx * rvx + dz * rvz) / rs2; // time of closest approach
    if (t < 0.15 || t > 2.6) return null;
    const miss = Math.hypot(dx + rvx * t, dz + rvz * t);
    if (miss > 3.0) return null;
    _q.copy(v.quaternion);
    const f = _fwd.set(0, 0, -1).applyQuaternion(_q);
    if (dx * f.x + dz * f.z < -2.5) return null; // it is behind us
    return { t, decel: clamp((speed / Math.max(t, 0.45)) * 0.75, 3.5, 8.5) };
  }

  /** Is the junction free of moving cross traffic (used by chasing police to run a red)? */
  crossClear(stop, ctx) {
    const c = stop.center;
    if (!c) return false;
    for (const ag of ctx.agents) {
      if (ag.vehicle === this.vehicle) continue;
      const p = ag.vehicle.position;
      if (Math.hypot(p.x - c.x, p.z - c.z) > 30) continue;
      if (ag.isPed) { if (Math.hypot(p.x - c.x, p.z - c.z) < 12) return false; continue; }
      const ov = ag.vel || ag.vehicle.body.linvel();
      if (Math.hypot(ov.x, ov.z) > 2.5 || Math.hypot(p.x - c.x, p.z - c.z) < 9) return false;
    }
    return true;
  }

  /** Is oncoming traffic too close for us to turn left across it? */
  leftConflict(stop, ctx) {
    const { axis, cr, dir, ck } = stop.left;
    const mid = (laneCoord(axis, cr, -dir, 0) + laneCoord(axis, cr, -dir, 1)) / 2;
    const window = this.leftWait > 10 ? 3.0 : 5.0 * (this.persona === PERSONALITIES.aggressive ? 0.7 : 1);
    for (const ag of ctx.agents) {
      if (ag.vehicle === this.vehicle || ag.isPed) continue;
      const p = ag.vehicle.position;
      const cross = axis === 'z' ? p.x : p.z;
      if (Math.abs(cross - mid) > 5.2) continue;
      const along = axis === 'z' ? p.z : p.x;
      const dist = (ck - along) * -dir; // distance an oncoming car still has to the centre
      if (dist < -7 || dist > 50) continue;
      const ov = ag.vel || ag.vehicle.body.linvel();
      const sp = Math.hypot(ov.x, ov.z);
      if (sp < 0.8) continue; // waiting at its own stop line
      if (dist < 12 || dist / sp < window) return true;
    }
    return false;
  }

  /**
   * Commit or cancel upcoming lane changes depending on traffic in the target
   * lane. Mandatory ones (needed for a forced turn) wait instead of cancelling.
   * Returns the route s at which to wait, or null.
   */
  checkLaneChanges(ctx) {
    for (const lc of this.route.laneChanges) {
      if (lc.decided) continue;
      const ahead = lc.startS - this.s;
      if (ahead > 22) break;
      if (ahead < 2) {
        lc.decided = true;
        continue;
      }
      const myAlong = lc.axis === 'z' ? this.vehicle.position.z : this.vehicle.position.x;
      for (const ag of ctx.agents) {
        if (ag.vehicle === this.vehicle) continue;
        const p = ag.vehicle.position;
        const cross = lc.axis === 'z' ? p.x : p.z;
        const along = lc.axis === 'z' ? p.z : p.x;
        const rel = (along - myAlong) * lc.dir;
        if (Math.abs(cross - lc.toCross) < 2.4 && rel > -20 && rel < ahead + 14) {
          if (lc.mandatory) return lc.startS;
          this.route.cancelLaneChange(lc);
          return null;
        }
      }
      break;
    }
    this.route.laneChanges = this.route.laneChanges.filter((lc) => lc.startS > this.s - 50);
    return null;
  }

  /** Is the neighbouring same-direction lane free around us? */
  adjacentLaneClear(ctx) {
    const p = this.route.pts[Math.min(this.idx + 1, this.route.pts.length - 1)];
    if (!p.seg) return false;
    const { axis, dir } = p.seg;
    const pos = this.vehicle.position;
    const myCross = axis === 'z' ? pos.x : pos.z;
    const myAlong = axis === 'z' ? pos.z : pos.x;
    // The other lane is 4 m to the outside or inside, on our side of the road.
    for (const ag of ctx.agents) {
      if (ag.vehicle === this.vehicle) continue;
      const q = ag.vehicle.position;
      const cross = axis === 'z' ? q.x : q.z;
      const along = axis === 'z' ? q.z : q.x;
      const dc = Math.abs(cross - myCross);
      const rel = (along - myAlong) * dir;
      if (dc > 1.8 && dc < 6.2 && rel > -30 && rel < 25) return false;
    }
    return true;
  }

  /** Is (x, z) inside our lane corridor ahead? Returns route s and path tangent. */
  corridorHit(x, z, halfWidth) {
    const pts = this.route.pts;
    for (let i = this.idx; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (a.s - this.s > LOOK) break;
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz) || 1e-6;
      const tx = dx / len, tz = dz / len;
      const t = (x - a.x) * tx + (z - a.z) * tz;
      if (t < -0.01 || t > len + 0.01) continue;
      const lat = Math.abs((x - a.x) * -tz + (z - a.z) * tx);
      if (lat < CORRIDOR + halfWidth - 0.9) return { s: a.s + t, tx, tz };
    }
    return null;
  }

  mustStop(stop, dStop, speed, leaderGap, ctx) {
    if (stop.type === 'signal') {
      const sig = ctx.signals.signal(stop.axis);
      if (this.pursuit && sig !== 'green') {
        // Chasing police run the light only when nobody is crossing.
        return !this.crossClear(stop, ctx) && dStop > -0.2;
      }
      if (sig === 'red') return dStop > -0.2;
      if (sig === 'yellow') {
        if (!this.yellowDecision.has(stop.id)) {
          // Stop if we can do it comfortably, otherwise carry on through.
          this.yellowDecision.set(stop.id, dStop > (speed * speed) / (2 * (3.5 / this.persona.yellow)) + 1);
        }
        return this.yellowDecision.get(stop.id);
      }
      this.yellowDecision.delete(stop.id);
      // Left turn on green: give way to oncoming traffic.
      if (stop.left && this.leftConflict(stop, ctx)) {
        this.leftYieldNow = true;
        return true;
      }
      // Green: don't enter the intersection if there's no room on the far side.
      return leaderGap - dStop < 24 + 2;
    }
    if (stop.type === 'bus') return dStop > -0.5;
    if (stop.type === 'yield') {
      // T-junction merge: wait until the lanes we're joining are clear.
      for (const ag of ctx.agents) {
        if (ag.vehicle === this.vehicle) continue;
        const p = ag.vehicle.position;
        const along = stop.axis === 'x' ? p.x : p.z;
        const cross = stop.axis === 'x' ? p.z : p.x;
        const c0 = laneCoord(stop.axis, stop.roadCoord, stop.dir, 0);
        const c1 = laneCoord(stop.axis, stop.roadCoord, stop.dir, 1);
        if (Math.abs(cross - (c0 + c1) / 2) > (LANE_OFFSETS[1] - LANE_OFFSETS[0]) / 2 + 2.5) continue;
        const rel = (along - stop.at) * stop.dir; // < 0 means upstream of the junction
        if (rel > -45 && rel < 8) return true;
      }
      return false;
    }
    return false;
  }
}

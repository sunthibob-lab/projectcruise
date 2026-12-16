import * as THREE from 'three';
import { Vehicle } from '../vehicle/Vehicle.js';
import { restHeight } from '../vehicle/Cars.js';
import { Route, laneCoord } from './Route.js';
import { TrafficDriver } from './TrafficDriver.js';
import { TYPES, MAX_SHARE, PERSONALITIES } from './TrafficTypes.js';

const AXIS_Y = new THREE.Vector3(0, 1, 0);
// Cars farther than this from the player are simulated without a physics body.
const LITE_ENTER = 200;
const LITE_EXIT = 150;
const SPEEDING = 33; // m/s (~120 km/h) before the police care

function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Owns the AI traffic: spawning, recycling, driving and physics stepping.
 * Cars near the player are full physics Vehicles (the same model as the player's
 * car, with lite damage). Far cars switch to a simplified mode with no physics
 * body and switch back before they get close.
 */
export class TrafficSystem {
  /**
   * @param physics PhysicsWorld
   * @param net { roadLines, grid }
   * @param signals object with signal(axis) -> 'green' | 'yellow' | 'red'
   * @param player the player's Vehicle (an obstacle for the AI)
   */
  constructor(physics, net, signals, player, seed = 4242) {
    this.physics = physics;
    this.rand = rng(seed);
    this.net = { ...net, rand: this.rand };
    this.signals = signals;
    this.player = player;
    this.cars = [];
    this.target = 0;
    this.stats = { spawned: 0, recycled: { flipped: 0, offRoute: 0, stuck: 0 }, accidents: 0, violations: 0, lite: 0, full: 0 };
    this.typeCount = {};
    this.onHorn = null;
    this.onPolice = null; // (reason, distance) => void
    this.onPursuit = null; // ('start' | 'end', data) => void
    this.pursuit = { active: false, t: 0, escape: 0, busted: 0, cars: new Set(), nearest: Infinity, outcome: null, recruitTimer: 0, reason: '' };
    this.pursuitTarget = { x: 0, z: 0 };
    this.onBusStop = null; // (car, 'arrive' | 'depart', stop) => void
    this.playerAgent = { vehicle: player, halfLength: player.cfg.chassisHalfExtents[2], halfWidth: 0.92, isPlayer: true };
    this.agents = [this.playerAgent];
    this.ctx = { agents: this.agents, signals, player: this.playerAgent };
    this.colliderToCar = new Map();
    this.playerBox = { inside: false, redEntry: false };
    this.violationCooldown = 0;
    this.speedingTime = 0;
    this.time = 0;
    this.enableLite = true;
    this.towFar = 25; // seconds before a wreck out of sight is towed away
    this.towNear = 70; // ... or one that is in sight but more than 35 m away
  }

  setDensity(n) {
    this.target = n;
    while (this.cars.length > n) this.removeCar(this.cars[this.cars.length - 1]);
    // Spawn the rest gradually in update() (avoids a frame hitch).
  }

  pickStyle() {
    const n = Math.max(this.target, 1);
    for (let attempt = 0; attempt < 8; attempt++) {
      let r = this.rand();
      let pick = 'sedan';
      for (const [name, t] of Object.entries(TYPES)) {
        if ((r -= t.weight) <= 0) { pick = name; break; }
      }
      const cap = MAX_SHARE[pick];
      if (cap && (this.typeCount[pick] || 0) >= Math.max(1, Math.round(n * cap))) continue;
      return pick;
    }
    return 'sedan';
  }

  pickPersona(type) {
    let r = this.rand();
    for (const [name, w] of Object.entries(TYPES[type].mix)) {
      if ((r -= w) <= 0) return name;
    }
    return 'normal';
  }

  /** The player switched cars. */
  setPlayer(vehicle) {
    this.player = vehicle;
    this.playerAgent.vehicle = vehicle;
    this.playerAgent.halfLength = vehicle.cfg.chassisHalfExtents[2];
    this.playerAgent.halfWidth = vehicle.cfg.chassisHalfExtents[0];
  }

  /** Move traffic cars out of an area (e.g. where the player is being placed). */
  clearArea(pos, radius) {
    for (const car of [...this.cars]) {
      const p = car.vehicle.position;
      if (Math.hypot(p.x - pos.x, p.z - pos.z) < radius) this.respawn(car, 'cleared');
    }
  }

  /** Random lane position away from the player and other cars. */
  findSpawn(minPlayerDist, maxPlayerDist = Infinity) {
    const { roadLines: L, grid } = this.net;
    const pp = this.player.position;
    for (let attempt = 0; attempt < 40; attempt++) {
      const axis = this.rand() < 0.5 ? 'x' : 'z';
      const r = Math.floor(this.rand() * (grid + 1));
      const dir = this.rand() < 0.5 ? 1 : -1;
      const lane = this.rand() < 0.6 ? 0 : 1;
      const m = Math.floor(this.rand() * grid);
      const pos = L[m] + 16 + this.rand() * (L[m + 1] - L[m] - 40);
      const cross = laneCoord(axis, L[r], dir, lane);
      const x = axis === 'z' ? cross : pos;
      const z = axis === 'z' ? pos : cross;
      const dp = Math.hypot(x - pp.x, z - pp.z);
      if (dp < minPlayerDist || (dp > maxPlayerDist && attempt < 30)) continue;
      let clear = true;
      for (const c of this.cars) {
        const p = c.vehicle.position;
        if (Math.hypot(p.x - x, p.z - z) < 14) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;
      const hx = axis === 'x' ? dir : 0, hz = axis === 'z' ? dir : 0;
      return { start: { axis, r, dir, lane, pos }, x, z, yaw: Math.atan2(-hx, -hz) };
    }
    return null;
  }

  makeDriver(vehicle, spawn, type, persona) {
    const t = TYPES[type];
    const P = PERSONALITIES[persona];
    const cruise = (t.cruise[0] + this.rand() * (t.cruise[1] - t.cruise[0])) * P.speed;
    const route = new Route(this.net, spawn.start, cruise);
    if (type === 'bus') route.bus = { halfLength: t.cfg.chassisHalfExtents[2] };
    route.ensure(120);
    return new TrafficDriver(vehicle, route, {
      persona,
      accel: t.accel / 2.0,
      brake: t.brake / 2.6,
      fullAccel: t.fullAccel,
      patience: 0.7 + this.rand() * 0.6,
    });
  }

  spawnCar(minPlayerDist, maxPlayerDist) {
    const spawn = this.findSpawn(minPlayerDist, maxPlayerDist);
    if (!spawn) return null;
    return this.spawnAt(spawn, this.pickStyle());
  }

  /** Spawn on an explicit lane position: { start: { axis, r, dir, lane, pos }, x, z, yaw }. */
  spawnAt(spawn, type = 'sedan', persona = null) {
    const t = TYPES[type];
    const cfg = t.cfg;
    const y = restHeight(cfg) + 0.08;
    const vehicle = new Vehicle(this.physics, cfg, new THREE.Vector3(spawn.x, y, spawn.z), spawn.yaw, { liteDamage: true });
    vehicle.assists.autoReverse = false;
    vehicle.assists.steering = false;
    persona = persona || this.pickPersona(type);
    const paints = t.paints;
    const car = {
      vehicle,
      style: type,
      persona,
      color: paints[Math.floor(this.rand() * paints.length)],
      driver: this.makeDriver(vehicle, spawn, type, persona),
      hornCooldown: 0,
      signal: null,
      hazard: false,
      siren: false,
      braking: false,
      alert: 0,
      wreckTime: 0,
      restY: y,
    };
    const agent = {
      vehicle,
      halfLength: cfg.chassisHalfExtents[2],
      halfWidth: cfg.chassisHalfExtents[0],
      isPlayer: false,
      vel: null,
      lite: false,
      get driver() { return car.driver; },
    };
    car.agent = agent;
    this.cars.push(car);
    this.agents.push(agent);
    this.colliderToCar.set(vehicle.collider.handle, car);
    this.typeCount[type] = (this.typeCount[type] || 0) + 1;
    this.stats.spawned++;
    // A crash makes the driver stop and look around, and is counted as an accident.
    vehicle.damage.onImpact((ev) => {
      if (!ev.first || ev.dv < 3.2) return;
      this.stats.accidents++;
      car.driver.shock = Math.min(4, 1.2 + ev.dv / 6);
    });
    return car;
  }

  respawn(car, reason) {
    const spawn = this.findSpawn(90, 220);
    if (!spawn) return;
    this.pursuit.cars.delete(car);
    car.pursuit = false;
    this.stats.recycled[reason] = (this.stats.recycled[reason] || 0) + 1;
    if (car.driver.lite) this.exitLite(car);
    car.vehicle.damage.reset();
    car.vehicle.reset(new THREE.Vector3(spawn.x, car.restY, spawn.z), spawn.yaw);
    car.driver = this.makeDriver(car.vehicle, spawn, car.style, car.persona);
    car.wreckTime = 0;
    car.alert = 0;
    car.siren = false;
  }

  /** Fill up to the target density at once: half near the player, half anywhere. */
  fill() {
    let guard = 0;
    while (this.cars.length < this.target && guard++ < this.target * 2) {
      this.spawnCar(25, this.cars.length < this.target / 2 ? 150 : Infinity);
    }
  }

  removeCar(car) {
    this.pursuit.cars.delete(car);
    this.cars.splice(this.cars.indexOf(car), 1);
    this.agents.splice(this.agents.indexOf(car.agent), 1);
    this.colliderToCar.delete(car.vehicle.collider.handle);
    this.typeCount[car.style]--;
    this.physics.removeBody(car.vehicle.body);
  }

  isTrafficCollider(collider) {
    return this.colliderToCar.has(collider.handle);
  }

  // ---- Simplified mode for far cars ----
  enterLite(car) {
    const v = car.vehicle, d = car.driver;
    if (d.lite) return;
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(v.quaternion);
    d.litePos.copy(v.position);
    d.liteFwd.set(f.x, 0, f.z).normalize();
    d.liteSpeed = Math.max(0, v.forwardSpeed);
    d.liteY = v.position.y;
    // Remember how far we are from the route centre line / heading, and let that decay
    // (instead of snapping onto the route), so the car's pose is continuous across the switch.
    const rp = d.pointAt(d.s), rq = d.pointAt(d.s + 1.5);
    d.liteOff.set(v.position.x - rp.x, 0, v.position.z - rp.z);
    const routeYaw = Math.atan2(rq.x - rp.x, rq.z - rp.z);
    const carYaw = Math.atan2(f.x, f.z);
    d.liteYawOff = Math.atan2(Math.sin(carYaw - routeYaw), Math.cos(carYaw - routeYaw));
    d.lite = true;
    v.body.setEnabled(false);
    car.agent.lite = true;
    car.agent.vel = { x: 0, y: 0, z: 0 };
  }

  /**
   * Bring the physics body back exactly where the simplified car is, with its velocity
   * and heading. Suspension, gearbox and steering state were left untouched while the
   * body slept, so nothing is reset (no drop, no gear jump).
   */
  exitLite(car) {
    const v = car.vehicle, d = car.driver;
    if (!d.lite) return;
    d.lite = false;
    const f = d.liteFwd, sp = d.liteSpeed;
    const yaw = Math.atan2(-f.x, -f.z);
    const q = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, yaw);
    v.body.setEnabled(true);
    v.body.setTranslation({ x: d.litePos.x, y: d.liteY ?? car.restY, z: d.litePos.z }, true);
    v.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    v.body.setLinvel({ x: f.x * sp, y: 0, z: f.z * sp }, true);
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const w of v.wheels) w.omega = sp / v.cfg.wheelRadius;
    v.position.set(d.litePos.x, d.liteY ?? car.restY, d.litePos.z);
    v.prevPosition.copy(v.position);
    v.quaternion.copy(q);
    v.prevQuaternion.copy(q);
    car.agent.lite = false;
    car.agent.vel = null;
  }

  syncLite(car) {
    const v = car.vehicle, d = car.driver, f = d.liteFwd;
    v.prevPosition.copy(v.position);
    v.position.copy(d.litePos);
    v.prevQuaternion.copy(v.quaternion);
    v.quaternion.setFromAxisAngle(AXIS_Y, Math.atan2(-f.x, -f.z));
    const sp = d.liteSpeed, vel = car.agent.vel;
    vel.x = f.x * sp;
    vel.z = f.z * sp;
    v.speed = sp;
    v.forwardSpeed = sp;
  }

  // ---- Per fixed physics step ----
  preStep(dt) {
    for (const c of this.cars) if (!c.driver.lite) c.vehicle.step(dt);
  }
  postStep() {
    for (const c of this.cars) if (!c.driver.lite) c.vehicle.postStep();
  }

  // ---- Per frame: AI decisions, spawning and recycling ----
  update(dt) {
    this.time += dt;
    if (this.cars.length < this.target) this.spawnCar(this.stats.spawned < this.target ? 30 : 110, 220);

    const ctx = this.ctx;
    const pp = this.player.position;
    let lite = 0;
    for (const car of this.cars) {
      const d = car.driver;
      const p = car.vehicle.position;
      const distToPlayer = Math.hypot(p.x - pp.x, p.z - pp.z);

      // Far and healthy: drop the physics body. Close again: bring it back.
      if (this.enableLite) {
        if (!d.lite && distToPlayer > LITE_ENTER && this.canGoLite(car)) this.enterLite(car);
        else if (d.lite && distToPlayer < LITE_EXIT) this.exitLite(car);
      }

      d.update(dt, ctx);
      if (d.busEvent) {
        this.stats.busStops = (this.stats.busStops || 0) + (d.busEvent.type === 'arrive' ? 1 : 0);
        this.onBusStop?.(car, d.busEvent.type, d.busEvent.stop, distToPlayer);
        d.busEvent = null;
      }
      if (d.lite) {
        this.syncLite(car);
        lite++;
      }
      car.signal = d.signal;
      car.hazard = d.hazard;
      car.braking = d.lite ? d.liteBrake : false;

      // A cruiser that rolled over or is hopelessly stuck gives up the chase (and can then be recycled).
      if (car.pursuit && (d.flippedTime > 3 || d.stuckTime > 20)) {
        this.pursuit.cars.delete(car); car.pursuit = false; car.alert = 0; car.siren = false; d.setPursuit(false);
      }
      // Recycle wrecked / lost / stuck cars, but only out of the player's sight.
      const far = distToPlayer > 70;
      const failed = car.vehicle.damage.failed;
      car.wreckTime = failed ? car.wreckTime + dt : 0;
      if (d.flippedTime > 4 && far) this.respawn(car, 'flipped');
      else if (d.offRouteTime > 3 && far) this.respawn(car, 'offRoute');
      else if (d.stuckTime > 40 && far) this.respawn(car, 'stuck');
      else if (d.stuckTime > 90 && distToPlayer > 40) this.respawn(car, 'stuck'); // jam breaker
      else if (failed && car.wreckTime > this.towFar && far) this.respawn(car, 'wrecked'); // tow truck
      else if (failed && car.wreckTime > this.towNear && distToPlayer > 35) this.respawn(car, 'wrecked');

      // Honk at a player who blocks the road for a while, or who just cut us off.
      car.hornCooldown -= dt;
      const blocked = d.waitingFor === 'player' && d.vehicle.forwardSpeed < 0.5 && d.stuckTime > 2.5 * d.patience;
      if ((blocked || d.hardBrake) && car.hornCooldown <= 0 && !d.lite) {
        car.hornCooldown = 4 + this.rand() * 4;
        this.onHorn?.(distToPlayer);
      }
      d.hardBrake = 0;

      // Police alert runs down.
      if (car.alert > 0) {
        car.alert -= dt;
        if (car.alert <= 0) car.siren = false;
      }
    }
    this.stats.lite = lite;
    this.stats.full = this.cars.length - lite;
    this.checkViolations(dt);
    this.updatePursuit(dt);
  }

  canGoLite(car) {
    const d = car.driver, dmg = car.vehicle.damage;
    return !dmg.failed && dmg.overall > 0.9 && d.shock <= 0 && !d.passing && !d.hazard && car.alert <= 0 && d.lateralError < 2.5;
  }

  /** Watch the player for red-light running and speeding; the nearest police car reacts. */
  checkViolations(dt) {
    this.violationCooldown -= dt;
    const pv = this.player;
    const { roadLines: L, grid } = this.net;
    const pp = pv.position;
    const nearest = (c) => {
      let best = 0;
      for (let i = 1; i < L.length; i++) if (Math.abs(L[i] - c) < Math.abs(L[best] - c)) best = i;
      return best;
    };
    const ix = nearest(pp.x), iz = nearest(pp.z);
    const inBox = ix > 0 && ix < grid && iz > 0 && iz < grid && Math.abs(pp.x - L[ix]) < 8 && Math.abs(pp.z - L[iz]) < 8;
    const sp = pv.speed;
    if (inBox && !this.playerBox.inside) {
      // Entered an intersection: which way are we going and what was the light?
      const lv = pv.body.linvel();
      const axis = Math.abs(lv.z) > Math.abs(lv.x) ? 'ns' : 'ew';
      this.playerBox.redEntry = sp > 6 && this.signals.signal(axis) === 'red';
      if (this.playerBox.redEntry) this.reportViolation('red light');
    }
    this.playerBox.inside = inBox;
    this.speedingTime = sp > SPEEDING ? this.speedingTime + dt : 0;
    if (this.speedingTime > 2) {
      this.speedingTime = 0;
      this.reportViolation('speeding');
    }
  }

  reportViolation(reason) {
    if (this.violationCooldown > 0 || this.pursuit.active) return;
    this.violationCooldown = 15;
    this.stats.violations++;
    const pp = this.player.position;
    let best = null, bd = 260;
    for (const car of this.cars) {
      if (car.style !== 'police' || car.vehicle.damage.failed) continue;
      const d = Math.hypot(car.vehicle.position.x - pp.x, car.vehicle.position.z - pp.z);
      if (d < bd) { bd = d; best = car; }
    }
    if (!best) return;
    this.startPursuit(reason, best, bd);
  }

  // ---- Police pursuit ----
  startPursuit(reason, car, dist) {
    const P = this.pursuit;
    P.active = true; P.t = 0; P.escape = 0; P.busted = 0; P.outcome = null; P.recruitTimer = 3; P.reason = reason;
    P.cars.clear();
    this.pursuitTarget.x = this.player.position.x;
    this.pursuitTarget.z = this.player.position.z;
    this.joinPursuit(car);
    this.stats.pursuits = (this.stats.pursuits || 0) + 1;
    this.onPolice?.(reason, dist, car);
    this.onPursuit?.('start', { reason, dist });
  }

  joinPursuit(car) {
    const P = this.pursuit;
    P.cars.add(car);
    car.pursuit = true;
    car.alert = 1e9; // keeps it out of the simplified mode and its siren on
    car.siren = true;
    if (car.driver.lite) this.exitLite(car);
    car.driver.setPursuit(true, this.pursuitTarget, 28);
  }

  endPursuit(outcome) {
    const P = this.pursuit;
    P.active = false;
    P.outcome = outcome;
    for (const car of P.cars) {
      car.pursuit = false;
      car.alert = 0;
      car.siren = false;
      car.driver.setPursuit(false);
    }
    P.cars.clear();
    this.violationCooldown = 25; // no instant re-trigger
    this.stats[outcome] = (this.stats[outcome] || 0) + 1;
    this.onPursuit?.('end', { outcome });
  }

  updatePursuit(dt) {
    const P = this.pursuit;
    if (!P.active) return;
    P.t += dt;
    const pp = this.player.position;
    this.pursuitTarget.x = pp.x;
    this.pursuitTarget.z = pp.z;
    // Reinforcements: police that are near the chase join it.
    P.recruitTimer -= dt;
    if (P.recruitTimer <= 0) {
      P.recruitTimer = 2;
      for (const car of this.cars) {
        if (P.cars.size >= 4) break;
        if (car.style !== 'police' || P.cars.has(car) || car.vehicle.damage.failed) continue;
        if (Math.hypot(car.vehicle.position.x - pp.x, car.vehicle.position.z - pp.z) < 140) this.joinPursuit(car);
      }
    }
    let nearest = Infinity;
    for (const car of [...P.cars]) {
      const v = car.vehicle;
      if (v.damage.failed) { // a wrecked cruiser drops out
        P.cars.delete(car); car.pursuit = false; car.alert = 0; car.siren = false; car.driver.setPursuit(false);
        continue;
      }
      const d = Math.hypot(v.position.x - pp.x, v.position.z - pp.z);
      nearest = Math.min(nearest, d);
      car.driver.setChaseSpeed(d > 70 ? 36 : 28); // rubber band: catch up when left behind
    }
    P.nearest = nearest;
    const stopped = this.player.speed < 3.5;
    // Busted: stay near a cruiser without moving for ~3 s.
    P.busted = nearest < 11 && stopped ? Math.min(1, P.busted + dt / 3) : Math.max(0, P.busted - dt / 2);
    // Escaped: out of reach for a while (faster when far away).
    if (nearest > 160 || P.cars.size === 0) P.escape += dt / 10;
    else if (nearest > 90) P.escape += dt / 14;
    else P.escape = Math.max(0, P.escape - dt / 3);
    P.escape = Math.min(1, P.escape);
    if (P.busted >= 1) this.endPursuit('busted');
    else if (P.escape >= 1) this.endPursuit('escaped');
    else if (P.t > 150 && nearest > 50) this.endPursuit('escaped');
  }
}

// Crash & damage physics test (headless, real Rapier physics). Run: npm run test:damage
import * as THREE from 'three';
import { PhysicsWorld, SURFACES } from '../src/physics/PhysicsWorld.js';
import { Vehicle } from '../src/vehicle/Vehicle.js';
import { SEDAN } from '../src/vehicle/VehicleConfig.js';
import { CARS, CAR_BY_ID, restHeight } from '../src/vehicle/Cars.js';

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!ok) failures++;
};
const f2 = (x) => x.toFixed(2);

/** Flat pad with a concrete wall across z = -60 (front face at z = -59). */
async function makeWorld({ wall = true } = {}) {
  const physics = await PhysicsWorld.create();
  physics.addStaticBox(0, -0.5, 0, 800, 0.5, 800, SURFACES.asphalt);
  if (wall) physics.addStaticBox(0, 3, -60, 30, 3, 1, SURFACES.concrete);
  return physics;
}

function rig(physics, cfg, pos = new THREE.Vector3(0, 0, 0), yaw = 0, opts) {
  const car = new Vehicle(physics, cfg, new THREE.Vector3(pos.x, restHeight(cfg) + 0.05, pos.z), yaw, opts);
  const events = [];
  car.damage.onImpact((e) => events.push(e));
  return { car, events };
}

function stepper(physics, cars) {
  return (n, fn) => {
    for (let i = 0; i < n; i++) {
      fn?.(i);
      for (const c of cars) c.step(physics.dt);
      physics.step();
      for (const c of cars) c.postStep();
      for (const c of cars) {
        const p = c.position;
        if (!Number.isFinite(p.x + p.y + p.z)) throw new Error('NaN in vehicle state');
      }
    }
  };
}

const input = (car, o = {}) => Object.assign(car.input, { throttle: 0, brake: 0, steer: 0, handbrake: 0, boost: false }, o);

/** Give the car a speed along its heading (wheels spinning to match) — a real body velocity, then physics takes over. */
function launch(car, kmh, reverse = false) {
  const v = (kmh / 3.6) * (reverse ? -1 : 1);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(car.quaternion);
  car.body.setLinvel({ x: fwd.x * v, y: 0, z: fwd.z * v }, true);
  for (const w of car.wheels) w.omega = v / car.cfg.wheelRadius;
}

/** Car at z, launched forward (toward -z) into the wall at kmh. Returns {car, events}. */
async function wallHit(id, kmh, { z = -50, settle = 240, after = 360, cfg = CAR_BY_ID[id] } = {}) {
  const physics = await makeWorld();
  const r = rig(physics, cfg, new THREE.Vector3(0, 0, z));
  const step = stepper(physics, [r.car]);
  step(settle);
  launch(r.car, kmh);
  step(after);
  return { ...r, physics, step };
}

// Baselines for driving measurements.
async function accelRun(car, physics, step, targetKmh = 80, maxT = 25) {
  input(car, { throttle: 1 });
  let t = 0;
  while (car.kmh < targetKmh && t < maxT) {
    step(1);
    t += physics.dt;
  }
  return t;
}

// --------------------------------------------------------------------- 1. no damage from small things
{
  const physics = await makeWorld({ wall: false });
  physics.addStaticBox(0, 0.05, -80, 10, 0.06, 0.3, SURFACES.curb); // 11 cm step / curb
  const { car, events } = rig(physics, CAR_BY_ID.starter);
  const step = stepper(physics, [car]);
  step(120 * 5);
  check('no damage at rest', events.length === 0 && car.damage.overall === 1);
  // Drive over the curb at ~40 km/h, then hard braking.
  input(car, { throttle: 1 });
  step(120 * 12, () => input(car, { throttle: car.kmh < 40 ? 1 : 0 }));
  input(car, { brake: 1 });
  step(120 * 3);
  check('curb strike at 40 km/h + hard braking: no damage', events.length === 0 && car.damage.overall === 1,
    `events=${events.length} z=${car.position.z.toFixed(0)}`);
  // 10 km/h parking tap into a wall.
  const t = await wallHit('starter', 10);
  check('10 km/h parking tap: felt (sound) but no damage', t.car.damage.overall === 1 && t.events.every((e) => e.amount === 0),
    `events=${t.events.length} dv=${t.events.map((e) => f2(e.dv)).join(',')}`);
}

// --------------------------------------------------------------------- 2. light collision with a car
{
  const physics = await makeWorld({ wall: false });
  const p = rig(physics, CAR_BY_ID.starter, new THREE.Vector3(0, 0, 0));
  const other = new Vehicle(physics, SEDAN, new THREE.Vector3(0, restHeight(SEDAN) + 0.05, -12), 0, { liteDamage: true });
  const step = stepper(physics, [p.car, other]);
  step(240);
  input(other, { brake: 0.3 });
  launch(p.car, 22);
  let otherPeak = 0;
  step(360, () => (otherPeak = Math.max(otherPeak, other.speed)));
  const d = p.car.damage;
  check('light car collision (22 km/h): detected as vehicle impact', p.events.some((e) => e.kind === 'vehicle'),
    p.events.map((e) => `${e.kind} dv=${f2(e.dv)}`).join(' '));
  check('light car collision: minor damage only', d.overall > 0.9 && d.level.key === 'good' && !d.failed, `overall=${f2(d.overall)}`);
  check('light car collision: momentum transferred to the other car', otherPeak > 2, `struck car reached ${f2(otherPeak)} m/s`);
}

// --------------------------------------------------------------------- 3. moderate building hit
let moderate;
{
  moderate = await wallHit('starter', 35);
  const { car, events } = moderate;
  const d = car.damage;
  const e = events[0];
  check('moderate wall hit (35 km/h): one impact, kind wall', events.length === 1 && e.kind === 'wall',
    events.map((e) => `${e.kind} dv=${f2(e.dv)} a=${f2(e.amount)}`).join(' '));
  check('moderate: front zone damaged, rear intact', d.zones.front > 0.08 && d.zones.rear < 0.02, `front=${f2(d.zones.front)} rear=${f2(d.zones.rear)}`);
  check('moderate: car still drivable', !d.failed && d.overall > 0.6, `overall=${f2(d.overall)} engine=${f2(d.engine)}`);
  check('moderate: bounced back, did not pass through', car.position.z > -59.5 && car.forwardSpeed <= 0.5,
    `z=${f2(car.position.z)} v=${f2(car.forwardSpeed)}`);
}

// --------------------------------------------------------------------- 4. heavy collision
{
  const { car, events } = await wallHit('starter', 95);
  const d = car.damage;
  check('heavy wall hit (95 km/h): severe or critical', ['severe', 'critical'].includes(d.level.key), `overall=${f2(d.overall)} level=${d.level.key}`);
  check('heavy: front parts broken (bumper/hood/headlights)',
    d.parts.frontBumper >= 0.85 && d.parts.hood > 0.5 && d.parts.headlightL >= 1 && d.parts.headlightR >= 1);
  check('heavy: front bumper detached', d.detached.frontBumper);
  check('heavy: did not pass through the wall', car.position.z > -59.5, `z=${f2(car.position.z)}`);
  check('heavy: dents recorded for the visuals', d.dents.length > 0 && d.dents[0].depth > 0.15);
}

// --------------------------------------------------------------------- 5. repeated collisions accumulate
{
  const physics = await makeWorld();
  const { car, events } = rig(physics, CAR_BY_ID.starter, new THREE.Vector3(0, 0, -50));
  const step = stepper(physics, [car]);
  step(240);
  const hist = [];
  for (let i = 0; i < 3; i++) {
    car.reset(new THREE.Vector3(0, restHeight(car.cfg) + 0.05, -50), 0);
    step(120);
    launch(car, 35);
    step(300);
    hist.push(car.damage.overall);
  }
  check('repeated 35 km/h hits: damage accumulates', events.length === 3 && hist[0] > hist[1] && hist[1] > hist[2],
    hist.map(f2).join(' > '));
}

// --------------------------------------------------------------------- 6. continuous contact doesn't keep damaging
{
  const physics = await makeWorld();
  const { car, events } = rig(physics, CAR_BY_ID.starter, new THREE.Vector3(0, 0, -45));
  const step = stepper(physics, [car]);
  step(240);
  input(car, { throttle: 1 });
  step(120 * 4); // drives into the wall and keeps pushing
  const afterHit = car.damage.overall;
  const n = events.length;
  step(120 * 6); // 6 more seconds of full throttle against the wall
  check('pushing against a wall: no extra damage', car.damage.overall === afterHit && events.length === n,
    `events ${n} -> ${events.length}, overall ${f2(afterHit)} -> ${f2(car.damage.overall)}`);
  // Scraping along a wall at a shallow angle.
  const physics2 = await makeWorld({ wall: false });
  physics2.addStaticBox(-3, 1.5, -100, 1, 1.5, 120, SURFACES.concrete); // wall along -z at x = -2
  const s = rig(physics2, CAR_BY_ID.starter, new THREE.Vector3(-0.7, 0, 0), 0);
  const step2 = stepper(physics2, [s.car]);
  step2(240);
  launch(s.car, 50);
  step2(120 * 4, () => input(s.car, { throttle: 0.5, steer: 0.15 })); // steer into the wall
  check('scraping a wall at 50 km/h: light damage, no repeated hits', s.car.damage.overall > 0.8 && s.events.length <= 3,
    `events=${s.events.length} overall=${f2(s.car.damage.overall)}`);
}

// --------------------------------------------------------------------- 7. engine damage & failure
{
  // Engine damage reduces acceleration and top speed.
  const physics = await makeWorld({ wall: false });
  const a = rig(physics, CAR_BY_ID.starter, new THREE.Vector3(0, 0, 0));
  const b = rig(physics, CAR_BY_ID.starter, new THREE.Vector3(10, 0, 0));
  const step = stepper(physics, [a.car, b.car]);
  step(240);
  b.car.damage.engine = 0.35;
  b.car.damage.applyToVehicle();
  input(a.car, { throttle: 1 });
  input(b.car, { throttle: 1 });
  let ta = null, tb = null, t = 0;
  step(120 * 40, () => {
    t += physics.dt;
    if (ta === null && a.car.kmh >= 80) ta = t;
    if (tb === null && b.car.kmh >= 80) tb = t;
  });
  check('damaged engine (35%): slower 0-80 km/h', tb === null || tb > ta * 1.4, `healthy ${f2(ta)} s, damaged ${tb === null ? 'never' : f2(tb) + ' s'}`);
  check('damaged engine: lower top speed', b.car.kmh < a.car.kmh * 0.85, `healthy ${a.car.kmh.toFixed(0)} km/h, damaged ${b.car.kmh.toFixed(0)} km/h`);

  // A front-end crash at 110 km/h destroys the engine.
  const { car, events, step: st } = await wallHit('starter', 110);
  const d = car.damage;
  check('110 km/h crash: engine failure, car undriveable', d.failed && d.level.key === 'critical' && !car.drivetrain.engineOn,
    `engine=${f2(d.engine)} reason=${d.failReason}`);
  // Throttle does nothing, but the body is still a normal physics object: it rolls when pushed.
  car.reset(new THREE.Vector3(0, restHeight(car.cfg) + 0.05, 0), 0);
  st(240);
  input(car, { throttle: 1 });
  st(120 * 3);
  check('failed engine: throttle gives no drive', car.speed < 0.3, `speed=${f2(car.speed)} m/s rpm=${car.drivetrain.rpm.toFixed(0)}`);
  launch(car, 30);
  input(car, {});
  st(120 * 2);
  check('failed engine: car still rolls freely (not frozen)', car.kmh > 15, `${car.kmh.toFixed(1)} km/h after 2 s coast`);
  check('failed engine: car still in the world, damage kept after reset', car.body.isValid?.() !== false && d.failed);
}

// --------------------------------------------------------------------- 8. wheel / suspension damage
{
  const physics = await makeWorld({ wall: false });
  const ok = rig(physics, CAR_BY_ID.starter, new THREE.Vector3(0, 0, 0));
  const bad = rig(physics, CAR_BY_ID.starter, new THREE.Vector3(20, 0, 0));
  const step = stepper(physics, [ok.car, bad.car]);
  step(240);
  // A heavy side impact at the front-left wheel.
  const fl = bad.car.cfg.wheelMounts[0];
  const ev = bad.car.damage.applyImpact(new THREE.Vector3(fl[0] - 0.1, 0.1, fl[2]), new THREE.Vector3(-1, 0, 0), 0.6, 12, 'wall');
  step(240);
  const d = bad.car.damage;
  check('side hit at front-left wheel: that wheel/suspension damaged most', d.susp[0] < 0.7 && d.susp[0] < d.susp[3] && ev.broken.includes('wheel0'),
    `susp=${d.susp.map(f2).join(',')} toe0=${f2(d.toe[0])}`);
  check('side hit: left door + left mirror', d.parts.doorL > 0.4 && d.detached.mirrorL);
  const sag = bad.car.wheels[0].length - ok.car.wheels[0].length;
  check('damaged corner sags', sag < -0.01, `${(sag * 100).toFixed(1)} cm`);
  // Drive both straight with the wheel centred at ~60 km/h: the damaged car pulls.
  const x0a = ok.car.position.x, x0b = bad.car.position.x;
  let yawRate = 0, vib = 0, vibOk = 0, n = 0;
  step(120 * 8, () => {
    input(ok.car, { throttle: ok.car.kmh < 60 ? 1 : 0 });
    input(bad.car, { throttle: bad.car.kmh < 60 ? 1 : 0 });
    if (ok.car.kmh > 40) {
      const av = bad.car.body.angvel(), av2 = ok.car.body.angvel();
      yawRate += Math.abs(av.y);
      vib += Math.abs(av.x) + Math.abs(av.z);
      vibOk += Math.abs(av2.x) + Math.abs(av2.z);
      n++;
    }
  });
  const driftOk = Math.abs(ok.car.position.x - x0a), driftBad = Math.abs(bad.car.position.x - x0b);
  check('damaged car pulls to one side with the wheel centred', driftBad > 2 && driftBad > driftOk * 5,
    `drift healthy ${f2(driftOk)} m, damaged ${f2(driftBad)} m`);
  check('bent wheel: more body vibration', vib > vibOk * 1.5, `roll/pitch rate ${f2(vib / n)} vs ${f2(vibOk / n)}`);
  // Steering response: time for the rack to reach 90% of full lock.
  // Steering response: wheel angle 0.15 s after the key goes down, at walking pace.
  const rackTime = (car) => {
    input(car, { steer: 1 });
    car.steerAngle = car.steerInput = 0;
    for (let i = 0; i < 18; i++) car.processControls(physics.dt);
    const a = Math.abs(car.steerAngle);
    input(car, {});
    return a;
  };
  const tOk = rackTime(ok.car), tBad = rackTime(bad.car);
  check('damaged front suspension: slower, smaller steering response', tBad < tOk * 0.9, `${f2(tOk)} rad vs ${f2(tBad)} rad after 0.15 s`);
}

// --------------------------------------------------------------------- 9. tires
{
  const physics = await makeWorld({ wall: false });
  const { car } = rig(physics, CAR_BY_ID.starter);
  car.damage.tires = [0.1, 1, 1, 1];
  car.damage.applyToVehicle();
  check('flat tire: smaller rolling radius and much less grip', car.wheels[0].radius < car.cfg.wheelRadius * 0.95 && car.wheels[0].gripScale < car.wheels[0].baseGripScale * 0.5);
}

// --------------------------------------------------------------------- 10. complete failure from wear + repair
{
  const physics = await makeWorld();
  const { car, events } = rig(physics, CAR_BY_ID.starter, new THREE.Vector3(0, 0, -50));
  const step = stepper(physics, [car]);
  step(240);
  let hits = 0;
  while (!car.damage.failed && hits < 12) {
    car.reset(new THREE.Vector3(0, restHeight(car.cfg) + 0.05, -50), hits % 2 ? 0 : Math.PI); // rear, then front
    step(120);
    launch(car, 60, hits % 2 === 0); // yaw PI faces away from the wall: reverse into it with the rear
    step(300);
    hits++;
  }
  check('repeated 60 km/h crashes eventually wreck the car', car.damage.failed, `after ${hits} hits: ${car.damage.failReason}`);
  check('rear impacts damage the rear (bumper / taillights)', car.damage.zones.rear > 0.2 && (car.damage.parts.taillightL >= 1 || car.damage.parts.taillightR >= 1),
    `rear=${f2(car.damage.zones.rear)}`);

  // Repair
  car.damage.reset();
  car.reset(new THREE.Vector3(0, restHeight(car.cfg) + 0.05, 0), Math.PI); // facing away from the wall
  step(240);
  const w = car.wheels[0];
  check('repair: all damage values reset', car.damage.overall === 1 && !car.damage.failed && car.damage.dents.length === 0 && car.drivetrain.engineOn);
  check('repair: wheel/suspension/engine physics back to stock',
    w.radius === car.cfg.wheelRadius && w.restLength === car.cfg.suspensionRestLength && w.toe === 0 && w.gripScale === w.baseGripScale &&
    car.engineFactor === 1 && car.steerFactor === 1 && car.topSpeedFactor === 1);
  const t80 = await accelRun(car, physics, step);
  const fresh = await (async () => {
    const p = await makeWorld({ wall: false });
    const r = rig(p, CAR_BY_ID.starter);
    const s = stepper(p, [r.car]);
    s(240);
    return accelRun(r.car, p, s);
  })();
  check('repaired car accelerates like a new one', Math.abs(t80 - fresh) < 0.15, `${f2(t80)} s vs new ${f2(fresh)} s`);
}

// --------------------------------------------------------------------- 11. switching vehicles keeps damage per car
{
  const { car } = await wallHit('street', 70);
  const saved = car.damage.serialize();
  const physics = await makeWorld({ wall: false });
  const restored = new Vehicle(physics, CAR_BY_ID.street, new THREE.Vector3(0, 1, 0), 0);
  restored.damage.load(saved);
  check('swap away and back: damage restored exactly', Math.abs(restored.damage.overall - car.damage.overall) < 1e-9 &&
    restored.wheels[0].restLength === car.wheels[0].restLength && restored.engineFactor === car.engineFactor,
    `overall ${f2(restored.damage.overall)}`);
  const other = new Vehicle(physics, CAR_BY_ID.suv, new THREE.Vector3(10, 1, 0), 0);
  check('other cars are unaffected', other.damage.overall === 1);
}

// --------------------------------------------------------------------- 12. heavier vehicles
{
  const res = {};
  for (const id of ['starter', 'suv']) {
    const physics = await makeWorld({ wall: false });
    const p = rig(physics, CAR_BY_ID[id], new THREE.Vector3(0, 0, 0));
    const tgt = new Vehicle(physics, SEDAN, new THREE.Vector3(0, restHeight(SEDAN) + 0.05, -14), 0, { liteDamage: true });
    const step = stepper(physics, [p.car, tgt]);
    step(240);
    launch(p.car, 50);
    step(360);
    res[id] = { dv: Math.max(0, ...p.events.map((e) => e.dv)), dmg: 1 - p.car.damage.overall, pushed: tgt.speed, mass: p.car.body.mass() };
  }
  check('heavier car (SUV) feels a smaller velocity change hitting the same car', res.suv.dv < res.starter.dv * 0.85,
    `dv starter ${f2(res.starter.dv)} (${res.starter.mass.toFixed(0)} kg), SUV ${f2(res.suv.dv)} (${res.suv.mass.toFixed(0)} kg)`);
  check('heavier car takes less damage and shoves the other car harder', res.suv.dmg < res.starter.dmg && res.suv.pushed > res.starter.pushed,
    `damage ${f2(res.starter.dmg)} vs ${f2(res.suv.dmg)}, struck car speed ${f2(res.starter.pushed)} vs ${f2(res.suv.pushed)} m/s`);
}

// --------------------------------------------------------------------- 13. every car
{
  const rows = [];
  for (const cfg of CARS) {
    const { car, events } = await wallHit(cfg.id, 55);
    const d = car.damage;
    rows.push(`${cfg.id}: overall ${f2(d.overall)} engine ${f2(d.engine)}`);
    check(`${cfg.id}: 55 km/h wall hit damages it, stays in the world`, events.length >= 1 && d.overall < 0.95 && Number.isFinite(car.position.y) && car.position.y > -1);
  }
  const { car: sup } = await wallHit('super', 55);
  const { car: str } = await wallHit('street', 55);
  check('mid-engine supercar: front crash hurts its engine less than a front-engine car', sup.damage.engine > str.damage.engine,
    `super ${f2(sup.damage.engine)} vs street ${f2(str.damage.engine)}`);
  console.log('      ' + rows.join(' | '));
}

// --------------------------------------------------------------------- 14. performance
{
  const physics = await makeWorld();
  const { car } = rig(physics, CAR_BY_ID.starter, new THREE.Vector3(0, 0, -50));
  const step = stepper(physics, [car]);
  step(240);
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) {
    car.reset(new THREE.Vector3(0, restHeight(car.cfg) + 0.05, -50), 0);
    launch(car, 40);
    step(120);
  }
  const ms = (performance.now() - t0) / (20 * 120);
  check('performance: step cost with crashes', ms < 1.0, `${ms.toFixed(3)} ms/step`);
}

console.log(failures ? `\n${failures} FAILED` : '\nAll damage checks passed');
process.exit(failures ? 1 : 0);

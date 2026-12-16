// Garage car bench. Drives every car on a flat test pad and measures what the
// garage displays. Run:
//   npm run test:cars            measure + check targets and src/vehicle/car-stats.json
//   npm run bench:cars           measure + rewrite src/vehicle/car-stats.json
//   ONLY=muscle npm run test:cars
import * as THREE from 'three';
import { readFileSync, writeFileSync } from 'fs';
import { PhysicsWorld, SURFACES } from '../src/physics/PhysicsWorld.js';
import { Vehicle } from '../src/vehicle/Vehicle.js';
import { CARS, restHeight } from '../src/vehicle/Cars.js';

const STATS_FILE = new URL('../src/vehicle/car-stats.json', import.meta.url);
const WRITE = process.argv.includes('--write');
const only = process.env.ONLY;
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!ok) failures++;
};

async function bench(cfg) {
  const physics = await PhysicsWorld.create();
  physics.addStaticBox(0, -0.5, -12000, 1000, 0.5, 13000, SURFACES.asphalt); // 26 km long straight
  physics.addStaticBox(5000, -0.5, 0, 1000, 0.5, 1000, SURFACES.grass); // grass pad at x ~ 5000
  const dt = physics.dt;
  const h0 = restHeight(cfg);
  const car = new Vehicle(physics, cfg, new THREE.Vector3(0, h0 + 0.1, 0), 0);
  const step = (n, fn) => {
    for (let i = 0; i < n; i++) {
      fn?.(i);
      car.step(dt);
      physics.step();
      car.postStep();
      const p = car.position;
      if (!Number.isFinite(p.x + p.y + p.z)) throw new Error(`${cfg.id}: NaN in vehicle state`);
    }
  };
  const input = (o) => Object.assign(car.input, { throttle: 0, brake: 0, steer: 0, handbrake: 0, boost: false }, o);
  const upY = () => new THREE.Vector3(0, 1, 0).applyQuaternion(car.quaternion).y;
  const reset = (z = 0) => {
    car.reset(new THREE.Vector3(0, h0 + 0.1, z), 0);
    car.nitro.refill();
    input({});
    step(240);
  };
  const r = {};

  // Resting ride height matches restHeight() (used for spawning and the garage preview).
  reset();
  r.restHeightError = +(car.position.y - h0).toFixed(3);

  // Acceleration + top speed, full throttle, no boost.
  input({ throttle: 1 });
  let t = 0;
  r.zeroTo100 = r.zeroTo160 = null;
  let top = 0;
  step(120 * 90, () => {
    t += dt;
    if (r.zeroTo100 === null && car.kmh >= 100) r.zeroTo100 = +t.toFixed(2);
    if (r.zeroTo160 === null && car.kmh >= 160) r.zeroTo160 = +t.toFixed(2);
    top = Math.max(top, car.kmh);
  });
  r.topSpeed = Math.round(top);

  // Braking 100 -> 0 with ABS.
  reset();
  input({ throttle: 1 });
  step(120 * 30, () => { if (car.kmh >= 100) input({}); });
  for (let i = 0; i < 120 * 20 && car.kmh < 99.5; i++) step(1, () => input({ throttle: 1 }));
  input({ brake: 1 });
  const b0 = car.position.clone();
  step(120 * 10, () => { if (car.forwardSpeed < 0.05) input({}); });
  r.brake100 = +car.position.distanceTo(b0).toFixed(1);

  // Steady cornering grip: hold 80 km/h with the wheel at the speed-limited lock.
  {
    reset();
    input({ throttle: 1 });
    step(120 * 25, () => input({ throttle: car.kmh < 80 ? 1 : 0 }));
    let sum = 0, n = 0, minUp = 1;
    step(120 * 5, (i) => {
      input({ throttle: Math.max(0, Math.min(1, 0.35 + (80 - car.kmh) * 0.15)), steer: 1 });
      minUp = Math.min(minUp, upY());
      if (i > 120 * 2.5) { sum += Math.abs(car.localAccel.x) / 9.81; n++; }
    });
    r.lateralG = +(sum / n).toFixed(2);
    r.cornerMinUp = +minUp.toFixed(2);
  }

  // Rollover / stability: full lock at 40 and 120 km/h, slalom at 100 km/h.
  r.stable = true;
  for (const kmh of [40, 120]) {
    reset();
    input({ throttle: 1 });
    step(120 * 30, () => input({ throttle: car.kmh < kmh ? 1 : 0 }));
    let minUp = 1;
    step(120 * 4, () => {
      input({ throttle: Math.max(0, Math.min(1, 0.4 + (kmh - car.kmh) * 0.1)), steer: 1 });
      minUp = Math.min(minUp, upY());
    });
    if (minUp < 0.8) r.stable = false;
  }
  {
    reset();
    input({ throttle: 1 });
    step(120 * 30, () => input({ throttle: car.kmh < 100 ? 1 : 0.3 }));
    let minUp = 1, tt = 0;
    step(120 * 6, () => {
      tt += dt;
      input({ throttle: 0.5, steer: Math.sign(Math.sin(tt * Math.PI * 1.2)) });
      minUp = Math.min(minUp, upY());
    });
    if (minUp < 0.8) r.stable = false;
  }

  // Nitro: speed gained in 3 s from 70 km/h, with and without boost.
  const gain = (boost) => {
    reset();
    input({ throttle: 1 });
    step(120 * 30, () => input({ throttle: car.kmh < 70 ? 1 : 0.25 }));
    car.nitro.refill();
    const v0 = car.kmh;
    step(120 * 3, () => input({ throttle: 1, boost }));
    return car.kmh - v0;
  };
  const plain = gain(false);
  const boosted = gain(true);
  r.boostGain = Math.round((boosted / plain - 1) * 100); // % more speed gained

  // Nitro tank: drains in its duration, locks out, then regenerates.
  {
    reset();
    const n = car.nitro;
    let tBoost = 0;
    input({ throttle: 1, boost: true });
    step(120 * 12, () => {
      if (car.kmh > (cfg.topSpeedKmh - 25)) input({ throttle: 0.6, boost: true });
      if (n.active) tBoost += dt;
    });
    r.boostSeconds = +tBoost.toFixed(1);
    r.lockedOutAfterEmpty = n.overheated || n.tank < n.cfg.minRestart;
    input({ throttle: 0.4 });
    step(120 * (n.cfg.cooldown + n.cfg.regenDelay + n.cfg.rechargeTime * 0.5));
    r.tankAfterHalfRecharge = +n.tank.toFixed(2);
  }

  // Grass: 0-60 km/h, then cornering grip at 40 km/h.
  {
    car.reset(new THREE.Vector3(5000, h0 + 0.1, 600), 0);
    input({});
    step(240);
    input({ throttle: 1 });
    let tg = 0;
    r.grass0to60 = null;
    step(120 * 30, () => {
      tg += dt;
      if (r.grass0to60 === null && car.kmh >= 60) r.grass0to60 = +tg.toFixed(2);
    });
    car.reset(new THREE.Vector3(5000, h0 + 0.1, 600), 0);
    input({ throttle: 1 });
    step(120 * 15, () => input({ throttle: car.kmh < 40 ? 1 : 0 }));
    let sum = 0, n = 0;
    step(120 * 5, (i) => {
      input({ throttle: Math.max(0, Math.min(1, 0.35 + (40 - car.kmh) * 0.15)), steer: 1 });
      if (i > 120 * 2.5) { sum += Math.abs(car.localAccel.x) / 9.81; n++; }
    });
    r.grassLateralG = +(sum / n).toFixed(2);
  }
  return r;
}

const results = {};
for (const cfg of CARS) {
  if (only && cfg.id !== only) continue;
  const t0 = performance.now();
  results[cfg.id] = await bench(cfg);
  console.log(cfg.id, JSON.stringify(results[cfg.id]), `${((performance.now() - t0) / 1000).toFixed(1)}s`);
}

let stored = {};
try { stored = JSON.parse(readFileSync(STATS_FILE, 'utf8')); } catch { /* first run */ }

for (const cfg of CARS) {
  const r = results[cfg.id];
  if (!r) continue;
  check(`${cfg.id}: top speed ${r.topSpeed} km/h within 3% of ${cfg.topSpeedKmh}`, Math.abs(r.topSpeed - cfg.topSpeedKmh) <= cfg.topSpeedKmh * 0.03);
  check(`${cfg.id}: stable (no rollover at full lock / slalom)`, r.stable && r.cornerMinUp > 0.8);
  check(`${cfg.id}: rest height matches restHeight()`, Math.abs(r.restHeightError) < 0.03, `${r.restHeightError} m`);
  check(`${cfg.id}: nitro lasts ~${cfg.boost.duration}s and locks out when empty`, Math.abs(r.boostSeconds - cfg.boost.duration) < 0.3 && r.lockedOutAfterEmpty, `${r.boostSeconds}s`);
  check(`${cfg.id}: nitro regenerates`, r.tankAfterHalfRecharge > 0.4, `tank ${r.tankAfterHalfRecharge}`);
  check(`${cfg.id}: nitro adds acceleration`, r.boostGain > 15, `+${r.boostGain}%`);
  if (!WRITE && stored[cfg.id]) {
    const s = stored[cfg.id];
    const near = (a, b, tol) => a !== null && b !== null && Math.abs(a - b) <= Math.max(tol * Math.abs(b), 0.15);
    check(`${cfg.id}: matches car-stats.json (garage ratings are current)`,
      near(r.zeroTo100, s.zeroTo100, 0.05) && near(r.brake100, s.brake100, 0.05) && near(r.lateralG, s.lateralG, 0.05) && Math.abs(r.boostGain - s.boostGain) <= 6,
      `0-100 ${r.zeroTo100}/${s.zeroTo100}  brake ${r.brake100}/${s.brake100}  latG ${r.lateralG}/${s.lateralG}  boost ${r.boostGain}/${s.boostGain}`);
  }
}

// Relative character the garage promises.
const R = results;
if (!only) {
  check('Supercar accelerates fastest', R.super.zeroTo100 < Math.min(R.street.zeroTo100, R.muscle.zeroTo100, R.starter.zeroTo100, R.suv.zeroTo100));
  check('Muscle out-accelerates Street Racer and Starter', R.muscle.zeroTo100 < R.street.zeroTo100 && R.muscle.zeroTo100 < R.starter.zeroTo100);
  check('Street Racer out-accelerates Starter and SUV', R.street.zeroTo100 < R.starter.zeroTo100 && R.street.zeroTo100 < R.suv.zeroTo100);
  check('Supercar has the most grip, Street Racer beats Starter and Muscle', R.super.lateralG > R.street.lateralG && R.street.lateralG > R.starter.lateralG && R.street.lateralG > R.muscle.lateralG);
  check('Supercar brakes shortest', R.super.brake100 < Math.min(R.street.brake100, R.muscle.brake100, R.starter.brake100, R.suv.brake100));
  check('SUV has the most grip on grass', R.suv.grassLateralG > Math.max(R.starter.grassLateralG, R.street.grassLateralG, R.muscle.grassLateralG, R.super.grassLateralG));
  check('SUV accelerates slowest on asphalt', R.suv.zeroTo100 > Math.max(R.starter.zeroTo100, R.street.zeroTo100, R.muscle.zeroTo100, R.super.zeroTo100));
}

if (WRITE && !only) {
  const out = {};
  for (const [id, r] of Object.entries(results)) {
    out[id] = { zeroTo100: r.zeroTo100, zeroTo160: r.zeroTo160, topSpeed: r.topSpeed, brake100: r.brake100, lateralG: r.lateralG, boostGain: r.boostGain, grass0to60: r.grass0to60, grassLateralG: r.grassLateralG };
  }
  writeFileSync(STATS_FILE, JSON.stringify(out, null, 2) + '\n');
  console.log('wrote src/vehicle/car-stats.json');
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);

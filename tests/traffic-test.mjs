// Headless traffic simulation: N AI cars on the real city road layout (curbs,
// buildings, signal poles) for a few simulated minutes. Run: npm run test:traffic
import * as THREE from 'three';
import { PhysicsWorld, SURFACES } from '../src/physics/PhysicsWorld.js';
import { Vehicle } from '../src/vehicle/Vehicle.js';
import { SPORT_COUPE } from '../src/vehicle/VehicleConfig.js';
import { ROAD, BLOCK, PITCH, GRID, SIDEWALK, CURB } from '../src/world/City.js';
import { createCity } from './helpers/world.mjs';
import { TrafficSystem } from '../src/traffic/TrafficSystem.js';

const N = Number(process.env.CARS || 30);
const MINUTES = Number(process.env.MINUTES || 3);

const { physics, roadLines, half, signals, parkedCars, busStops } = await createCity();

// Parked player car on the outer ring's shoulder-free area outside the city.
const player = new Vehicle(physics, SPORT_COUPE, new THREE.Vector3(half + 60, 0.8, 0), 0);
const traffic = new TrafficSystem(physics, { roadLines, grid: GRID, busStops }, signals, player, Number(process.env.SEED || 4242));
traffic.enableLite = process.env.LITE !== '0';
traffic.setDensity(N);

let carCrashes = 0, parkedHits = 0;
const parkedHandles = new Set(parkedCars.cars.map((c) => c.collider.handle));
const pairSeen = new Map();
let simTime = 0;
physics.onContactForce((c1, c2, f) => {
  if ((parkedHandles.has(c1.handle) && traffic.isTrafficCollider(c2)) || (parkedHandles.has(c2.handle) && traffic.isTrafficCollider(c1))) parkedHits++;
  if (traffic.isTrafficCollider(c1) && traffic.isTrafficCollider(c2)) {
    const key = Math.min(c1.handle, c2.handle) + ':' + Math.max(c1.handle, c2.handle);
    const last = pairSeen.get(key);
    if (last === undefined || simTime - last > 3) {
      carCrashes++;
      if (process.env.DEBUG) {
        const d = (c) => { const car = traffic.colliderToCar.get(c.handle); const v = car.vehicle; const dr = car.driver;
          return { pos: v.position.toArray().map((x) => x.toFixed(1)).join(','), kmh: (v.forwardSpeed * 3.6).toFixed(1), heading: (Math.atan2(-new THREE.Vector3(0, 0, -1).applyQuaternion(v.quaternion).x, -new THREE.Vector3(0, 0, -1).applyQuaternion(v.quaternion).z) * 57.3).toFixed(0), waitingFor: dr.waitingFor, gap: dr.leaderGap.toFixed(1), steer: (v.steerAngle * 57.3).toFixed(1), state: dr.route.state }; };
        console.log('CRASH t=' + simTime.toFixed(1), Math.round(f), d(c1), d(c2));
      }
    }
    pairSeen.set(key, simTime);
  }
});

const dt = physics.dt;
const frame = 1 / 60;
let distance = 0, maxLat = 0, latSum = 0, latN = 0, stepCost = 0, steps = 0;
const totalFrames = MINUTES * 60 * 60;
for (let f = 0; f < totalFrames; f++) {
  traffic.update(frame);
  signals.update(frame);
  for (let k = 0; k < 2; k++) {
    const t0 = performance.now();
    traffic.preStep(dt);
    player.step(dt);
    physics.step();
    player.postStep();
    traffic.postStep();
    stepCost += performance.now() - t0;
    steps++;
    simTime += dt;
  }
  for (const c of traffic.cars) {
    distance += Math.max(0, c.vehicle.forwardSpeed) * frame;
    if (c.driver.flippedTime === 0 && f > 600) {
      maxLat = Math.max(maxLat, c.driver.lateralError);
      latSum += c.driver.lateralError;
      latN++;
    }
    const p = c.vehicle.position;
    if (!Number.isFinite(p.x + p.y + p.z)) throw new Error('NaN in traffic car');
  }
}

const fleetSize = traffic.cars.length;
const fleetRecycled = { ...traffic.stats.recycled };
const redRuns = traffic.cars.reduce((a, c) => a + c.driver.redRuns, 0);

// ---- Scenario: the player blocks a lane; an AI car must stop behind it and honk ----
traffic.setDensity(0);
let horns = 0;
traffic.onHorn = () => horns++;
const c3 = roadLines[3];
// Player stopped in the inner northbound lane (x = c3 + 2) mid-block.
player.reset(new THREE.Vector3(c3 + 2, 0.7, c3 + 138), 0);
traffic.target = 1;
const blocker = traffic.spawnAt({ start: { axis: 'z', r: 3, dir: -1, lane: 0, pos: c3 + 168 }, x: c3 + 2, z: c3 + 168, yaw: 0 });
for (const lc of [...blocker.driver.route.laneChanges]) blocker.driver.route.cancelLaneChange(lc); // keep it in our lane
let minGap = Infinity, touched = false;
physics.onContactForce((a, b) => {
  if ((a === player.collider || b === player.collider) && (traffic.isTrafficCollider(a) || traffic.isTrafficCollider(b))) touched = true;
});
for (let f = 0; f < 60 * 30; f++) {
  traffic.update(frame);
  player.input.brake = 0;
  player.input.handbrake = 1;
  for (let k = 0; k < 2; k++) {
    traffic.preStep(dt); player.step(dt); physics.step(); player.postStep(); traffic.postStep();
  }
  const gapNow = blocker.vehicle.position.z - player.position.z - 4.3;
  // Gap while still queued in the player's lane (before pulling out).
  if (Math.abs(blocker.vehicle.position.x - player.position.x) < 1) minGap = Math.min(minGap, gapNow);
  if (process.env.DEBUG && f % 60 === 0) console.log('blk', f / 60, blocker.vehicle.position.toArray().map((x) => x.toFixed(1)).join(','), blocker.vehicle.kmh.toFixed(1), blocker.driver.waitingFor, blocker.driver.leaderGap.toFixed(1), 'player', player.position.toArray().map((x) => x.toFixed(1)).join(','));
}

const avgKmh = (distance / (MINUTES * 60) / fleetSize) * 3.6;
const r = fleetRecycled;
const results = {
  cars: fleetSize,
  simulatedMinutes: MINUTES,
  avgSpeedKmh: avgKmh.toFixed(1),
  carToCarCrashes: carCrashes,
  parkedCarsInCity: parkedCars.cars.length,
  hitsOnParkedCars: parkedHits,
  redLightRuns: redRuns,
  recycled: r,
  meanLaneErrorM: (latSum / latN).toFixed(2),
  maxLaneErrorM: maxLat.toFixed(2),
  msPerPhysicsStep: (stepCost / steps).toFixed(3),
};
console.log(results);
let failures = 0;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); if (!ok) failures++; };
check('traffic keeps moving (avg > 15 km/h)', avgKmh > 15);
check('no more than 2 car-to-car crashes', carCrashes <= 2);
check('no red-light running', redRuns === 0);
check('AI never touches a parked car', parkedHits === 0);
check('cars stay in lane (mean error < 0.5 m)', latSum / latN < 0.5);
check('few cars recycled', r.flipped + r.offRoute + r.stuck <= 3);
console.log(`blocked-by-player: min gap ${minGap.toFixed(2)} m, horns ${horns}, contact ${touched}`);
check('AI stops behind a player blocking its lane', !touched && minGap > 0.5 && minGap < 7);
check('AI overtakes the parked player', blocker.vehicle.position.z < player.position.z - 5);
check('AI honks at a blocking player', horns > 0);
process.exit(failures ? 1 : 0);

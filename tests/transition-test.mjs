// Simplified <-> full physics transition test. A car drives towards and away from the
// player across the 200 m / 150 m thresholds (and is forced through extra switches at
// speed); every frame's pose is compared with the previous one. Run: npm run test:transition
import * as THREE from 'three';
import { PhysicsWorld, SURFACES } from '../src/physics/PhysicsWorld.js';
import { Vehicle } from '../src/vehicle/Vehicle.js';
import { SPORT_COUPE } from '../src/vehicle/VehicleConfig.js';
import { ROAD, BLOCK, PITCH, GRID, SIDEWALK, CURB } from '../src/world/City.js';
import { TrafficLights } from '../src/world/TrafficLights.js';
import { TrafficSystem } from '../src/traffic/TrafficSystem.js';

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); if (!ok) failures++; };
const physics = await PhysicsWorld.create();
const half = (GRID * PITCH) / 2;
const L = [];
for (let i = 0; i <= GRID; i++) L.push(i * PITCH - half);
physics.addStaticBox(0, -1, 0, half + 200, 1, half + 200, SURFACES.asphalt);
for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
  const cx = L[i] + ROAD / 2 + BLOCK / 2, cz = L[j] + ROAD / 2 + BLOCK / 2;
  physics.addStaticBox(cx, CURB / 2 - 0.5, cz, BLOCK / 2, 0.5 + CURB / 2, BLOCK / 2, SURFACES.concrete);
  const inner = BLOCK / 2 - SIDEWALK - 1;
  physics.addStaticBox(cx, 10, cz, inner, 10, inner, SURFACES.concrete);
}
const signals = new TrafficLights(new THREE.Scene(), physics, L, ROAD);
// Player parked on the east ring road (x = L[6] column, northbound lane), car runs along the same road.
const px = L[6] + 2, pz = L[6] - 10;
const player = new Vehicle(physics, SPORT_COUPE, new THREE.Vector3(px + 12, 0.8, pz), 0);
const traffic = new TrafficSystem(physics, { roadLines: L, grid: GRID }, signals, player, 5);
traffic.setDensity(1); traffic.target = 1;
// A car on the same road, 330 m away, driving towards the player (southbound = +z... lane on x = L[6]-dir*off)
const car = traffic.spawnAt({ start: { axis: 'z', r: 6, dir: -1, lane: 0, pos: pz + 330 }, x: L[6] + 2, z: pz + 330, yaw: 0 }, 'sedan', 'normal');
for (const lc of [...car.driver.route.laneChanges]) car.driver.route.cancelLaneChange(lc);

const dt = physics.dt, frame = 1 / 60;
let prev = null, worst = { pos: 0, yaw: 0, dy: 0, speed: 0, pitch: 0 };
const log = [];
let switches = 0, lastLite = car.driver.lite;
const yawOf = (q) => { const f = new THREE.Vector3(0, 0, -1).applyQuaternion(q); return Math.atan2(-f.x, -f.z); };
const tiltOf = (q) => { const u = new THREE.Vector3(0, 1, 0).applyQuaternion(q); return Math.acos(Math.min(1, u.y)); };
let t = 0;
function step() {
  traffic.update(frame); signals.update(frame);
  for (let k = 0; k < 2; k++) { traffic.preStep(dt); player.input.handbrake = 1; player.step(dt); physics.step(); player.postStep(); traffic.postStep(); }
  t += frame;
  const v = car.vehicle;
  const pose = { p: v.position.clone(), yaw: yawOf(v.quaternion), sp: v.forwardSpeed, y: v.position.y, tilt: tiltOf(v.quaternion), lite: car.driver.lite };
  if (prev) {
    const expected = prev.sp * frame;
    const moved = pose.p.distanceTo(prev.p);
    const dPos = Math.abs(moved - expected);
    const dYaw = Math.abs(Math.atan2(Math.sin(pose.yaw - prev.yaw), Math.cos(pose.yaw - prev.yaw)));
    const switched = pose.lite !== prev.lite;
    if (switched) switches++;
    if (switched || log.length < 0) log.push({ t: t.toFixed(1), to: pose.lite ? 'lite' : 'full', dPos: dPos.toFixed(3), dYawDeg: (dYaw * 57.3).toFixed(2), dSpeed: (pose.sp - prev.sp).toFixed(2), dy: (pose.y - prev.y).toFixed(3), tilt: (pose.tilt * 57.3).toFixed(2), dist: Math.hypot(v.position.x - player.position.x, v.position.z - player.position.z).toFixed(0) });
    // Skip frames where the car legitimately accelerates a lot.
    if (dPos > 0.25 || dYaw * 57.3 > 1.5) console.log('  jump at t=' + t.toFixed(2), 'dPos', dPos.toFixed(2), 'dYaw', (dYaw * 57.3).toFixed(2), 'lite', pose.lite, 'sp', pose.sp.toFixed(1), 'recycled', JSON.stringify(traffic.stats.recycled), 'pos', pose.p.toArray().map((x) => x.toFixed(0)).join(','));
    worst.pos = Math.max(worst.pos, dPos);
    worst.yaw = Math.max(worst.yaw, dYaw);
    worst.dy = Math.max(worst.dy, Math.abs(pose.y - prev.y));
    worst.speed = Math.max(worst.speed, Math.abs(pose.sp - prev.sp));
  }
  prev = pose;
}
// Phase 1: approach from 330 m -> passes 200 (lite->... it starts full, goes lite quickly) -> 150 (lite->full).
const phase = [];
for (let i = 0; i < 60 * 40; i++) {
  step();
  if (t > 30) break;
}
// Phase 2: forced extra switches at speed while the car is near the player.
const v = car.vehicle;
traffic.enableLite = false; // switch by hand, next to the player
let forced = 0, forcedWorst = { pos: 0, yaw: 0, dy: 0, dsp: 0 };
for (let n = 0; n < 6; n++) {
  // run to full speed in the full state for 1 s
  for (let i = 0; i < 60; i++) step();
  const before = { p: v.position.clone(), yaw: yawOf(v.quaternion), sp: v.forwardSpeed };
  if (!car.driver.lite) traffic.enterLite(car);
  step();
  const mid = { p: v.position.clone(), yaw: yawOf(v.quaternion), sp: v.forwardSpeed };
  for (let i = 0; i < 20; i++) step();
  traffic.exitLite(car);
  const pe = { p: v.position.clone(), yaw: yawOf(v.quaternion) };
  const ys = [];
  for (let i = 0; i < 90; i++) { step(); ys.push(v.position.y); }
  forced++;
  const after = { p: v.position.clone(), sp: v.forwardSpeed };
  forcedWorst.pos = Math.max(forcedWorst.pos, mid.p.distanceTo(before.p) - before.sp * frame);
  forcedWorst.dy = Math.max(forcedWorst.dy, Math.max(...ys) - Math.min(...ys));
  forcedWorst.dsp = Math.max(forcedWorst.dsp, Math.abs(after.sp - mid.sp));
}
console.log('natural switches:', switches, JSON.stringify(log));
console.log('worst per-frame deviation:', Object.fromEntries(Object.entries(worst).map(([k, x]) => [k, +x.toFixed(3)])));
console.log('forced switch results:', JSON.stringify({ n: forced, ...Object.fromEntries(Object.entries(forcedWorst).map(([k, x]) => [k, +x.toFixed(3)])) }));
check('car crossed the thresholds (>=2 natural switches)', switches >= 2, `${switches}`);
check('position never jumps (per-frame deviation < 0.25 m)', worst.pos < 0.25, `${worst.pos.toFixed(3)}`);
check('heading never jumps (< 1.5 deg per frame)', worst.yaw * 57.3 < 1.5, `${(worst.yaw * 57.3).toFixed(2)} deg`);
check('height never jumps (< 3 cm per frame)', worst.dy < 0.03, `${worst.dy.toFixed(3)}`);
check('speed continuous (< 0.6 m/s per frame)', worst.speed < 0.6, `${worst.speed.toFixed(2)}`);
check('forced switches at speed: no pop (< 0.25 m), no bounce (< 4 cm)', forcedWorst.pos < 0.25 && forcedWorst.dy < 0.04, JSON.stringify(forcedWorst));
check('speed preserved through forced switches (< 1.5 m/s)', forcedWorst.dsp < 1.5, `${forcedWorst.dsp.toFixed(2)}`);
process.exit(failures ? 1 : 0);

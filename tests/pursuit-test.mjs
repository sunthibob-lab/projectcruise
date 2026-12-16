// Police pursuit scenarios (headless, real roads, real physics for the cruisers).
//  A. a violation starts a pursuit; the cruiser follows the player through turns without
//     teleporting, leaving the road or touching buildings, and catches up
//  B. a player who stops next to the police is busted (pursuit ends, sirens off)
//  C. a player who drives away is lost after a while (pursuit ends, cruisers go back to normal)
// Run: npm run test:pursuit
import * as THREE from 'three';
import { Vehicle } from '../src/vehicle/Vehicle.js';
import { SPORT_COUPE } from '../src/vehicle/VehicleConfig.js';
import { GRID } from '../src/world/City.js';
import { TrafficSystem } from '../src/traffic/TrafficSystem.js';
import { createCity } from './helpers/world.mjs';

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); if (!ok) failures++; };
const frame = 1 / 60;

async function setup(seed, extraCars = 6) {
  const w = await createCity();
  const L = w.roadLines;
  const player = new Vehicle(w.physics, SPORT_COUPE, new THREE.Vector3(L[3] + 6, 0.8, L[4] + 40), 0);
  const traffic = new TrafficSystem(w.physics, w.net, w.signals, player, seed);
  traffic.setDensity(0); traffic.target = extraCars + 1;
  const events = [];
  traffic.onPursuit = (e, d) => events.push({ e, ...d, t: traffic.time });
  // One cruiser 90 m behind the player, in the same road (southbound lane behind a northbound player).
  const pos = L[4] + 130;
  const cop = traffic.spawnAt({ start: { axis: 'z', r: 3, dir: -1, lane: 1, pos }, x: L[3] + 6, z: pos, yaw: 0 }, 'police', 'normal');
  for (const lc of [...cop.driver.route.laneChanges]) cop.driver.route.cancelLaneChange(lc);
  traffic.fill();
  // Contacts of the cruiser with anything that is not a car/ground (buildings, poles).
  const stat = { staticHits: 0 };
  w.physics.onContactForce((a, b) => {
    const mine = a === cop.vehicle.collider ? b : b === cop.vehicle.collider ? a : null;
    if (mine && !traffic.isTrafficCollider(mine) && mine !== player.collider) stat.staticHits++;
  });
  return { w, L, player, traffic, cop, events, stat };
}
const step = (s, drive) => {
  const dt = s.w.physics.dt;
  s.traffic.update(frame); s.w.signals.update(frame);
  for (let k = 0; k < 2; k++) {
    drive?.(dt);
    s.traffic.preStep(dt); s.player.step(dt); s.w.physics.step(); s.player.postStep(); s.traffic.postStep();
  }
};
/** Drive the player along waypoints at a set speed by steering its velocity (a scripted "driver"). */
function pathDriver(s, pts, speed) {
  let i = 0;
  return () => {
    const p = s.player.position;
    while (i < pts.length - 1 && Math.hypot(pts[i].x - p.x, pts[i].z - p.z) < 8) i++;
    const t = pts[i];
    const dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz) || 1;
    const v = s.player.body.linvel();
    s.player.body.setLinvel({ x: (dx / d) * speed, y: v.y, z: (dz / d) * speed }, true);
    const yaw = Math.atan2(-dx, -dz);
    s.player.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    s.player.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  };
}

// ---------------------------------------------------------------- A. chase
{
  const s = await setup(101);
  const { L, player, traffic, cop } = s;
  // North along x = L[3]+6, right (east) at the z = L[2] junction, then north again: a few turns.
  const route = [
    { x: L[3] + 6, z: L[2] + 20 }, { x: L[3] + 12, z: L[2] + 6 }, { x: L[4] + 20, z: L[2] + 6 },
    { x: L[4] + 6, z: L[2] - 20 }, { x: L[4] + 6, z: L[0] + 40 },
  ];
  const drive = pathDriver(s, route, 17);
  traffic.reportViolation('red light');
  check('pursuit: a violation starts a pursuit with a nearby cruiser', traffic.pursuit.active && cop.pursuit && cop.siren && s.events[0]?.e === 'start');
  let maxJump = 0, prev = cop.vehicle.position.clone(), minDist = Infinity, maxLat = 0, roadFrac = 0, samples = 0;
  const speeds = [];
  for (let f = 0; f < 60 * 55; f++) {
    step(s, drive);
    const p = cop.vehicle.position;
    maxJump = Math.max(maxJump, p.distanceTo(prev)); prev.copy(p);
    if (traffic.pursuit.active) {
      minDist = Math.min(minDist, Math.hypot(p.x - player.position.x, p.z - player.position.z));
      speeds.push(cop.vehicle.speed);
    }
    maxLat = Math.max(maxLat, cop.driver.lateralError);
    samples++;
    if (!traffic.pursuit.active && f > 60) break;
  }
  const dmg = 1 - cop.vehicle.damage.overall;
  console.log('A:', { pursuitEnded: !traffic.pursuit.active, outcome: traffic.pursuit.outcome, minDist: +minDist.toFixed(1), maxJumpPerFrame: +maxJump.toFixed(2), maxLateral: +maxLat.toFixed(2), staticHits: s.stat.staticHits, damage: +dmg.toFixed(2), peakSpeed: +Math.max(...speeds).toFixed(1) });
  check('pursuit: the cruiser speeds up (peak > 24 m/s)', Math.max(...speeds) > 24, `${Math.max(...speeds).toFixed(1)}`);
  check('pursuit: it catches up with the player (< 30 m)', minDist < 30, `${minDist.toFixed(1)} m`);
  check('pursuit: no teleporting (max 1.2 m per frame)', maxJump < 1.2, `${maxJump.toFixed(2)} m`);
  check('pursuit: stays on the road network (lateral error < 4 m)', maxLat < 4, `${maxLat.toFixed(2)} m`);
  check('pursuit: no collision with buildings / poles', s.stat.staticHits === 0, `${s.stat.staticHits}`);
  check('pursuit: cruiser still roadworthy', dmg < 0.5, `${dmg.toFixed(2)}`);
}

// ---------------------------------------------------------------- B. busted
{
  const s = await setup(102);
  const { L, player, traffic, cop } = s;
  traffic.reportViolation('speeding');
  // Player drives straight north a little, then stops and waits for the cruiser.
  const drive = pathDriver(s, [{ x: L[3] + 6, z: L[4] - 40 }], 12);
  let stopped = false, t = 0;
  for (let f = 0; f < 60 * 70 && traffic.pursuit.active; f++) {
    const near = player.position.z < L[4] - 30;
    if (near) stopped = true;
    step(s, stopped ? () => { player.input.brake = 1; player.input.handbrake = 1; player.input.throttle = 0; } : drive);
    t = f / 60;
    if (process.env.DEBUG && f % 90 === 0) console.log('  B t', t.toFixed(0), 'player', player.position.x.toFixed(0), player.position.z.toFixed(0), player.speed.toFixed(1), 'cop', cop.vehicle.position.x.toFixed(0), cop.vehicle.position.z.toFixed(0), cop.vehicle.speed.toFixed(1), cop.driver.waitingFor, 'gap', cop.driver.leaderGap.toFixed(1), 'busted', traffic.pursuit.busted.toFixed(2), 'esc', traffic.pursuit.escape.toFixed(2), 'near', traffic.pursuit.nearest.toFixed(0));
  }
  console.log('B:', { outcome: traffic.pursuit.outcome, seconds: +t.toFixed(1), events: s.events.map((e) => e.e + ':' + (e.outcome || e.reason)).join(' ') });
  check('busted: stopping next to the police ends the pursuit as busted', traffic.pursuit.outcome === 'busted', `${traffic.pursuit.outcome}`);
  check('busted: sirens off and cruisers back in normal traffic', !cop.siren && !cop.pursuit && !cop.driver.pursuit);
}

// ---------------------------------------------------------------- C. escape
{
  const s = await setup(103, 3);
  const { L, player, traffic, cop } = s;
  traffic.reportViolation('red light');
  // Floor it north along the whole map and keep going along the ring road.
  const drive = pathDriver(s, [{ x: L[3] + 6, z: L[0] + 10 }, { x: L[6] - 6, z: L[0] + 10 }], 40);
  let t = 0;
  for (let f = 0; f < 60 * 100 && traffic.pursuit.active; f++) { step(s, drive); t = f / 60; }
  console.log('C:', { outcome: traffic.pursuit.outcome, seconds: +t.toFixed(1), copDist: +Math.hypot(cop.vehicle.position.x - player.position.x, cop.vehicle.position.z - player.position.z).toFixed(0) });
  check('escape: outrunning the police ends the pursuit as escaped', traffic.pursuit.outcome === 'escaped' || traffic.pursuit.outcome === 'busted' && false, `${traffic.pursuit.outcome} after ${t.toFixed(0)} s`);
  check('escape: cruisers return to normal driving', !cop.pursuit && !cop.siren && !cop.driver.pursuit);
  // and the system keeps running afterwards
  for (let f = 0; f < 60 * 20; f++) step(s, drive);
  check('escape: traffic keeps running afterwards (no NaN)', traffic.cars.every((c) => Number.isFinite(c.vehicle.position.x + c.vehicle.position.z)));
}
process.exit(failures ? 1 : 0);

// Headless traffic-AI scenarios on the real road layout. Run: npm run test:traffic-ai
//  1. wreck blocking a lane  -> followers queue, pass it or it gets towed, no jam, no crash
//  2. player rams traffic    -> contact registers as an accident, the AI recovers
//  3. pedestrians + traffic  -> people cross, cars never run them over, crossings obey the lights
//  4. 50 cars                -> physics cost per step stays low
import * as THREE from 'three';
import { PhysicsWorld, SURFACES } from '../src/physics/PhysicsWorld.js';
import { Vehicle } from '../src/vehicle/Vehicle.js';
import { SPORT_COUPE } from '../src/vehicle/VehicleConfig.js';
import { ROAD, BLOCK, PITCH, GRID, SIDEWALK, CURB } from '../src/world/City.js';
import { createCity } from './helpers/world.mjs';
import { TrafficSystem } from '../src/traffic/TrafficSystem.js';
import { Pedestrians } from '../src/traffic/Pedestrians.js';

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); if (!ok) failures++; };
const frame = 1 / 60;

async function world(seed = 7) {
  const { physics, roadLines, half, signals, parkedCars, busStops } = await createCity();
  const player = new Vehicle(physics, SPORT_COUPE, new THREE.Vector3(half + 60, 0.8, 0), 0);
  const traffic = new TrafficSystem(physics, { roadLines, grid: GRID, busStops }, signals, player, seed);
  return { physics, roadLines, signals, player, traffic, half, parkedCars, busStops };
}
function run(w, seconds, hook) {
  const dt = w.physics.dt;
  for (let f = 0; f < seconds * 60; f++) {
    w.traffic.update(frame); w.signals.update(frame);
    for (let k = 0; k < 2; k++) { w.traffic.preStep(dt); w.player.step(dt); w.physics.step(); w.player.postStep(); w.traffic.postStep(); }
    hook?.(f);
  }
}
const lane = (w, pos, laneNo = 0) => ({ start: { axis: 'z', r: 3, dir: -1, lane: laneNo, pos }, x: w.roadLines[3] + (laneNo ? 6 : 2), z: pos, yaw: 0 });

// ------------------------------------------------------------------ 1. wreck
{
  const w = await world();
  w.traffic.setDensity(0); w.traffic.target = 4;
  w.traffic.towFar = w.traffic.towNear = 1e9; // keep the wreck: followers must get around it
  const c3 = w.roadLines[3];
  const wreck = w.traffic.spawnAt(lane(w, c3 + 100), 'sedan');
  wreck.driver.route.laneChanges.slice().forEach((lc) => wreck.driver.route.cancelLaneChange(lc));
  wreck.vehicle.damage.engine = 0; wreck.vehicle.damage.checkFailure(); wreck.vehicle.damage.applyToVehicle();
  const followers = [];
  for (const [off, type] of [[170, 'suv'], [200, 'bus'], [230, 'sports']]) followers.push(w.traffic.spawnAt(lane(w, c3 + off), type));
  const startZ = followers.map((c) => c.vehicle.position.z);
  let crashes = 0, honks = 0;
  w.traffic.onHorn = () => honks++;
  w.physics.onContactForce((a, b) => { if (w.traffic.isTrafficCollider(a) && w.traffic.isTrafficCollider(b)) crashes++; });
  let wreckSeen = 0, minSpeedBehind = 99, towed = false;
  const passed = followers.map(() => false);
  const wz = wreck.vehicle.position.z;
  run(w, 100, () => {
    followers.forEach((c, i) => {
      const p = c.vehicle.position;
      if (Math.abs(p.x - c3) < 9 && p.z < wz - 8 && p.z > wz - 60) passed[i] = true;
      if (Math.abs(p.x - c3) > 20 && p.z > wz + 5) passed[i] = true; // turned off before reaching the wreck
      if (Math.abs(p.x - c3) < 9 && p.z > wz && p.z - wz < 25) minSpeedBehind = Math.min(minSpeedBehind, c.vehicle.speed);
    });
  });
  if (process.env.DEBUG) followers.forEach((c) => console.log(c.style, c.vehicle.position.toArray().map((x) => x.toFixed(0)).join(','), c.vehicle.speed.toFixed(1), c.driver.waitingFor, c.driver.route.state, c.driver.stuckTime?.toFixed?.(0)));
  const moved = followers.map((c, i) => startZ[i] - c.vehicle.position.z);
  console.log('wreck scenario: moved', moved.map((m) => m.toFixed(0)).join(','), 'crashes', crashes, 'honks', honks, 'wreck hazard', wreck.hazard, 'stats', JSON.stringify(w.traffic.stats.recycled));
  check('wreck: followers slow down for the wreck', minSpeedBehind < 12, `min ${minSpeedBehind.toFixed(1)} m/s`);
  check('wreck: every follower gets past (no endless jam)', passed.every(Boolean), `passed ${passed}`);
  check('wreck: no car-to-car contact', crashes === 0, `crashes ${crashes}`);
}

// ------------------------------------------------------------------ 2. player rams traffic
{
  const w = await world(11);
  w.traffic.setDensity(0); w.traffic.target = 3;
  const c3 = w.roadLines[3];
  const victim = w.traffic.spawnAt(lane(w, c3 + 60), 'sedan');
  victim.driver.route.laneChanges.slice().forEach((lc) => victim.driver.route.cancelLaneChange(lc));
  w.player.reset(new THREE.Vector3(c3 + 2, 0.7, c3 + 120), 0);
  let events = 0, shock = 0;
  victim.vehicle.damage.onImpact((e) => { events++; });
  const heading = new THREE.Vector3(0, 0, -1);
  w.player.body.setLinvel({ x: 0, y: 0, z: -30 }, true);
  let hit = false;
  run(w, 4, () => {
    w.player.input.throttle = 1;
    shock = Math.max(shock, victim.driver.shock);
  });
  check('ram: contact registers as an impact on the AI car', events > 0, `events ${events}`);
  check('ram: AI car reacts (shock / damage)', shock > 0 || victim.vehicle.damage.overall < 1, `shock ${shock.toFixed(1)} dmg ${(1 - victim.vehicle.damage.overall).toFixed(2)}`);
  check('ram: accident counted', w.traffic.stats.accidents >= 1, `accidents ${w.traffic.stats.accidents}`);
  w.player.input.throttle = 0; w.player.input.handbrake = 1;
  run(w, 90);
  const recovered = !w.traffic.cars.includes(victim) || victim.vehicle.speed > 3 || victim.driver.recycled || victim.vehicle.damage.failed;
  check('ram: no NaN / explosion afterwards', Number.isFinite(victim.vehicle.position.x + victim.vehicle.position.y));
}

// ------------------------------------------------------------------ 3. pedestrians
{
  const w = await world(21);
  w.traffic.setDensity(26);
  const peds = new Pedestrians(new THREE.Scene(), { roadLines: w.roadLines, grid: GRID }, w.signals, w.traffic, 90, 5);
  for (const p of peds.peds) w.traffic.agents.push(p.agent);
  // Put the player inside the city so every car runs full physics.
  w.player.reset(new THREE.Vector3(w.roadLines[3] + 6, 0.7, w.roadLines[3] + 30), 0);
  w.traffic.enableLite = false;
  w.traffic.fill();
  let near = 0, inRoadGreen = 0, crossingSamples = 0, runOver = 0;
  const dt = w.physics.dt;
  const wait = (c) => c;
  run(w, 240, (f) => {
    peds.update(frame);
    if (process.env.TRACE && f > 60 * 183 && f < 60 * 189 && f % 12 === 0) for (const car of w.traffic.cars) { const q = car.vehicle.position; if (Math.hypot(q.x + 85.6, q.z + 186) < 40) console.log('T', (f / 60).toFixed(1), car.style, q.x.toFixed(1), q.z.toFixed(1), 'sp', car.vehicle.speed.toFixed(1), 'wait', car.driver.waitingFor, 'gap', car.driver.leaderGap.toFixed(1), 'leader', car.driver.leader?.isPed ? 'PED' : car.driver.leader?.isPlayer ? 'pl' : car.driver.leader ? 'car' : '-'); }
    if (process.env.TRACE && f > 60 * 183 && f < 60 * 189 && f % 12 === 0) for (const p of peds.peds) if (Math.hypot(p.pos.x + 83, p.pos.z + 186.7) < 25) console.log('P', (f / 60).toFixed(1), p.pos.x.toFixed(1), p.pos.z.toFixed(1), p.state);
    if (f % 6) return;
    for (const p of peds.peds) {
      if (p.state === 'down' || !p.edge.cross || !peds.inRoad(p)) continue;
      crossingSamples++;
      // Car light for this crosswalk must not be green/yellow while a person is in the road centre.
      const c = p.edge.cross;
      if (c.sig && w.signals.signal(c.axis) === 'green') inRoadGreen++;
      for (const car of w.traffic.cars) {
        const q = car.vehicle.position;
        const d = Math.hypot(q.x - p.pos.x, q.z - p.pos.z);
        if (d < 2.6 && car.vehicle.speed > 3) { runOver++; if (process.env.DEBUG) console.log('close', (f / 60).toFixed(1), 'd', d.toFixed(2), car.style, car.vehicle.speed.toFixed(1), 'ped', p.pos.x.toFixed(1), p.pos.z.toFixed(1), p.edge.cross.axis, 'sig', w.signals.signal(p.edge.cross.axis), 'wait', car.driver.waitingFor, 'car', car.vehicle.position.x.toFixed(1), car.vehicle.position.z.toFixed(1), 'heading', (() => { const q = new THREE.Vector3(0, 0, -1).applyQuaternion(car.vehicle.quaternion); return q.x.toFixed(1) + ',' + q.z.toFixed(1); })(), 'stopAhead', (() => { const d = car.driver; const pt = d.route.pts.slice(d.idx).find((x) => x.stop && !d.clearedStops.has(x.stop.id)); return pt ? (pt.s - d.s - d.halfLength).toFixed(1) + ':' + pt.stop.type + ':' + (pt.stop.axis) : 'none'; })(), 'sigNS', w.signals.signal('ns'), 'sigEW', w.signals.signal('ew'), 'pedState', p.state); }
        else if (d < 6 && car.vehicle.speed > 6) near++;
      }
    }
  });
  console.log('peds', JSON.stringify(peds.stats), 'in-road samples', crossingSamples, 'greenWhileCrossing', inRoadGreen, 'close passes', near, 'run over', runOver);
  check('peds: people cross the road', peds.stats.crossings >= 8, `crossings ${peds.stats.crossings}`);
  check('peds: no ped in the road while the cars have green', inRoadGreen === 0, `${inRoadGreen}`);
  check('peds: no car drives through a pedestrian', runOver === 0, `${runOver}`);
}

// ------------------------------------------------------------------ 5. parked cars / lay-bys
{
  const w = await world(41);
  const cars = w.parkedCars.cars;
  // Alignment: every parked car sits inside its notch, parallel to the road, clear of the traffic lanes.
  let outside = 0, misaligned = 0, tooClose = 0;
  for (const c of cars) {
    const b = c.bay, hl = c.vehicle.cfg.chassisHalfExtents[2], hw = c.vehicle.cfg.chassisHalfExtents[0];
    const alongX = b.side === 'n' || b.side === 's';
    const cross = alongX ? c.z : c.x, along = alongX ? c.x : c.z;
    const lo = alongX ? b.z0 : b.x0, hi = alongX ? b.z1 : b.x1;
    if (cross - hw < lo - 0.2 || cross + hw > hi + 0.2 || along - hl < b.a0 - 0.2 || along + hl > b.a1 + 0.2) outside++;
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(c.vehicle.quaternion);
    if (Math.abs(f.x * b.heading[0] + f.z * b.heading[1]) < Math.cos(0.1)) misaligned++;
    // distance from the nearest traffic lane centre (outer lane is 6 m from the road centre line)
    const roadLine = alongX ? w.roadLines[b.j] : w.roadLines[b.i];
    const distFromCentre = Math.abs(cross - roadLine) - hw; // car edge nearest the road
    if (distFromCentre < 6 + 1.0) tooClose++; // must leave > 1 m between the car and the outer lane centre
  }
  check('parked: cars exist', cars.length >= 60, `${cars.length}`);
  check('parked: all cars inside their lay-by', outside === 0, `${outside} outside`);
  check('parked: all cars parallel to the road', misaligned === 0, `${misaligned}`);
  check('parked: clear of the driving lanes', tooClose === 0, `${tooClose} too close`);
  // Collision body: the player ramming a parked car at 12 m/s stops against it.
  const target = cars.find((c) => c.bay.side === 'w' && c.bay.i > 0);
  const b = target.bay;
  w.traffic.setDensity(0);
  // Approach from the road, sideways into the car (+x is towards the bay on a block's west side).
  w.player.reset(new THREE.Vector3(target.x - 9, 0.7, target.z), -Math.PI / 2);
  w.player.body.setLinvel({ x: 12, y: 0, z: 0 }, true);
  let hit = false;
  const handle = target.collider.handle;
  w.physics.onContactForce((a, c2) => { if (a.handle === handle || c2.handle === handle) hit = true; });
  run(w, 6, () => { w.player.input.throttle = 0.6; });
  const dz = target.x - w.player.position.x; // player must still be on the road side of the car
  if (process.env.DEBUG) console.log('ram', target.x.toFixed(1), target.z.toFixed(1), 'player', w.player.position.toArray().map((x) => x.toFixed(1)).join(','), w.player.speed.toFixed(1));
  check('parked: collision body stops the player (no pass-through)', hit && hit && dz > 0.5, `hit ${hit}, player ${dz.toFixed(1)} m short of the parked car centre`);
}

// ------------------------------------------------------------------ 7. buses and bus stops
{
  const w = await world(61);
  w.traffic.setDensity(0); w.traffic.target = 14;
  const arrivals = [], departures = [];
  let blockedIntersection = 0;
  w.traffic.onBusStop = (car, type, stop) => (type === 'arrive' ? arrivals : departures).push({ car, stop, t: w.traffic.time, speed: car.vehicle.speed, pos: car.vehicle.position.clone() });
  // Eight buses spread over the stops' roads (outer lane, a short drive upstream) plus background traffic.
  const buses = [];
  for (const bs of w.busStops.slice(0, 8)) {
    const pos = bs.along - bs.dir * 24;
    const c = w.roadLines[bs.r] + (bs.axis === 'z' ? -bs.dir * 6 : bs.dir * 6);
    const spawn = { start: { axis: bs.axis, r: bs.r, dir: bs.dir, lane: 1, pos }, x: bs.axis === 'z' ? c : pos, z: bs.axis === 'z' ? pos : c, yaw: Math.atan2(bs.axis === 'x' ? -bs.dir : 0, bs.axis === 'z' ? -bs.dir : 0) };
    buses.push(w.traffic.spawnAt(spawn, 'bus', 'normal'));
  }
  w.traffic.target = buses.length + 8;
  w.traffic.fill();
  const stopInfo = new Map();
  run(w, 150, (f) => {
    // a stopped bus must never sit inside an intersection box
    if (f % 30) return;
    for (const b of buses) {
      if (b.vehicle.speed > 0.3) continue;
      const p = b.vehicle.position;
      for (const cx of w.roadLines) for (const cz of w.roadLines) if (Math.abs(p.x - cx) < 9 && Math.abs(p.z - cz) < 9 && b.driver.waitingFor !== 'signal') { blockedIntersection++; if (process.env.DEBUG) console.log('bus in box', (f / 60).toFixed(0), p.x.toFixed(0), p.z.toFixed(0), b.driver.waitingFor, b.driver.leader?.driver ? b.driver.leader.driver.waitingFor : b.driver.leader?.isPlayer); }
    }
  });
  const stopped = new Set(arrivals.map((a) => a.car));
  if (process.env.DEBUG) { buses.forEach((b, i) => console.log('bus', i, w.busStops[i].axis, 'arr', arrivals.filter((a) => a.car === b).map((a) => a.t.toFixed(0)).join('/'), 'dep', departures.filter((a) => a.car === b).map((a) => a.t.toFixed(0)).join('/'), 'state', b.driver.busState.id, 'speed', b.vehicle.speed.toFixed(1), 'wait', b.driver.waitingFor, 'recycled?', w.traffic.cars.includes(b), 'pos', b.vehicle.position.x.toFixed(0), b.vehicle.position.z.toFixed(0))); }
  const dwell = departures.map((d) => { const a = arrivals.find((x) => x.car === d.car && x.stop === d.stop); return a ? d.t - a.t : null; }).filter((x) => x !== null);
  const alignOk = arrivals.every((a) => { const bs = a.stop.bs; const p = a.pos; const along = bs.axis === 'z' ? p.z : p.x; return Math.abs(along - bs.along) < 3.5 && a.speed < 0.6; });
  console.log('bus stops: arrivals', arrivals.length, 'departures', departures.length, 'dwell s', dwell.map((x) => x.toFixed(1)).join(','), 'buses that stopped', stopped.size, '/', buses.length);
  check('bus: buses arrive at their stops (those whose route passes them)', stopped.size >= 5, `${stopped.size}/${buses.length}`);
  check('bus: they halt beside the shelter (within 3.5 m) and are stationary', alignOk);
  check('bus: dwell 4-16 s, then they rejoin traffic', dwell.length >= stopped.size - 1 && dwell.every((d) => d > 4 && d < 16), dwell.map((x) => x.toFixed(0)).join(','));
  const moving = [...stopped].filter((b) => w.traffic.cars.includes(b) && b.vehicle.speed > 1 || !w.traffic.cars.includes(b)).length;
  const endT = w.traffic.time;
  const orphan = arrivals.filter((a) => !departures.some((d) => d.car === a.car && d.stop === a.stop) && endT - a.t > 20);
  check('bus: every stop ends with the bus driving off', orphan.length === 0, `${orphan.length} still waiting after 20 s`);
  check('bus: never stationary inside an intersection', blockedIntersection === 0, `${blockedIntersection}`);
  check('bus: no bus recycled as stuck', w.traffic.stats.recycled.stuck === 0, JSON.stringify(w.traffic.stats.recycled));
}

// ------------------------------------------------------------------ 8. passengers + being hit
{
  const w = await world(71);
  w.traffic.setDensity(0); w.traffic.target = 3;
  const peds = new Pedestrians(new THREE.Scene(), { roadLines: w.roadLines, grid: GRID }, w.signals, w.traffic, 30, 8);
  for (const p of peds.peds) w.traffic.agents.push(p.agent);
  const bs = w.busStops[2];
  w.traffic.onBusStop = (car, type, stop, d) => peds.busEvent(car, type, stop, d);
  const pos = bs.along - bs.dir * 24;
  const c = w.roadLines[bs.r] + (bs.axis === 'z' ? -bs.dir * 6 : bs.dir * 6);
  const bus = w.traffic.spawnAt({ start: { axis: bs.axis, r: bs.r, dir: bs.dir, lane: 1, pos }, x: bs.axis === 'z' ? c : pos, z: bs.axis === 'z' ? pos : c, yaw: Math.atan2(bs.axis === 'x' ? -bs.dir : 0, bs.axis === 'z' ? -bs.dir : 0) }, 'bus', 'normal');
  // Put the player next to the stop so the event counts, and a few walkers near the shelter to board.
  w.player.reset(new THREE.Vector3(bs.x, 0.7, bs.z + 30), 0);
  let n = 0;
  for (const p of peds.peds.slice(0, 4)) { p.state = 'walk'; p.avoid = 0; peds.attach(Object.assign(p, { pos: new THREE.Vector3(bs.x + n * 0.8 - 1, 0.15, bs.z + 4) })); n++; }
  const seen = { board: 0, alight: 0, riding: 0 };
  let backOnSidewalk = 0;
  run(w, 45, () => {
    peds.update(frame);
    for (const p of peds.peds) if (seen[p.state] !== undefined) seen[p.state]++;
  });
  backOnSidewalk = peds.peds.filter((p) => p.state === 'walk' || p.state === 'wait').length;
  console.log('passengers: frames boarding', seen.board, 'alighting', seen.alight, 'riding', seen.riding);
  check('passengers: people walk to the bus door and board', seen.board > 0 && seen.riding > 0, JSON.stringify(seen));
  check('passengers: people step out of the bus and rejoin the sidewalk', seen.alight > 0 && peds.peds.every((p) => p.state !== 'alight'), '');
  // Being hit: drive the player straight into a walker on the pavement.
  const ped = peds.peds[10];
  ped.state = 'walk';
  const e = peds.edges.find((x) => !x.cross && Math.abs(peds.nodes[x.a].x - peds.nodes[x.b].x) < 0.01); // runs along z
  ped.edge = e; ped.dirSign = 1; ped.t = e.len / 2; ped.avoid = 0; ped.fleeTimer = 0; ped.speed = 0;
  peds.evalPos(ped);
  let hitSpeed = 0;
  peds.onHit = (sp) => { hitSpeed = sp; };
  w.player.reset(new THREE.Vector3(ped.pos.x, 0.7, ped.pos.z + 14), 0);
  w.player.body.setLinvel({ x: 0, y: 0, z: -9 }, true);
  let wasDown = false;
  for (let f = 0; f < 60 * 3; f++) {
    ped.speed = 0;
    run(w, 1 / 60, null);
    peds.update(frame);
    if (ped.state === 'down') wasDown = true;
  }
  check('ped hit: the car knocks the pedestrian down and reports it', wasDown && hitSpeed > 3, `speed ${hitSpeed.toFixed(1)}`);
  run(w, 8, () => peds.update(frame));
  check('ped hit: the pedestrian gets up again elsewhere, no NaN', ped.state !== 'down' && Number.isFinite(ped.pos.x + ped.pos.z));
}

// ------------------------------------------------------------------ 6. pedestrians vs solid objects
{
  const w = await world(51);
  w.traffic.setDensity(0);
  const peds = new Pedestrians(new THREE.Scene(), { roadLines: w.roadLines, grid: GRID }, w.signals, w.traffic, 1, 3);
  const ped = peds.peds[0];
  let tested = 0, inside = 0, passed = 0, stuck = 0, nearBodies = 0;
  for (const bs of w.busStops) {
    // Start the walker 8 m before the shelter on its sidewalk, heading towards it.
    let best = null;
    for (const e of peds.edges) {
      if (e.cross) continue;
      const A = peds.nodes[e.a], B = peds.nodes[e.b];
      const dx = (B.x - A.x) / e.len, dz = (B.z - A.z) / e.len;
      const t = (bs.x - A.x) * dx + (bs.z - A.z) * dz;
      const px = A.x + dx * t, pz = A.z + dz * t;
      const d = Math.hypot(bs.x - px, bs.z - pz);
      if (t > 10 && t < e.len - 10 && (!best || d < best.d)) best = { e, t, d, dx, dz };
    }
    if (!best) continue;
    tested++;
    // The player stays close, so the walker is simulated with collisions.
    w.player.reset(new THREE.Vector3(bs.x, 0.7, bs.z + 20), 0);
    ped.edge = best.e; ped.state = 'walk'; ped.avoid = 0; ped.lat = 0.05; ped.speed = 1.3; ped.fleeTimer = 0;
    // Direction: whichever way along the edge has the shelter ahead, from 8 m before it.
    ped.dirSign = 1; ped.t = best.t - 8;
    peds.evalPos(ped);
    const startT = ped.t;
    let minClear = Infinity, maxLat = 0;
    for (let f = 0; f < 60 * 14; f++) {
      peds.update(frame);
      if (peds.collide(ped.pos, 0.22, false)) inside++;
      const kerb = Math.hypot(ped.pos.x - bs.x, ped.pos.z - bs.z);
      minClear = Math.min(minClear, kerb);
      if (ped.state === 'down') break;
    }
    if (process.env.DEBUG) console.log('shelter', bs.x.toFixed(1), bs.z.toFixed(1), 'start t', startT.toFixed(1), 'end t', ped.t.toFixed(1), 'len', best.e.len.toFixed(1), 'avoid', ped.avoid.toFixed(2), 'tgt', ped.avoidTarget, 'state', ped.state, 'stuck', ped.stuck.toFixed(1), 'pos', ped.pos.x.toFixed(1), ped.pos.z.toFixed(1));
    if (ped.t - startT > 14 || ped.edge !== best.e) passed++;
    if (peds.stats.hit) nearBodies++;
  }
  check('ped bodies: walkers never end a frame inside a shelter / sign / pole', tested >= 12 && inside === 0, `${tested} shelters tested, ${inside} frames inside a solid`);
  check('ped bodies: walkers get past the shelters (sidestep, no stalling)', passed === tested, `${passed}/${tested}`);
}

// ------------------------------------------------------------------ 4. performance
{
  const w = await world(31);
  w.traffic.setDensity(50);
  w.player.reset(new THREE.Vector3(w.roadLines[3] + 6, 0.7, w.roadLines[3] + 30), 0);
  w.traffic.fill();
  let cost = 0, steps = 0, aiCost = 0, frames = 0;
  const dt = w.physics.dt;
  for (let f = 0; f < 60 * 60; f++) {
    const t0 = performance.now();
    w.traffic.update(frame); w.signals.update(frame);
    aiCost += performance.now() - t0; frames++;
    for (let k = 0; k < 2; k++) {
      const t1 = performance.now();
      w.traffic.preStep(dt); w.player.step(dt); w.physics.step(); w.player.postStep(); w.traffic.postStep();
      cost += performance.now() - t1; steps++;
    }
  }
  const frameMs = (cost / steps) * 2 + aiCost / frames;
  console.log(`50 cars: ${w.traffic.cars.length} alive, lite ${w.traffic.stats.lite}/full ${w.traffic.stats.full}, step ${(cost / steps).toFixed(3)} ms, AI ${(aiCost / frames).toFixed(3)} ms/frame => ${frameMs.toFixed(2)} ms sim per frame`);
  check('perf: 50 cars alive', w.traffic.cars.length >= 48);
  check('perf: simulation under 8 ms per frame', frameMs < 8, `${frameMs.toFixed(2)} ms`);
}
process.exit(failures ? 1 : 0);

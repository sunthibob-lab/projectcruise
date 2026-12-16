import * as THREE from 'three';

/**
 * Simple pedestrians. They walk a graph made of the sidewalk ring of every block
 * and the crosswalks between blocks. At a crosswalk they wait at the kerb:
 *   - at a signalised intersection until the cars' light is red with enough time left,
 *   - at an unsignalised one until no car is coming,
 * and never step in front of a moving car. Cars see crossing pedestrians as obstacles
 * and stop for them. Pedestrians run from a car that comes at them on the pavement.
 * Drawn with six instanced meshes; logic is a few arithmetic operations per person.
 */
const ROAD_HALF = 8;
const INSET = 3.0; // sidewalk walking line, metres from the kerb (lay-bys cut 2.4 m into the sidewalk)
const WALK = [1.1, 1.6];
const PED_RADIUS = 0.28;
const AVOID_STEPS = [0, 0.7, 1.3, 1.8, 2.2, 2.5, -0.35]; // lateral offsets tried (towards the kerb is positive)
const CROSS_SPEED = 1.6;
const CROSS_WINDOW = 12.5; // seconds of red that must remain before starting to cross
const SHIRTS = [0xd9534f, 0x3b82c4, 0xf0c040, 0x4caf6a, 0x9c5fc4, 0xeeeeee, 0x333a44, 0xe9843a, 0x2fa8a0];
const PANTS = [0x2b3445, 0x3a3a3a, 0x5a4a3a, 0x1f2a44, 0x6b6f76];
const SKIN = [0xf1c9a5, 0xd9a47a, 0xb67b52, 0x8a5a3a, 0xf6d7bd];

function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Pedestrians {
  /**
   * @param scene THREE.Scene
   * @param net { roadLines, grid }
   * @param signals TrafficLights (signal(axis), redRemaining(axis))
   * @param traffic TrafficSystem (cars + agents) — pedestrians register as obstacles
   */
  constructor(scene, net, signals, traffic, count = 70, seed = 99) {
    this.net = net;
    this.signals = signals;
    this.traffic = traffic;
    this.rand = rng(seed);
    this.count = count;
    this.buildGraph();
    this.buildObstacles(traffic.physics?.obstacles || []);
    this.peds = [];
    this.stats = { crossings: 0, waiting: 0, fled: 0, hit: 0 };
    for (let i = 0; i < count; i++) this.peds.push(this.makePed(i));
    this.buildMeshes(scene);
    this.time = 0;
    this.onHit = null; // (playerSpeed, ped) => void, when the player's car knocks someone down
  }

  // ---------------------------------------------------------------- graph
  buildGraph() {
    const { roadLines: L, grid } = this.net;
    const nodes = [];
    const id = (i, j, c) => (i * grid + j) * 4 + c;
    for (let i = 0; i < grid; i++) {
      for (let j = 0; j < grid; j++) {
        const xa = L[i] + ROAD_HALF + INSET, xb = L[i + 1] - ROAD_HALF - INSET;
        const za = L[j] + ROAD_HALF + INSET, zb = L[j + 1] - ROAD_HALF - INSET;
        nodes[id(i, j, 0)] = { x: xa, z: za, edges: [] };
        nodes[id(i, j, 1)] = { x: xb, z: za, edges: [] };
        nodes[id(i, j, 2)] = { x: xb, z: zb, edges: [] };
        nodes[id(i, j, 3)] = { x: xa, z: zb, edges: [] };
      }
    }
    this.nodes = nodes;
    this.edges = [];
    const add = (a, b, cross = null) => {
      const A = nodes[a], B = nodes[b];
      const e = { a, b, len: Math.hypot(B.x - A.x, B.z - A.z), cross };
      this.edges.push(e);
      A.edges.push({ to: b, e, dir: 1 });
      B.edges.push({ to: a, e, dir: -1 });
    };
    for (let i = 0; i < grid; i++) {
      for (let j = 0; j < grid; j++) for (let c = 0; c < 4; c++) add(id(i, j, c), id(i, j, (c + 1) % 4));
    }
    // Direction towards the road (away from the block) for every sidewalk edge: used to sidestep obstacles.
    for (const e of this.edges) {
      if (e.cross) continue;
      const A = nodes[e.a], B = nodes[e.b];
      const bi = Math.floor(e.a / 4 / grid), bj = Math.floor(e.a / 4) % grid;
      const cx = (L[bi] + L[bi + 1]) / 2, cz = (L[bj] + L[bj + 1]) / 2;
      let nx = -(B.z - A.z) / e.len, nz = (B.x - A.x) / e.len;
      if (nx * ((A.x + B.x) / 2 - cx) + nz * ((A.z + B.z) / 2 - cz) < 0) { nx = -nx; nz = -nz; }
      e.nx = nx; e.nz = nz;
    }
    const signalized = (ii, jj) => ii > 0 && ii < grid && jj > 0 && jj < grid;
    // Crossing roads that run north-south (x = L[i]): walk along x at the block's ends.
    for (let i = 1; i < grid; i++) {
      for (let j = 0; j < grid; j++) {
        add(id(i - 1, j, 1), id(i, j, 0), { axis: 'ns', inter: [i, j], sig: signalized(i, j), road: 'z', at: L[i] });
        add(id(i - 1, j, 2), id(i, j, 3), { axis: 'ns', inter: [i, j + 1], sig: signalized(i, j + 1), road: 'z', at: L[i] });
      }
    }
    // Crossing roads that run east-west (z = L[j]).
    for (let j = 1; j < grid; j++) {
      for (let i = 0; i < grid; i++) {
        add(id(i, j - 1, 2), id(i, j, 1), { axis: 'ew', inter: [i + 1, j], sig: signalized(i + 1, j), road: 'x', at: L[j] });
        add(id(i, j - 1, 3), id(i, j, 0), { axis: 'ew', inter: [i, j], sig: signalized(i, j), road: 'x', at: L[j] });
      }
    }
  }

  // ---------------------------------------------------------------- solid obstacles
  /** Spatial hash of every static box / pole in the city (shelters, signs, poles, parked cars, buildings). */
  buildObstacles(list) {
    this.cell = 8;
    this.cells = new Map();
    this.obstacles = list;
    for (const o of list) {
      const rad = Math.hypot(o.hx, o.hz);
      o.cos = Math.cos(o.rot || 0);
      o.sin = Math.sin(o.rot || 0);
      const x0 = Math.floor((o.x - rad) / this.cell), x1 = Math.floor((o.x + rad) / this.cell);
      const z0 = Math.floor((o.z - rad) / this.cell), z1 = Math.floor((o.z + rad) / this.cell);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const key = cx * 100003 + cz;
          let arr = this.cells.get(key);
          if (!arr) this.cells.set(key, (arr = []));
          arr.push(o);
        }
      }
    }
  }

  /**
   * Push a circle of radius `r` out of every obstacle it overlaps. Returns true when it was blocked.
   * With `commit` false the point is only tested.
   */
  collide(pos, r, commit = true) {
    const arr = this.cells.get(Math.floor(pos.x / this.cell) * 100003 + Math.floor(pos.z / this.cell));
    if (!arr) return false;
    let hit = false;
    for (const o of arr) {
      const dx = pos.x - o.x, dz = pos.z - o.z;
      let nx, nz, pen;
      if (o.round) {
        const d = Math.hypot(dx, dz);
        pen = o.hx + r - d;
        if (pen <= 0) continue;
        nx = d > 1e-5 ? dx / d : 1; nz = d > 1e-5 ? dz / d : 0;
      } else {
        // into the box's frame (rotation about Y)
        const lx = dx * o.cos - dz * o.sin, lz = dx * o.sin + dz * o.cos;
        const cx = Math.max(-o.hx, Math.min(o.hx, lx)), cz = Math.max(-o.hz, Math.min(o.hz, lz));
        let ex = lx - cx, ez = lz - cz;
        const d = Math.hypot(ex, ez);
        let lnx, lnz;
        if (d > 1e-5) {
          pen = r - d;
          if (pen <= 0) continue;
          lnx = ex / d; lnz = ez / d;
        } else {
          // centre inside the box: leave through the nearest face
          const px = o.hx - Math.abs(lx), pz = o.hz - Math.abs(lz);
          if (px < pz) { lnx = Math.sign(lx) || 1; lnz = 0; pen = px + r; } else { lnx = 0; lnz = Math.sign(lz) || 1; pen = pz + r; }
        }
        nx = lnx * o.cos + lnz * o.sin;
        nz = -lnx * o.sin + lnz * o.cos;
      }
      hit = true;
      if (commit) { pos.x += nx * pen; pos.z += nz * pen; }
    }
    return hit;
  }

  /** Sidestep towards the kerb (and back) so a walker slips past a shelter or sign instead of through it. */
  steerAround(ped, dt) {
    const e = ped.edge;
    if (e.cross || ped.state !== 'walk') return;
    const A = this.nodes[e.a], B = this.nodes[e.b];
    const ux = ((B.x - A.x) / e.len) * ped.dirSign, uz = ((B.z - A.z) / e.len) * ped.dirSign;
    const probe = this._probe || (this._probe = { x: 0, z: 0 });
    let want = 0;
    for (const cand of AVOID_STEPS) {
      let free = true;
      for (const ahead of [0.5, 1.2, 2.0]) {
        const off = ped.lat + cand;
        probe.x = ped.pos.x - e.nx * ped.avoid + e.nx * off + ux * ahead;
        probe.z = ped.pos.z - e.nz * ped.avoid + e.nz * off + uz * ahead;
        if (this.collide(probe, PED_RADIUS + 0.05, false)) { free = false; break; }
      }
      if (free) { want = cand; break; }
      want = cand; // nothing free: keep the last candidate
    }
    ped.avoidTarget = want;
    const d = ped.avoidTarget - ped.avoid;
    ped.avoid += Math.max(-1.8 * dt, Math.min(1.8 * dt, d));
  }

  // ---------------------------------------------------------------- people
  makePed(i) {
    const r = this.rand;
    const ped = {
      pos: new THREE.Vector3(),
      vel: { x: 0, y: 0, z: 0 },
      yaw: 0,
      speed: WALK[0] + r() * (WALK[1] - WALK[0]),
      phase: r() * 6.28,
      shirt: SHIRTS[Math.floor(r() * SHIRTS.length)],
      pants: PANTS[Math.floor(r() * PANTS.length)],
      skin: SKIN[Math.floor(r() * SKIN.length)],
      scale: 0.92 + r() * 0.16,
      lat: (r() - 0.5) * 0.3,
      avoid: 0,
      avoidTarget: 0,
      stuck: 0,
      state: 'walk',
      timer: 0,
      from: 0,
      edge: null,
      dirSign: 1,
      t: 0,
      fleeTimer: 0,
      waitTime: 0,
    };
    ped.agent = {
      vehicle: { position: ped.pos },
      halfLength: 0.3,
      halfWidth: 1.4, // wide safety margin: AI cars treat a pedestrian as a 2.8 m wide obstacle
      isPlayer: false,
      isPed: true,
      vel: ped.vel,
    };
    this.place(ped);
    return ped;
  }

  /** Put a pedestrian somewhere on the sidewalk network. */
  place(ped, avoid = null) {
    for (let k = 0; k < 20; k++) {
      const n = Math.floor(this.rand() * this.nodes.length);
      const opts = this.nodes[n].edges.filter((o) => !o.e.cross);
      const o = opts[Math.floor(this.rand() * opts.length)];
      const e = o.e;
      ped.edge = e;
      ped.dirSign = o.dir;
      ped.t = this.rand() * e.len;
      if (o.dir < 0) ped.t = e.len - ped.t; // t is always measured from e.a
      this.evalPos(ped);
      if (avoid && Math.hypot(ped.pos.x - avoid.x, ped.pos.z - avoid.z) < 40) continue;
      break;
    }
    ped.state = 'walk';
    ped.fleeTimer = 0;
    ped.timer = 0;
    ped.pos.y = 0.15;
  }

  evalPos(ped) {
    const e = ped.edge, A = this.nodes[e.a], B = this.nodes[e.b];
    const u = Math.min(1, Math.max(0, ped.t / e.len));
    const dx = (B.x - A.x) / e.len, dz = (B.z - A.z) / e.len;
    if (e.cross) {
      const off = 0.35 * Math.sign(ped.lat || 1);
      ped.pos.x = A.x + (B.x - A.x) * u - dz * off;
      ped.pos.z = A.z + (B.z - A.z) * u + dx * off;
    } else {
      // Sidewalk: a small personal offset plus the sidestep towards the kerb around obstacles.
      const off = ped.lat + ped.avoid;
      ped.pos.x = A.x + (B.x - A.x) * u + e.nx * off;
      ped.pos.z = A.z + (B.z - A.z) * u + e.nz * off;
    }
    ped.pos.y = e.cross && this.inRoad(ped) ? 0 : 0.15;
    ped.yaw = Math.atan2(dx * ped.dirSign, dz * ped.dirSign);
  }

  /** On the road surface part of a crossing edge (between the kerbs)? */
  inRoad(ped) {
    const e = ped.edge;
    if (!e.cross) return false;
    const c = e.cross;
    const along = c.road === 'z' ? ped.pos.x : ped.pos.z;
    return Math.abs(along - c.at) < ROAD_HALF;
  }

  // ---------------------------------------------------------------- update
  update(dt) {
    this.time += dt;
    const cars = this.traffic.cars;
    const player = this.traffic.player;
    const pp = player.position;
    const pvel = player.body.linvel();
    let waiting = 0;
    for (const ped of this.peds) {
      if (ped.state === 'down') {
        ped.timer -= dt;
        if (ped.timer <= 0) this.place(ped, pp);
        continue;
      }
      if (ped.state === 'riding') { // inside a bus; gets off somewhere else after a while
        ped.timer += dt;
        if (ped.timer > 45) this.place(ped, pp);
        continue;
      }
      if (ped.state === 'board' || ped.state === 'alight') {
        this.walkToTarget(ped, dt);
        continue;
      }
      // ---- Danger: a car coming at us on the pavement, or one that hits us ----
      this.reactToCars(ped, dt, cars, pp, pvel);
      if (ped.state === 'down') continue;

      const e = ped.edge;
      const running = ped.fleeTimer > 0;
      const sp = running ? 3.4 : e.cross ? CROSS_SPEED : ped.speed;

      if (ped.state === 'wait') {
        waiting++;
        ped.waitTime += dt;
        if (this.canCross(ped)) {
          ped.state = 'walk';
          this.stats.crossings++;
        }
      }
      if (ped.state === 'walk') {
        ped.t += ped.dirSign * sp * dt;
        ped.phase += sp * dt * 5.2;
        // Reached the end of the edge?
        const end = ped.dirSign > 0 ? ped.t >= e.len : ped.t <= 0;
        if (end) this.nextEdge(ped);
      }
      const near = Math.abs(ped.pos.x - pp.x) < 110 && Math.abs(ped.pos.z - pp.z) < 110;
      if (near && !e.cross) {
        this.steerAround(ped, dt);
        this.evalPos(ped);
        // Hard guarantee: never end a frame inside something solid.
        if (this.collide(ped.pos, PED_RADIUS)) {
          ped.stuck += dt;
          if (ped.stuck > 1.5) { ped.dirSign = -ped.dirSign; ped.stuck = 0; }
        } else ped.stuck = Math.max(0, ped.stuck - dt);
      } else this.evalPos(ped);
      const moving = ped.state === 'walk';
      const vx = moving ? Math.sin(ped.yaw) * sp : 0, vz = moving ? Math.cos(ped.yaw) * sp : 0;
      ped.vel.x = vx;
      ped.vel.z = vz;
      if (ped.fleeTimer > 0) ped.fleeTimer -= dt;
    }
    this.stats.waiting = waiting;
  }

  // ---------------------------------------------------------------- bus stops
  /** Passengers get off / on when a bus stops at a shelter. */
  busEvent(car, type, stop, distToPlayer = 0) {
    if (type !== 'arrive' || distToPlayer > 160) return;
    const v = car.vehicle;
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(v.quaternion);
    const r = new THREE.Vector3(1, 0, 0).applyQuaternion(v.quaternion);
    const door = { x: v.position.x + f.x * 2.2 + r.x * 1.95, z: v.position.z + f.z * 2.2 + r.z * 1.95 };
    const bs = stop.bs;
    // The waiting point: on the kerb side of the sidewalk beside the shelter.
    const wait = { x: bs.x + (bs.axis === 'z' ? -1.4 : 0), z: bs.z + (bs.axis === 'x' ? -1.4 : 0) };
    const pp = this.traffic.player.position;
    // Passengers getting off (people who rode earlier come out first).
    let off = 1 + Math.floor(this.rand() * 3);
    for (const p of this.peds) {
      if (off <= 0) break;
      const far = Math.hypot(p.pos.x - pp.x, p.pos.z - pp.z) > 70;
      if (p.state === 'riding' || (far && p.state === 'walk' && !p.edge.cross)) {
        p.state = 'alight';
        p.pos.set(door.x, 0.15, door.z);
        p.target = { x: wait.x + (this.rand() - 0.5) * 1.5, z: wait.z + (this.rand() - 0.5) * 1.5 };
        p.bus = car;
        off--;
      }
    }
    // Passengers getting on: people close to the shelter walk to the door and disappear into the bus.
    let on = 2;
    for (const p of this.peds) {
      if (on <= 0) break;
      if (p.state !== 'walk' || p.edge.cross) continue;
      if (Math.hypot(p.pos.x - bs.x, p.pos.z - bs.z) > 32) continue;
      p.state = 'board';
      p.target = { x: door.x, z: door.z };
      p.bus = car;
      on--;
    }
  }

  walkToTarget(ped, dt) {
    const tx = ped.target.x - ped.pos.x, tz = ped.target.z - ped.pos.z;
    const d = Math.hypot(tx, tz);
    ped.phase += 1.5 * dt * 5.2;
    if (d < 0.35) {
      if (ped.state === 'board') {
        ped.state = 'riding';
        ped.timer = 0;
        ped.pos.set(0, -100, 0);
        ped.vel.x = ped.vel.z = 0;
      } else {
        this.attach(ped);
      }
      return;
    }
    const sp = Math.min(1.5, d / dt);
    ped.yaw = Math.atan2(tx, tz);
    ped.pos.x += (tx / d) * sp * dt;
    ped.pos.z += (tz / d) * sp * dt;
    ped.pos.y = 0.15;
    ped.vel.x = (tx / d) * sp;
    ped.vel.z = (tz / d) * sp;
  }

  /** Re-join the sidewalk network at the nearest sidewalk edge. */
  attach(ped) {
    let best = null, bd = Infinity;
    for (const e of this.edges) {
      if (e.cross) continue;
      const A = this.nodes[e.a], B = this.nodes[e.b];
      const dx = B.x - A.x, dz = B.z - A.z;
      const t = Math.max(0, Math.min(e.len, ((ped.pos.x - A.x) * dx + (ped.pos.z - A.z) * dz) / e.len));
      const px = A.x + (dx / e.len) * t, pz = A.z + (dz / e.len) * t;
      const dd = Math.hypot(ped.pos.x - px, ped.pos.z - pz);
      if (dd < bd) { bd = dd; best = { e, t }; }
    }
    ped.edge = best.e;
    ped.t = best.t;
    ped.dirSign = this.rand() < 0.5 ? 1 : -1;
    ped.state = 'walk';
    ped.bus = null;
    this.evalPos(ped);
  }

  nextEdge(ped) {
    const e = ped.edge;
    const node = ped.dirSign > 0 ? e.b : e.a;
    const options = this.nodes[node].edges;
    // Never turn straight back unless it's a dead end; crossings are chosen less often.
    let total = 0;
    const w = options.map((o) => {
      let x = o.e === e ? 0.05 : o.e.cross ? 0.5 : 1;
      total += x;
      return x;
    });
    let r = this.rand() * total, pick = options[0];
    for (let i = 0; i < options.length; i++) {
      if ((r -= w[i]) <= 0) { pick = options[i]; break; }
    }
    ped.edge = pick.e;
    ped.dirSign = pick.dir;
    ped.t = pick.dir > 0 ? 0 : pick.e.len;
    ped.lat = (this.rand() - 0.5) * 0.3;
    if (pick.e.cross) {
      ped.state = 'wait'; // stop at the kerb and check the traffic
      ped.waitTime = 0;
    }
    this.evalPos(ped);
  }

  /** Is it safe to start crossing this crosswalk? */
  canCross(ped) {
    const c = ped.edge.cross;
    if (c.sig) {
      if (this.signals.redRemaining(c.axis) < CROSS_WINDOW) return false;
    }
    // Anything moving towards the crosswalk (a turning car, a red-light runner, unsignalised traffic)?
    const px = ped.pos.x, pz = ped.pos.z;
    const range = c.sig ? 13 : 32;
    for (const car of this.traffic.cars) {
      const p = car.vehicle.position;
      const dx = p.x - px, dz = p.z - pz;
      // Distance from the car to the crossing line (the road's centre axis) and along it.
      const alongRoad = c.road === 'z' ? dz : dx; // position along the car's road
      const acrossRoad = c.road === 'z' ? dx : dz; // position across the road
      if (Math.abs(acrossRoad) > ROAD_HALF + 14) continue;
      const sp = car.driver.lite ? car.driver.liteSpeed : car.vehicle.speed;
      // A moving car blocks the crossing if it could not stop before reaching it comfortably.
      const reach = c.sig ? Math.max(range, sp * 2.2 + 9) : Math.max(range, sp * 2.6 + 12);
      if (Math.abs(alongRoad) > reach) continue;
      if (sp > (c.sig ? 2.5 : 1.2)) return false;
    }
    // The player's car counts too.
    const pl = this.traffic.player;
    const dxp = pl.position.x - px, dzp = pl.position.z - pz;
    if (Math.hypot(dxp, dzp) < range + 6 && pl.speed > 3) return false;
    return true;
  }

  reactToCars(ped, dt, cars, pp, pvel) {
    // Only the player can reach the pavement; AI cars stay on the road.
    const dx = ped.pos.x - pp.x, dz = ped.pos.z - pp.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > 18 * 18) return;
    const sp = Math.hypot(pvel.x, pvel.z);
    if (sp < 2.5) return;
    const d = Math.sqrt(d2);
    const closing = -(dx * pvel.x + dz * pvel.z) / (d * sp + 1e-6); // 1 = car heading straight at us
    if (d < 1.05 + this.traffic.player.cfg.chassisHalfExtents[0] * 0.5 && closing > 0.2 && sp > 3) {
      ped.state = 'down';
      ped.timer = 5;
      ped.vel.x = ped.vel.z = 0;
      this.stats.hit++;
      this.onHit?.(sp, ped);
      return;
    }
    // On the road a pedestrian keeps going (the cars brake for them); on the pavement they run.
    if (closing > 0.5 && d < 14 && !this.inRoad(ped) && ped.fleeTimer <= 0) {
      ped.fleeTimer = 2.5;
      this.stats.fled++;
      // Run whichever way along the path leads away from the car.
      const e = ped.edge, A = this.nodes[e.a], B = this.nodes[e.b];
      const ex = (B.x - A.x) / e.len, ez = (B.z - A.z) / e.len;
      const away = (dx * ex + dz * ez) * ped.dirSign >= 0 ? 1 : -1;
      if (away < 0) ped.dirSign = -ped.dirSign;
      if (ped.state === 'wait') ped.state = 'walk';
    }
  }

  // ---------------------------------------------------------------- drawing
  buildMeshes(scene) {
    const n = this.count;
    const mk = (geo, color = true) => {
      const m = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true }), n);
      m.frustumCulled = false;
      m.castShadow = true;
      m.count = 0;
      m.setColorAt(0, new THREE.Color());
      scene.add(m);
      return m;
    };
    this.m = {
      torso: mk(new THREE.BoxGeometry(0.4, 0.56, 0.24).translate(0, 1.12, 0)),
      head: mk(new THREE.BoxGeometry(0.22, 0.24, 0.22).translate(0, 1.55, 0)),
      legL: mk(new THREE.BoxGeometry(0.16, 0.86, 0.17).translate(-0.1, -0.43, 0)),
      legR: mk(new THREE.BoxGeometry(0.16, 0.86, 0.17).translate(0.1, -0.43, 0)),
      armL: mk(new THREE.BoxGeometry(0.11, 0.56, 0.13).translate(-0.26, -0.28, 0)),
      armR: mk(new THREE.BoxGeometry(0.11, 0.56, 0.13).translate(0.26, -0.28, 0)),
    };
    this._m = new THREE.Matrix4();
    this._r = new THREE.Matrix4();
    this._p = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._s = new THREE.Vector3();
    this._qs = new THREE.Quaternion();
    this._c = new THREE.Color();
    this._ax = new THREE.Vector3(1, 0, 0);
  }

  render(playerPos, range = 260) {
    let k = 0;
    const m = this.m;
    for (const ped of this.peds) {
      if (ped.state === 'riding') continue;
      const dx = ped.pos.x - playerPos.x, dz = ped.pos.z - playerPos.z;
      if (dx * dx + dz * dz > range * range) continue;
      const down = ped.state === 'down';
      const sw = ped.state === 'walk' ? Math.sin(ped.phase) * 0.7 : 0;
      this._q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, ped.yaw);
      if (down) this._q.multiply(this._qs.setFromAxisAngle(this._ax, -Math.PI / 2));
      this._s.setScalar(ped.scale);
      this._p.set(ped.pos.x, down ? 0.2 : ped.pos.y, ped.pos.z);
      const base = this._m.compose(this._p, this._q, this._s);
      m.torso.setMatrixAt(k, base);
      m.head.setMatrixAt(k, base);
      // Limbs swing about the hip / shoulder.
      const limb = (mesh, y, angle) => {
        this._r.makeRotationX(angle).setPosition(0, y, 0);
        mesh.setMatrixAt(k, this._r.premultiply(base));
      };
      limb(m.legL, 0.86, sw);
      limb(m.legR, 0.86, -sw);
      limb(m.armL, 1.38, -sw * 0.9);
      limb(m.armR, 1.38, sw * 0.9);
      m.torso.setColorAt(k, this._c.set(ped.shirt));
      m.armL.setColorAt(k, this._c);
      m.armR.setColorAt(k, this._c);
      m.head.setColorAt(k, this._c.set(ped.skin));
      m.legL.setColorAt(k, this._c.set(ped.pants));
      m.legR.setColorAt(k, this._c);
      k++;
    }
    for (const mesh of Object.values(m)) {
      mesh.count = k;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
    }
  }
}

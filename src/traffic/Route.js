/**
 * Lane-level route planning on the city's road grid (right-hand traffic).
 *
 * Roads lie on `roadLines` along both axes. Each road has two lanes per
 * direction: inner (offset 2 m from the centerline) and outer (6 m).
 * A route is a polyline of points { x, z, s, v, stop } that is extended
 * leg by leg: straight to the stop line, then a maneuver through the
 * intersection (straight, right turn, or a left turn where it is the only
 * way to go, i.e. at the corners of the map).
 */
export const LANE_OFFSETS = [2, 6];
const STOP_BACK = 12; // stop line distance from intersection center (road half width + crosswalk)
const POINT_SPACING = 4;

/** Cross-axis coordinate of a lane centerline. */
export function laneCoord(axis, roadCoord, dir, lane) {
  const off = LANE_OFFSETS[lane];
  return axis === 'z' ? roadCoord - dir * off : roadCoord + dir * off;
}
const P = (axis, along, cross) => (axis === 'z' ? { x: cross, z: along } : { x: along, z: cross });

export class Route {
  /**
   * @param net { roadLines, grid, rand } road network description
   * @param start { axis, r, dir, lane, pos } where `r` indexes roadLines (the road's fixed coordinate)
   */
  constructor(net, start, cruise) {
    this.net = net;
    this.cruise = cruise;
    this.pts = [];
    this.state = { ...start };
    this.nextStopId = 1;
    this.laneChanges = []; // pending lane changes the driver may still cancel
    this.signalZones = []; // route ranges where the turn signal is on: { from, to, side }
    this.target = null; // { x, z } while chasing: junction choices head for it
    this.bus = null; // { halfLength } for buses: the route then includes stops at the bus stops of its road
    const p = P(start.axis, start.pos, laneCoord(start.axis, net.roadLines[start.r], start.dir, start.lane));
    this.push(p.x, p.z, cruise, null);
  }

  push(x, z, v, stop, seg = null) {
    const last = this.pts[this.pts.length - 1];
    const s = last ? last.s + Math.hypot(x - last.x, z - last.z) : 0;
    if (last && s - last.s < 0.05) {
      if (stop) last.stop = stop;
      return;
    }
    this.pts.push({ x, z, s, v, stop, seg });
  }

  get endS() {
    return this.pts[this.pts.length - 1].s;
  }

  /** Extend the route until it reaches `s` meters. */
  ensure(s) {
    let guard = 0;
    while (this.endS < s && guard++ < 6) this.appendLeg();
  }

  /** Drop points far behind `s`. */
  trim(s, keepIndex) {
    let n = 0;
    while (n < this.pts.length - 2 && this.pts[n + 1].s < s - 15 && n < keepIndex - 2) n++;
    if (n > 0) this.pts.splice(0, n);
    if (this.signalZones.length && this.signalZones[0].to < s - 20) this.signalZones.shift();
    return n;
  }

  /**
   * Abort a lane change that hasn't started: the route is cut back to the
   * point where it would begin and re-planned staying in the current lane.
   */
  cancelLaneChange(lc) {
    let i = this.pts.length - 1;
    while (i > 0 && this.pts[i].s > lc.startS + 0.01) i--;
    this.pts.length = i + 1;
    const p = this.pts[i];
    this.laneChanges = this.laneChanges.filter((o) => o.startS < lc.startS);
    this.signalZones = this.signalZones.filter((z) => z.from < lc.startS - 8.5);
    this.state = { axis: lc.axis, r: lc.r, dir: lc.dir, lane: lc.fromLane, pos: lc.axis === 'z' ? p.z : p.x };
    this.appendLeg(true);
  }

  /**
   * Swerve into the adjacent same-direction lane right away (to pass a
   * stationary obstacle). Only on a straight stretch with room before the
   * next intersection, where going straight on is possible.
   */
  overtake(sNow) {
    const { roadLines: L, grid } = this.net;
    let i = this.pts.length - 1;
    while (i > 0 && this.pts[i].s > sNow + 2) i--;
    const p = this.pts[i];
    if (!p.seg) return false;
    const { axis, r, dir } = p.seg;
    const cross = axis === 'z' ? p.x : p.z;
    const along = axis === 'z' ? p.z : p.x;
    let lane = -1;
    for (const l of [0, 1]) if (Math.abs(cross - laneCoord(axis, L[r], dir, l)) < 0.5) lane = l;
    if (lane < 0) return false; // already mid lane change
    let k = -1;
    if (dir > 0) {
      for (let j = 0; j < L.length; j++) if (L[j] > along + 0.5) { k = j; break; }
    } else {
      for (let j = L.length - 1; j >= 0; j--) if (L[j] < along - 0.5) { k = j; break; }
    }
    if (k < 0 || k + dir < 0 || k + dir > grid) return false;
    if ((L[k] - dir * STOP_BACK - along) * dir < 30) return false;
    this.pts.length = i + 1;
    this.laneChanges = this.laneChanges.filter((o) => o.startS < p.s);
    this.state = { axis, r, dir, lane, pos: along };
    this.appendLeg(true, 1 - lane);
    return true;
  }

  /**
   * While chasing: throw away what is planned beyond a point just ahead of `sNow` and plan again,
   * so the next junction is chosen with the target's current position. Only on a straight stretch
   * with room before the next stop line.
   */
  replan(sNow, lookahead = 8) {
    const { roadLines: L } = this.net;
    let i = this.pts.length - 1;
    while (i > 0 && this.pts[i].s > sNow + lookahead) i--;
    const p = this.pts[i];
    if (!p.seg) return false;
    const { axis, r, dir } = p.seg;
    const cross = axis === 'z' ? p.x : p.z;
    const along = axis === 'z' ? p.z : p.x;
    let lane = -1;
    for (const l of [0, 1]) if (Math.abs(cross - laneCoord(axis, L[r], dir, l)) < 0.5) lane = l;
    if (lane < 0) return false; // changing lanes right now
    // Must still be a stretch of straight road ahead of us (not already past the stop line).
    for (let j = i + 1; j < this.pts.length; j++) if (this.pts[j].stop && this.pts[j].s - p.s < 14) return false;
    for (let j = i; j < this.pts.length; j++) if (this.pts[j].stop?.type === 'bus') return false;
    this.pts.length = i + 1;
    this.laneChanges = this.laneChanges.filter((o) => o.startS < p.s);
    this.signalZones = this.signalZones.filter((z) => z.from < p.s);
    this.state = { axis, r, dir, lane, pos: along };
    // Is there still an intersection ahead to plan towards?
    this.appendLeg();
    return true;
  }

  /** Put a bus-stop marker into the straight run just laid out (the front of the bus halts at it). */
  insertBusStop(bs, axis, dir) {
    const target = bs.along + dir * (this.bus.halfLength + 2.2);
    const coord = (p) => (axis === 'z' ? p.z : p.x);
    for (let i = this.pts.length - 1; i > 0; i--) {
      const a = this.pts[i - 1], b = this.pts[i];
      if ((coord(a) - target) * dir <= 0 && (coord(b) - target) * dir >= 0 && b.seg) {
        const t = (target - coord(a)) / ((coord(b) - coord(a)) || 1);
        const pt = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, s: a.s + (b.s - a.s) * t, v: this.cruise, stop: null, seg: b.seg };
        if (pt.s - a.s < 0.3 || b.s - pt.s < 0.3) { (pt.s - a.s < 0.3 ? a : b).stop = { id: this.nextStopId++, type: 'bus', dwell: 6 + this.net.rand() * 5, bs }; return; }
        pt.stop = { id: this.nextStopId++, type: 'bus', dwell: 6 + this.net.rand() * 5, bs };
        this.pts.splice(i, 0, pt);
        return;
      }
    }
  }

  appendLeg(noLaneChange = false, forceLane = null) {
    const { roadLines: L, grid, rand } = this.net;
    const st = this.state;
    const { axis, r, dir, lane } = st;
    const cr = L[r];

    // Next intersection in the direction of travel.
    let k = -1;
    if (dir > 0) {
      for (let i = 0; i < L.length; i++) if (L[i] > st.pos + 0.5) { k = i; break; }
    } else {
      for (let i = L.length - 1; i >= 0; i--) if (L[i] < st.pos - 0.5) { k = i; break; }
    }
    if (k < 0) throw new Error('route ran off the road network');
    const ck = L[k];
    const stopAlong = ck - dir * STOP_BACK;

    // ---- Choose the maneuver first: it decides which lane we must be in ----
    const inRange = (i) => i >= 0 && i <= grid;
    const straightOK = inRange(k + dir);
    // Heading h (in x,z); right of h is (-hz, hx).
    const h = axis === 'z' ? [0, dir] : [dir, 0];
    const right = [-h[1], h[0]];
    const newAxis = axis === 'z' ? 'x' : 'z';
    const rightDir = newAxis === 'x' ? right[0] : right[1];
    const leftDir = -rightDir;
    const rightOK = inRange(r + rightDir);
    const leftOK = inRange(r + leftDir);

    const signalizedK = k > 0 && k < grid && r > 0 && r < grid;
    let move;
    if (straightOK && rightOK && leftOK && signalizedK) {
      // Real left turns at signalised intersections (they yield to oncoming traffic).
      const u = rand();
      move = u < 0.2 ? 'right' : u < 0.4 ? 'left' : 'straight';
    } else if (straightOK && rightOK) move = rand() < 0.3 ? 'right' : 'straight';
    else if (straightOK) move = 'straight';
    else if (rightOK) move = 'right';
    else if (leftOK) move = 'left';
    else throw new Error('dead end');
    // Chasing: pick the way out of this junction that brings us closest to the target.
    if (this.target && forceLane === null) {
      const cand = [];
      const at = (a, c) => (axis === 'z' ? { x: c, z: a } : { x: a, z: c });
      if (straightOK) cand.push(['straight', at(ck + dir * 60, cr - dir * 0)]);
      const turnPoint = (nd) => (newAxis === 'x' ? { x: ck + nd * 0, z: 0 } : { x: 0, z: 0 });
      const tp = (nd) => (newAxis === 'x' ? { x: cr + nd * 60, z: ck } : { x: ck, z: cr + nd * 60 });
      if (rightOK) cand.push(['right', tp(rightDir)]);
      if (leftOK) cand.push(['left', tp(leftDir)]);
      let best = null, bd = Infinity;
      for (const [m, pt] of cand) {
        // slightly prefer straight on (ties, small gains) and discourage left turns off a stop line
        const d = Math.hypot(pt.x - this.target.x, pt.z - this.target.z) + (m === 'straight' ? -8 : m === 'left' ? 4 : 0);
        if (d < bd) { bd = d; best = m; }
      }
      if (best) move = best;
    }
    // A re-plan after a cancelled lane change keeps the current lane, so an
    // optional turn that would need the other lane becomes "straight".
    if (noLaneChange && straightOK && ((move === 'right' && lane !== 1) || (move === 'left' && lane !== 0))) move = 'straight';
    if (forceLane !== null) move = 'straight';

    // Lane discipline: right turns from the outer lane, left turns (only at
    // map corners) from the inner lane. Straight on: occasional lane change.
    const runLen = (stopAlong - st.pos) * dir;
    // Buses: a bus stop on this stretch (outer lane, same direction) that is far enough from both ends.
    let busStop = null;
    if (this.bus && forceLane === null && move !== 'left' && this.net.busStops && !(noLaneChange && lane !== 1)) {
      const reach = lane === 1 ? 14 : 45; // a lane change needs room first
      const frontAlong = (b) => b.along + dir * (this.bus.halfLength + 2.2);
      busStop = this.net.busStops.find((b) => b.axis === axis && b.r === r && b.dir === dir
        && (b.along - st.pos) * dir > reach && (stopAlong - frontAlong(b)) * dir > 24) || null;
    }
    let endLane = lane;
    if (forceLane !== null) endLane = forceLane;
    else if (move === 'right') endLane = 1;
    else if (move === 'left') endLane = 0;
    else if (busStop) endLane = 1;
    else if (!noLaneChange && runLen > 45 && rand() < (lane === 0 ? 0.3 : 0.2)) endLane = 1 - lane;

    // Straight run to the stop line (with the lane change in its middle part).
    const startCross = laneCoord(axis, cr, dir, lane);
    const endCross = laneCoord(axis, cr, dir, endLane);
    const n = Math.max(1, Math.round(runLen / POINT_SPACING));
    let lcStart = runLen > 30 ? 0.25 : 0.05, lcEnd = runLen > 30 ? 0.75 : 0.85;
    if (forceLane !== null) {
      lcStart = 0;
      lcEnd = Math.min(1, 14 / runLen); // tight swerve: used to pull around a blockage
    }
    if (busStop && endLane !== lane) {
      lcStart = 0.05;
      lcEnd = Math.min(0.6, 28 / runLen);
    }
    if (endLane !== lane) {
      // Signal side of the lane change (right of travel is -dir on x for z roads, +dir on z for x roads).
      const shift = endCross - startCross;
      const side = (axis === 'z' ? -dir * shift : dir * shift) > 0 ? 'right' : 'left';
      const from = this.endS + runLen * lcStart;
      this.signalZones.push({ from: from - 8, to: from + runLen * (lcEnd - lcStart) + 3, side });
    }
    if (endLane !== lane && forceLane === null) {
      this.laneChanges.push({
        startS: this.endS + runLen * lcStart, axis, r, dir, fromLane: lane, toCross: endCross,
        decided: false, mandatory: move !== 'straight' && !straightOK,
      });
    }
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      let u = Math.min(1, Math.max(0, (t - lcStart) / (lcEnd - lcStart)));
      u = u * u * (3 - 2 * u);
      const p = P(axis, st.pos + dir * runLen * t, startCross + (endCross - startCross) * u);
      this.push(p.x, p.z, this.cruise, null, { axis, r, dir });
    }
    if (busStop) this.insertBusStop(busStop, axis, dir);

    const signalized = signalizedK;
    const tJunctionMerge = !signalized && move !== 'straight' && !straightOK && rightOK && leftOK;
    let stop = null;
    if (signalized) {
      stop = { id: this.nextStopId++, type: 'signal', axis: axis === 'z' ? 'ns' : 'ew', center: P(axis, ck, cr) };
      // A left turn on green must give way to oncoming traffic.
      if (move === 'left') stop.left = { axis, cr, dir, ck };
    }

    if (move === 'straight') {
      const last = this.pts[this.pts.length - 1];
      last.stop = stop;
      const exitAlong = ck + dir * STOP_BACK;
      const cross = laneCoord(axis, cr, dir, endLane);
      const m = Math.round((exitAlong - stopAlong) * dir / POINT_SPACING);
      for (let i = 1; i <= m; i++) {
        const p = P(axis, stopAlong + (exitAlong - stopAlong) * (i / m), cross);
        this.push(p.x, p.z, this.cruise, null);
      }
      this.state = { axis, r, dir, lane: endLane, pos: exitAlong };
      return;
    }

    const newDir = move === 'right' ? rightDir : leftDir;
    const exitLane = 0;
    const newCross = laneCoord(newAxis, ck, newDir, exitLane);
    if (tJunctionMerge) {
      stop = { id: this.nextStopId++, type: 'yield', axis: newAxis, roadCoord: ck, dir: newDir, at: cr };
    }
    const last = this.pts[this.pts.length - 1];
    last.stop = stop;
    // Quadratic Bezier from the entry point to the exit point, control point at
    // the crossing of the two lane centerlines.
    const p0 = P(axis, stopAlong, endCross);
    const c = P(axis, newCross, endCross);
    const p2 = P(newAxis, cr + newDir * STOP_BACK, newCross);
    const turnV = this.target ? (move === 'right' ? 7.5 : 8.5) : (move === 'right' ? 5.5 : 7);
    const steps = 9;
    const turnStart = this.endS;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, d = t * t;
      this.push(a * p0.x + b * c.x + d * p2.x, a * p0.z + b * c.z + d * p2.z, i < steps ? turnV : this.cruise, null);
    }
    this.signalZones.push({ from: turnStart - Math.min(runLen, 30), to: this.endS, side: move });
    this.state = { axis: newAxis, r: k, dir: newDir, lane: exitLane, pos: cr + newDir * STOP_BACK };
  }
}

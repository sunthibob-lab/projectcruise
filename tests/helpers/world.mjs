// Shared headless city for the traffic tests: road surface, sidewalk slabs with lay-by
// notches, building blocks, signals and parked cars (same layout as the real city).
import * as THREE from 'three';
import { PhysicsWorld, SURFACES } from '../../src/physics/PhysicsWorld.js';
import { ROAD, BLOCK, PITCH, GRID, SIDEWALK, CURB } from '../../src/world/City.js';
import { TrafficLights } from '../../src/world/TrafficLights.js';
import { computeBusStops, RoadProps } from '../../src/world/RoadProps.js';
import { computeLayBys, slabPieces, ParkedCars } from '../../src/world/Parking.js';

export async function createCity({ parked = true } = {}) {
  const physics = await PhysicsWorld.create();
  const half = (GRID * PITCH) / 2;
  const roadLines = [];
  for (let i = 0; i <= GRID; i++) roadLines.push(i * PITCH - half);
  physics.addStaticBox(0, -1, 0, half + 200, 1, half + 200, SURFACES.asphalt);
  const bays = computeLayBys(roadLines, ROAD, BLOCK, GRID);
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      const cx = roadLines[i] + ROAD / 2 + BLOCK / 2, cz = roadLines[j] + ROAD / 2 + BLOCK / 2;
      for (const pc of slabPieces(i, j, bays, roadLines, ROAD, BLOCK)) physics.addStaticBox(pc.cx, CURB / 2 - 0.5, pc.cz, pc.sx / 2, 0.5 + CURB / 2, pc.sz / 2, SURFACES.concrete);
      const inner = BLOCK / 2 - SIDEWALK - 1;
      physics.addStaticBox(cx, 10, cz, inner, 10, inner, SURFACES.concrete);
    }
  }
  const scene = new THREE.Scene();
  const signals = new TrafficLights(scene, physics, roadLines, ROAD);
  const parkedCars = parked ? new ParkedCars(scene, physics, bays) : null;
  const busStops = computeBusStops(roadLines, ROAD);
  const props = new RoadProps(scene, physics, roadLines, ROAD, CURB, half);
  return { physics, roadLines, half, signals, scene, bays, parkedCars, busStops, props, net: { roadLines, grid: GRID, busStops } };
}

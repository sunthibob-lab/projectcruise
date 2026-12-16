import { SEDAN, VAN } from '../vehicle/VehicleConfig.js';

/**
 * Traffic vehicle types: physics tuning, drawing style and driving character.
 * All of them are the same Vehicle physics model as the player's cars, scaled
 * from the sedan so springs, dampers, brakes and tires stay balanced per mass.
 */
const derive = (base, over) => ({ ...base, ...over, tire: { ...base.tire, ...(over.tire || {}) } });

/** Scale mass-dependent chassis values from the sedan to a new mass / wheel radius. */
function heavy(base, mass, wheelRadius, over) {
  const r = mass / base.mass;
  const rr = wheelRadius / base.wheelRadius;
  const k = (arr) => arr.map((x) => x * r);
  return derive(base, {
    mass,
    wheelRadius,
    springRate: k(base.springRate),
    damperBump: k(base.damperBump),
    damperRebound: k(base.damperRebound),
    maxDamperForce: base.maxDamperForce * r,
    bumpStopRate: base.bumpStopRate * r,
    antiRollFront: base.antiRollFront * r,
    antiRollRear: base.antiRollRear * r,
    brakeTorqueFront: base.brakeTorqueFront * r * rr,
    brakeTorqueRear: base.brakeTorqueRear * r * rr,
    handbrakeTorque: base.handbrakeTorque * r * rr,
    wheelMass: base.wheelMass * Math.min(r, 3),
    wheelInertia: base.wheelInertia * Math.min(r, 3) * rr * rr,
    lsdLockTorque: base.lsdLockTorque * r,
    ...over,
  });
}
const scaleCurve = (curve, k) => curve.map(([rpm, t]) => [rpm, t * k]);

export const SUV_T = heavy(SEDAN, 1900, 0.37, {
  name: 'City SUV',
  chassisHalfExtents: [0.96, 0.5, 2.3],
  chassisOffset: [0, 0.28, 0],
  centerOfMass: [0, 0.0, 0.05],
  wheelWidth: 0.26,
  wheelMounts: [[-0.84, -0.05, -1.42], [0.84, -0.05, -1.42], [-0.84, -0.05, 1.4], [0.84, -0.05, 1.4]],
  wheelBase: 2.82,
  trackWidth: 1.68,
  drive: 'AWD',
  torqueCurve: scaleCurve(SEDAN.torqueCurve, 1.45),
  dragCoefficient: 0.55,
  finalDrive: 3.9,
});

export const PICKUP_T = heavy(SEDAN, 2100, 0.38, {
  name: 'Pickup truck',
  chassisHalfExtents: [0.98, 0.5, 2.65],
  chassisOffset: [0, 0.28, 0],
  centerOfMass: [0, 0.05, 0.15],
  wheelWidth: 0.27,
  wheelMounts: [[-0.85, -0.05, -1.65], [0.85, -0.05, -1.65], [-0.85, -0.05, 1.62], [0.85, -0.05, 1.62]],
  wheelBase: 3.27,
  trackWidth: 1.7,
  drive: 'RWD',
  torqueCurve: scaleCurve(SEDAN.torqueCurve, 1.6),
  dragCoefficient: 0.6,
  finalDrive: 4.0,
  rearGripScale: 1.0,
});

export const SPORTS_T = derive(SEDAN, {
  name: 'Sports car',
  mass: 1380,
  chassisHalfExtents: [0.95, 0.3, 2.08],
  chassisOffset: [0, 0.1, 0],
  centerOfMass: [0, -0.14, 0.05],
  wheelRadius: 0.33,
  wheelMounts: [[-0.82, -0.05, -1.3], [0.82, -0.05, -1.3], [-0.82, -0.05, 1.28], [0.82, -0.05, 1.28]],
  wheelBase: 2.58,
  springRate: [42000, 42000, 40000, 40000],
  damperBump: [3000, 3000, 2800, 2800],
  damperRebound: [4000, 4000, 3800, 3800],
  antiRollFront: 12000,
  antiRollRear: 6000,
  tire: { mu: 1.08 },
  drive: 'RWD',
  torqueCurve: scaleCurve(SEDAN.torqueCurve, 1.7),
  autoUpshiftRpm: 6000,
  dragCoefficient: 0.36,
});

export const POLICE_T = heavy(SEDAN, 1700, 0.35, {
  name: 'Police car',
  chassisHalfExtents: [0.94, 0.38, 2.22],
  chassisOffset: [0, 0.18, 0],
  wheelMounts: [[-0.82, -0.05, -1.36], [0.82, -0.05, -1.36], [-0.82, -0.05, 1.34], [0.82, -0.05, 1.34]],
  wheelBase: 2.7,
  drive: 'RWD',
  torqueCurve: scaleCurve(SEDAN.torqueCurve, 1.5),
  autoUpshiftRpm: 5800,
  tire: { mu: 1.02 },
});

export const BUS_T = heavy(SEDAN, 8500, 0.5, {
  name: 'City bus',
  chassisHalfExtents: [1.3, 1.3, 4.8],
  chassisOffset: [0, 0.95, 0],
  centerOfMass: [0, 0.15, 0.35],
  wheelWidth: 0.32,
  wheelMounts: [[-1.12, -0.1, -3.3], [1.12, -0.1, -3.3], [-1.12, -0.1, 2.5], [1.12, -0.1, 2.5]],
  suspensionRestLength: 0.4,
  suspensionMaxCompression: 0.3,
  wheelBase: 5.8,
  trackWidth: 2.24,
  maxSteerAngle: 0.78,
  steerSpeed: 1.6,
  steerSpeedHighSpeed: 0.8,
  inertiaScale: [1.4, 1.5, 1.3],
  drive: 'RWD',
  idleRpm: 700,
  redlineRpm: 4500,
  limiterRpm: 4800,
  torqueCurve: [[0, 900], [700, 1000], [1200, 1100], [2000, 1150], [3000, 1100], [4000, 900], [4800, 650]],
  gearRatios: [5.2, 3.1, 1.9, 1.3, 1.0],
  finalDrive: 4.8,
  autoUpshiftRpm: 3500,
  autoDownshiftRpm: 1500,
  clutchEngageRpm: 1100,
  engineInertia: 1.2,
  engineBrakeTorque: 220,
  engineFriction: 60,
  dragCoefficient: 1.4,
  tire: { mu: 0.95 },
  rearGripScale: 1.0,
});
// A bus's springs are set so the static compression matches the sedan's (~10 cm).
BUS_T.springRate = BUS_T.springRate.map((x) => x * 0.95);

export { SEDAN as SEDAN_T, VAN as VAN_T };

const PAINT_COMMON = [0xe9ecef, 0x22262b, 0x8a9199, 0x2f5d9e, 0xb7322c, 0x3f7f4f, 0xd9b44a, 0x5a3f7a, 0xc96a2b, 0x6fa8c8, 0xf2f2ea];

/**
 * Driving character per type: cruise speed range (m/s), IDM acceleration and
 * comfortable braking, and the mix of driver personalities.
 */
export const TYPES = {
  sedan: { cfg: SEDAN, weight: 0.3, cruise: [11.5, 13.5], accel: 2.0, brake: 2.6, paints: PAINT_COMMON, mix: { cautious: 0.3, normal: 0.5, aggressive: 0.2 } },
  suv: { cfg: SUV_T, weight: 0.17, cruise: [11.5, 14], accel: 2.0, brake: 2.6, paints: PAINT_COMMON, mix: { cautious: 0.3, normal: 0.55, aggressive: 0.15 } },
  pickup: { cfg: PICKUP_T, weight: 0.13, cruise: [11.5, 14], accel: 1.9, brake: 2.5, paints: [0xb7322c, 0x22262b, 0xe9ecef, 0x3f7f4f, 0x8a9199, 0xd9b44a, 0x2f5d9e], mix: { cautious: 0.25, normal: 0.5, aggressive: 0.25 } },
  sports: { cfg: SPORTS_T, weight: 0.09, cruise: [13.5, 16.5], accel: 3.0, brake: 3.4, paints: [0xd8342c, 0xffd23d, 0x2f8dff, 0xff7a1a, 0xf2f2ea, 0x22262b, 0x7ddc5a], mix: { cautious: 0.05, normal: 0.35, aggressive: 0.6 } },
  van: { cfg: VAN, weight: 0.14, cruise: [10.5, 12.5], accel: 1.6, brake: 2.4, paints: [0xf2f2ea, 0xe9ecef, 0xd9b44a, 0x2f5d9e, 0xb7322c, 0x8a9199], mix: { cautious: 0.4, normal: 0.5, aggressive: 0.1 } },
  bus: { cfg: BUS_T, weight: 0.08, cruise: [9.5, 10.5], accel: 0.9, brake: 2.0, paints: [0xe8a21a, 0x2f8dff, 0x3f9f5a, 0xc0392b], mix: { cautious: 0.6, normal: 0.4, aggressive: 0 } },
  police: { cfg: POLICE_T, weight: 0.07, cruise: [12.5, 14.5], accel: 2.4, brake: 3.0, paints: [0x1c2230], mix: { cautious: 0, normal: 1, aggressive: 0 } },
};
// Measured full-throttle acceleration (m/s^2, 0-13 m/s): the AI maps desired acceleration to throttle with it.
const FULL_ACCEL = { sedan: 3.3, suv: 3.5, pickup: 3.5, sports: 5.4, van: 3.25, bus: 2.9, police: 3.9 };
for (const [k, a] of Object.entries(FULL_ACCEL)) TYPES[k].fullAccel = a;
/** Most of a rare type allowed at once (scaled for small densities). */
export const MAX_SHARE = { bus: 0.1, police: 0.08, sports: 0.16 };

/** Driver personalities: scale the IDM parameters and behaviours. */
export const PERSONALITIES = {
  cautious: { label: 'cautious', speed: 0.86, headway: 1.75, gap: 3.2, accel: 0.8, brake: 0.9, laneChange: 0.5, patience: 1.4, honk: 1.4, yellow: 0.7 },
  normal: { label: 'normal', speed: 1.0, headway: 1.3, gap: 2.5, accel: 1.0, brake: 1.0, laneChange: 1.0, patience: 1.0, honk: 1.0, yellow: 1.0 },
  aggressive: { label: 'aggressive', speed: 1.18, headway: 0.95, gap: 2.0, accel: 1.35, brake: 1.25, laneChange: 2.0, patience: 0.6, honk: 0.6, yellow: 1.4 },
};

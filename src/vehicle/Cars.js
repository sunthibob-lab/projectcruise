import { SPORT_COUPE } from './VehicleConfig.js';

/**
 * The player's garage: five cars, each a complete physics configuration
 * (same Vehicle model as everything else), a body design for CarVisual,
 * an engine sound profile and a nitro setup.
 *
 * Top speeds are enforced the way real cars do it: gearing that tops out a
 * little above the target, plus an electronic limiter at the target.
 * Acceleration, grip and braking come from torque curves, mass, tires and
 * brakes, and are measured by `npm run bench:cars` (see car-stats.json).
 */

const RPM_PER_RADS = 60 / (2 * Math.PI);

const derive = (base, over) => ({
  ...base,
  ...over,
  tire: { ...base.tire, ...(over.tire || {}) },
});

/** Final drive so that top gear hits the limiter at `headroom` x the target speed. */
function finalDriveFor(cfg, headroom = 1.1) {
  const v = (cfg.topSpeedKmh / 3.6) * headroom;
  const topRatio = cfg.gearRatios[cfg.gearRatios.length - 1];
  return (cfg.limiterRpm / RPM_PER_RADS) * cfg.wheelRadius / (v * topRatio);
}

/** Height of the body origin above flat ground with the car at rest. */
export function restHeight(cfg) {
  const load = (cfg.mass * 9.81) / 4;
  const comp = Math.min(cfg.suspensionMaxCompression, load / cfg.springRate[0]);
  return -(cfg.wheelMounts[0][1] - (cfg.suspensionRestLength - comp) - cfg.wheelRadius);
}

function car(base, over) {
  const cfg = derive(base, over);
  cfg.finalDrive = finalDriveFor(cfg);
  cfg.autoUpshiftRpm = cfg.redlineRpm - 300;
  return cfg;
}

// ---------------------------------------------------------------------------
// 1. Starter Coupe: modest FWD four-cylinder, softish, forgiving.
// ---------------------------------------------------------------------------
const STARTER = car(SPORT_COUPE, {
  id: 'starter',
  toughness: 1,
  name: 'Starter Coupe',
  tagline: 'Balanced, forgiving front-drive coupe',
  mass: 1260,
  drive: 'FWD',
  topSpeedKmh: 160,
  idleRpm: 850,
  redlineRpm: 6500,
  limiterRpm: 6700,
  torqueCurve: [[0, 135], [1000, 168], [2000, 192], [3000, 208], [4000, 215], [4800, 212], [5600, 200], [6400, 178], [7000, 145]],
  gearRatios: [3.45, 1.95, 1.36, 1.03, 0.81],
  springRate: [33000, 33000, 30000, 30000],
  damperBump: [2400, 2400, 2200, 2200],
  damperRebound: [3300, 3300, 3100, 3100],
  antiRollFront: 9000,
  antiRollRear: 5500,
  tire: { mu: 1.0 },
  frontGripScale: 1.0,
  rearGripScale: 1.1,
  steerLatAccelTarget: 10.5,
  lsdLockTorque: 40,
  brakeTorqueFront: 2100,
  brakeTorqueRear: 1150,
  dragCoefficient: 0.4,
  downforceCoefficient: 0.1,
  boost: { torque: 1.55, duration: 4.5, rechargeTime: 15 },
  sound: { cylinders: 4, tone: 0.9, gain: 1, sub: 0.45, bright: 0.06 },
  colors: [0xd8342c, 0x2f7fe0, 0xf2c230, 0x2bb673, 0xeef0f2, 0x2a2d34],
  design: 'coupe',
});

// ---------------------------------------------------------------------------
// 2. Street Racer: light, high-revving turbo four, sharp RWD chassis.
// ---------------------------------------------------------------------------
const STREET = car(SPORT_COUPE, {
  id: 'street',
  toughness: 0.9,
  name: 'Street Racer',
  tagline: 'Light, high-revving tuner with a sharp front end',
  mass: 1120,
  centerOfMass: [0, -0.2, 0.08],
  chassisHalfExtents: [0.91, 0.33, 2.08],
  chassisOffset: [0, 0.1, 0.02],
  wheelRadius: 0.33,
  wheelWidth: 0.25,
  wheelMounts: [[-0.8, -0.02, -1.28], [0.8, -0.02, -1.28], [-0.8, -0.02, 1.28], [0.8, -0.02, 1.28]],
  wheelBase: 2.56,
  trackWidth: 1.6,
  suspensionRestLength: 0.26,
  suspensionMaxCompression: 0.2,
  springRate: [42000, 42000, 39000, 39000],
  damperBump: [2900, 2900, 2600, 2600],
  damperRebound: [3900, 3900, 3600, 3600],
  antiRollFront: 11000,
  antiRollRear: 6000,
  drive: 'RWD',
  topSpeedKmh: 220,
  idleRpm: 950,
  redlineRpm: 8000,
  limiterRpm: 8300,
  torqueCurve: [[0, 150], [1000, 175], [2000, 220], [3000, 285], [4000, 300], [5000, 300], [6000, 295], [7000, 270], [8000, 225], [8600, 170]],
  gearRatios: [3.2, 2.15, 1.6, 1.27, 1.03, 0.85],
  shiftTime: 0.12,
  tire: { mu: 1.13, peakSlipAngle: 0.14 },
  frontGripScale: 1.0,
  rearGripScale: 1.06,
  steerSpeed: 3.6,
  steerSpeedHighSpeed: 1.3,
  steerLatAccelTarget: 12.5,
  lsdLockTorque: 190,
  brakeTorqueFront: 2400,
  brakeTorqueRear: 1350,
  dragCoefficient: 0.38,
  downforceCoefficient: 0.45,
  boost: { torque: 1.65, duration: 4.0, rechargeTime: 14 },
  sound: { cylinders: 4, tone: 1.25, gain: 0.95, sub: 0.3, bright: 0.12 },
  colors: [0x1fb6d6, 0xff7a1a, 0xb6e62e, 0x8e44ff, 0xf4f4f4, 0x16181d],
  design: 'street',
});

// ---------------------------------------------------------------------------
// 3. Muscle Car: big V8, heavy, lots of torque for the rear tires to manage.
// ---------------------------------------------------------------------------
const MUSCLE = car(SPORT_COUPE, {
  id: 'muscle',
  toughness: 1.15,
  name: 'Muscle Car',
  tagline: 'Huge V8 torque, heavy nose, loose rear',
  mass: 1680,
  centerOfMass: [0, -0.1, 0.2],
  inertiaScale: [1.3, 1.6, 1.15],
  chassisHalfExtents: [0.95, 0.34, 2.43],
  chassisOffset: [0, 0.14, 0],
  wheelRadius: 0.35,
  wheelWidth: 0.27,
  wheelMounts: [[-0.84, -0.05, -1.48], [0.84, -0.05, -1.48], [-0.84, -0.05, 1.42], [0.84, -0.05, 1.42]],
  wheelBase: 2.9,
  trackWidth: 1.68,
  suspensionRestLength: 0.3,
  suspensionMaxCompression: 0.24,
  springRate: [36000, 36000, 31000, 31000],
  damperBump: [2700, 2700, 2400, 2400],
  damperRebound: [3600, 3600, 3300, 3300],
  antiRollFront: 13000,
  antiRollRear: 4500,
  drive: 'RWD',
  topSpeedKmh: 200,
  idleRpm: 750,
  redlineRpm: 6200,
  limiterRpm: 6450,
  torqueCurve: [[0, 330], [1000, 420], [2000, 500], [3000, 545], [4000, 560], [4800, 550], [5600, 510], [6200, 460], [6800, 380]],
  engineInertia: 0.32,
  engineBrakeTorque: 80,
  gearRatios: [2.75, 1.58, 1.18, 0.95, 0.8],
  shiftTime: 0.2,
  tire: { mu: 1.08, peakSlipAngle: 0.16, shapeC: 1.45 },
  // Fat rear tires for traction, but a heavy nose: understeer on entry,
  // and 560 Nm can still overpower the rear on exit.
  frontGripScale: 0.92,
  rearGripScale: 1.12,
  steerSpeed: 2.8,
  steerSpeedHighSpeed: 0.95,
  steerLatAccelTarget: 10,
  lsdLockTorque: 260,
  brakeTorqueFront: 2200,
  brakeTorqueRear: 1150,
  handbrakeTorque: 3600,
  dragCoefficient: 0.45,
  downforceCoefficient: 0.08,
  boost: { torque: 1.45, duration: 5.0, rechargeTime: 17 },
  sound: { cylinders: 8, tone: 0.75, gain: 1.15, sub: 0.7, bright: 0.04, rumble: 0.35 },
  colors: [0xff8a00, 0x1c3f94, 0x2b2b2b, 0xc8102e, 0x2e7d32, 0xe8e2d0],
  design: 'muscle',
});

// ---------------------------------------------------------------------------
// 4. Supercar: mid-engine AWD V10, big tires, downforce, carbon brakes.
// ---------------------------------------------------------------------------
const SUPER = car(SPORT_COUPE, {
  id: 'super',
  toughness: 0.85,
  engineLayout: 'mid',
  name: 'Supercar',
  tagline: 'Mid-engine AWD missile with downforce and carbon brakes',
  mass: 1450,
  centerOfMass: [0, -0.26, 0.22],
  inertiaScale: [1.2, 1.35, 1.05],
  chassisHalfExtents: [0.98, 0.3, 2.28],
  chassisOffset: [0, -0.08, 0],
  wheelRadius: 0.34,
  wheelWidth: 0.29,
  wheelMounts: [[-0.87, -0.08, -1.38], [0.87, -0.08, -1.38], [-0.87, -0.08, 1.32], [0.87, -0.08, 1.32]],
  wheelBase: 2.7,
  trackWidth: 1.74,
  suspensionRestLength: 0.24,
  suspensionMaxCompression: 0.17,
  springRate: [60000, 60000, 64000, 64000],
  damperBump: [3600, 3600, 3800, 3800],
  damperRebound: [4800, 4800, 5000, 5000],
  maxDamperForce: 18000,
  antiRollFront: 15000,
  antiRollRear: 9000,
  drive: 'AWD',
  topSpeedKmh: 290,
  idleRpm: 1000,
  redlineRpm: 8500,
  limiterRpm: 8700,
  torqueCurve: [[0, 300], [1000, 360], [2000, 430], [3000, 510], [4000, 570], [5000, 600], [6000, 610], [7000, 590], [8000, 540], [8800, 450]],
  engineInertia: 0.2,
  gearRatios: [3.1, 2.2, 1.68, 1.35, 1.12, 0.95, 0.8],
  shiftTime: 0.08,
  tire: { mu: 1.24, peakSlipAngle: 0.13, loadSensitivity: 0.06 },
  frontGripScale: 1.0,
  rearGripScale: 1.07,
  steerSpeed: 3.8,
  steerSpeedHighSpeed: 1.35,
  steerLatAccelTarget: 14,
  lsdLockTorque: 220,
  brakeTorqueFront: 3600,
  brakeTorqueRear: 2300,
  dragCoefficient: 0.36,
  downforceCoefficient: 1.1,
  boost: { torque: 1.5, duration: 3.6, rechargeTime: 15 },
  sound: { cylinders: 10, tone: 1.35, gain: 1.05, sub: 0.25, bright: 0.16 },
  colors: [0xffd200, 0xe0201b, 0x13a36b, 0x3a7bff, 0xf5f5f5, 0x101114],
  design: 'super',
});

// ---------------------------------------------------------------------------
// 5. Off-Road SUV: tall AWD wagon, long-travel suspension, all-terrain tires.
// ---------------------------------------------------------------------------
const SUV = car(SPORT_COUPE, {
  id: 'suv',
  toughness: 1.3,
  name: 'Off-Road SUV',
  tagline: 'Long-travel suspension and all-terrain grip',
  mass: 1980,
  centerOfMass: [0, -0.02, 0.05],
  inertiaScale: [1.3, 1.45, 1.2],
  chassisHalfExtents: [0.98, 0.52, 2.34],
  chassisOffset: [0, 0.32, 0.05],
  wheelRadius: 0.4,
  wheelWidth: 0.29,
  wheelInertia: 1.9,
  wheelMounts: [[-0.86, -0.02, -1.42], [0.86, -0.02, -1.42], [-0.86, -0.02, 1.4], [0.86, -0.02, 1.4]],
  wheelBase: 2.82,
  trackWidth: 1.72,
  suspensionRestLength: 0.42,
  suspensionMaxCompression: 0.3,
  springRate: [48000, 48000, 52000, 52000],
  damperBump: [3400, 3400, 3600, 3600],
  damperRebound: [4600, 4600, 4800, 4800],
  maxDamperForce: 17000,
  bumpStopRate: 200000,
  antiRollFront: 26000,
  antiRollRear: 14000,
  tireForceLift: 0.35,
  drive: 'AWD',
  topSpeedKmh: 175,
  idleRpm: 750,
  redlineRpm: 6000,
  limiterRpm: 6250,
  torqueCurve: [[0, 195], [1000, 245], [2000, 295], [3000, 315], [4000, 310], [5000, 285], [5800, 250], [6500, 195]],
  engineInertia: 0.3,
  gearRatios: [3.9, 2.4, 1.6, 1.2, 0.95, 0.78],
  shiftTime: 0.2,
  tire: {
    mu: 0.97,
    peakSlipAngle: 0.17,
    shapeC: 1.35,
    // All-terrain tread: much better bite on loose and soft ground.
    surfaceGrip: { grass: 1.45, dirt: 1.32 },
    surfaceRolling: { grass: 0.55, dirt: 0.65 },
    rollingResistance: 0.016,
  },
  frontGripScale: 1.0,
  rearGripScale: 1.06,
  maxSteerAngle: 0.6,
  steerSpeed: 2.9,
  steerSpeedHighSpeed: 0.95,
  steerLatAccelTarget: 9,
  lsdLockTorque: 120,
  brakeTorqueFront: 3000,
  brakeTorqueRear: 1900,
  handbrakeTorque: 3400,
  dragCoefficient: 0.55,
  downforceCoefficient: 0,
  boost: { torque: 1.45, duration: 5.0, rechargeTime: 16 },
  sound: { cylinders: 6, tone: 0.8, gain: 1.05, sub: 0.55, bright: 0.03 },
  colors: [0x5d7a3a, 0xc9a66b, 0x2b4c7e, 0xb8401f, 0xf0f0f0, 0x2c2f33],
  design: 'suv',
});

export const CARS = [STARTER, STREET, MUSCLE, SUPER, SUV];
export const CAR_BY_ID = Object.fromEntries(CARS.map((c) => [c.id, c]));
export const DEFAULT_CAR = 'starter';

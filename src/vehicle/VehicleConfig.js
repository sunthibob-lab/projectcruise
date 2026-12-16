/**
 * Tuning data for a vehicle. All units SI (m, kg, N, Nm, rad, s).
 * Local frame: +X right, +Y up, -Z forward (three.js convention).
 */
export const SPORT_COUPE = {
  name: 'Cruiser GT',

  // ---- Chassis ----
  mass: 1350,
  // Collision box (half extents) and its offset from the body origin.
  chassisHalfExtents: [0.92, 0.36, 2.15],
  chassisOffset: [0, 0.18, 0],
  // Center of mass relative to body origin. Low and slightly rearward.
  centerOfMass: [0, -0.18, 0.1],
  // Principal inertia multiplier vs. a solid box of the chassis size.
  // >1 makes the car feel heavier / more planted in yaw and roll.
  inertiaScale: [1.25, 1.5, 1.1],

  // ---- Wheels / suspension ----
  wheelRadius: 0.34,
  wheelWidth: 0.24,
  wheelMass: 20,
  wheelInertia: 1.2, // kg m^2 (wheel + tire + hub)
  // Suspension mount points (top of travel) in body space.
  // order: FL, FR, RL, RR
  wheelMounts: [
    [-0.80, -0.05, -1.32],
    [0.80, -0.05, -1.32],
    [-0.80, -0.05, 1.30],
    [0.80, -0.05, 1.30],
  ],
  suspensionRestLength: 0.30, // spring length at zero load
  suspensionMaxCompression: 0.24, // bump stop
  springRate: [36000, 36000, 32000, 32000], // N/m
  damperBump: [2600, 2600, 2300, 2300], // N/(m/s)
  damperRebound: [3600, 3600, 3200, 3200],
  maxDamperForce: 14000,
  bumpStopRate: 180000,
  antiRollFront: 10000, // N/m of compression difference
  antiRollRear: 4500,
  // Tire forces are applied between the contact patch (0) and the CoM height (1).
  // 0 = physically at the contact patch (full body roll). Raise it to reduce roll
  // for vehicles with a high center of mass.
  tireForceLift: 0.0,

  // ---- Tires ----
  tire: {
    mu: 1.08, // peak friction coefficient on dry asphalt
    muLongScale: 1.05, // longitudinal grip relative to lateral
    peakSlipRatio: 0.11,
    peakSlipAngle: 0.15, // rad (~8.5 deg)
    // Shape factor of the normalized magic-formula curve. Sets how much
    // grip remains when fully sliding: sin(C*pi/2). 1.4 -> ~0.81 (forgiving).
    shapeC: 1.4,
    lowSpeedRef: 3.5, // m/s, regularizes slip at very low speeds
    loadSensitivity: 0.07, // grip drop per extra nominal load (realistic tire load sensitivity)
    rollingResistance: 0.013,
  },
  // Rear tires grippier than front -> mild, stable understeer at the limit.
  frontGripScale: 1.0,
  rearGripScale: 1.08,

  // ---- Steering ----
  maxSteerAngle: 0.62, // rad at full lock (~35 deg)
  wheelBase: 2.62,
  trackWidth: 1.6,
  ackermann: 0.6, // 0..1
  steerSpeed: 3.2, // rad/s of front wheel angle at low speed
  steerSpeedHighSpeed: 1.1,
  steerReturnSpeed: 5.0,
  // Max steer at speed is derived from the lateral acceleration the tires can support.
  steerLatAccelTarget: 11.5,

  // ---- Engine ----
  idleRpm: 900,
  redlineRpm: 7000,
  limiterRpm: 7300,
  // [rpm, Nm]
  torqueCurve: [
    [0, 160], [1000, 210], [2000, 255], [3000, 285], [4000, 300],
    [4800, 305], [5600, 295], [6400, 270], [7000, 240], [7600, 180],
  ],
  engineInertia: 0.22,
  engineBrakeTorque: 55, // Nm at redline, closed throttle
  engineFriction: 14,

  // ---- Drivetrain ----
  drive: 'RWD', // 'RWD' | 'FWD' | 'AWD'
  gearRatios: [3.30, 2.12, 1.52, 1.18, 0.96, 0.80],
  reverseRatio: 3.2,
  finalDrive: 3.73,
  drivetrainEfficiency: 0.88,
  shiftTime: 0.16,
  autoUpshiftRpm: 6650,
  autoDownshiftRpm: 2700,
  clutchEngageRpm: 1600, // engine-side rpm below which the clutch slips (launch)
  lsdLockTorque: 160, // Nm per rad/s of left/right wheel speed difference

  // ---- Brakes ----
  brakeTorqueFront: 2500,
  brakeTorqueRear: 1500,
  handbrakeTorque: 3200,

  // ---- Aerodynamics ----
  dragCoefficient: 0.42, // 0.5 * rho * Cd * A
  downforceCoefficient: 0.35, // N per (m/s)^2
};

// ---- Traffic vehicles (same physics model, different tuning) ----
const derive = (base, over) => ({ ...base, ...over, tire: { ...base.tire, ...(over.tire || {}) } });

export const SEDAN = derive(SPORT_COUPE, {
  name: 'City sedan',
  mass: 1320,
  centerOfMass: [0, -0.12, 0],
  springRate: [30000, 30000, 28000, 28000],
  damperBump: [2300, 2300, 2100, 2100],
  damperRebound: [3100, 3100, 2900, 2900],
  antiRollFront: 9000,
  antiRollRear: 4000,
  tire: { mu: 0.98 },
  frontGripScale: 1.0,
  rearGripScale: 1.1,
  drive: 'FWD',
  torqueCurve: [[0, 110], [1000, 140], [2000, 170], [3000, 185], [4000, 190], [5000, 180], [6000, 160], [7000, 130], [7600, 100]],
  autoUpshiftRpm: 5200,
  lsdLockTorque: 20,
  rayOffsets: [0], // one suspension ray per wheel is enough for AI cars
});

export const VAN = derive(SEDAN, {
  name: 'Delivery van',
  mass: 1900,
  chassisHalfExtents: [0.98, 0.62, 2.45],
  chassisOffset: [0, 0.42, 0.05],
  centerOfMass: [0, 0.05, 0.1],
  wheelRadius: 0.36,
  wheelMounts: [
    [-0.84, -0.05, -1.55],
    [0.84, -0.05, -1.55],
    [-0.84, -0.05, 1.55],
    [0.84, -0.05, 1.55],
  ],
  wheelBase: 3.1,
  trackWidth: 1.68,
  springRate: [46000, 46000, 52000, 52000],
  damperBump: [3200, 3200, 3400, 3400],
  damperRebound: [4300, 4300, 4600, 4600],
  antiRollFront: 16000,
  antiRollRear: 9000,
  torqueCurve: [[0, 170], [1000, 220], [2000, 260], [3000, 270], [4000, 260], [5000, 230], [6000, 190], [7000, 150], [7600, 110]],
  autoUpshiftRpm: 4600,
  finalDrive: 4.1,
  dragCoefficient: 0.6,
});

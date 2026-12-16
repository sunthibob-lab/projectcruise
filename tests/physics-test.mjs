// Headless vehicle physics test bench. Run: npm run test:physics
import * as THREE from 'three';
import { PhysicsWorld, SURFACES } from '../src/physics/PhysicsWorld.js';
import { Vehicle } from '../src/vehicle/Vehicle.js';
import { SPORT_COUPE } from '../src/vehicle/VehicleConfig.js';

const physics = await PhysicsWorld.create();
// Big flat asphalt pad with a grass strip to the side.
physics.addStaticBox(0, -0.5, 0, 2000, 0.5, 2000, SURFACES.asphalt);
physics.addStaticBox(-3000, -0.5, 0, 990, 0.5, 2000, SURFACES.grass);

// Obstacle course far from the main pad (x ~ 600): curb, speed bump, ramp, wall.
physics.addStaticBox(600, 0.075 - 0.5, -60, 30, 0.5, 20, SURFACES.concrete); // 15 cm curb slab, edge at z=-40
{
  const R = physics.RAPIER;
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI / 2));
  const c = physics.world.createCollider(R.ColliderDesc.cylinder(5, 0.35).setTranslation(700, -0.22, -40).setRotation(q), physics.staticBody);
  physics.setSurface(c, SURFACES.asphalt);
  const angle = Math.atan2(1.3, 9);
  const rq = new THREE.Quaternion().setFromEuler(new THREE.Euler(angle, 0, 0, 'YXZ'));
  physics.addStaticBoxRotated(new THREE.Vector3(800, 0.65 - 0.25, -40), new THREE.Vector3(3, 0.25, Math.hypot(9, 1.3) / 2), rq, SURFACES.concrete);
  physics.addStaticBox(900, 2, -60, 20, 2, 1, SURFACES.concrete); // wall at z=-59
}

const dt = physics.dt;
const car = new Vehicle(physics, SPORT_COUPE, new THREE.Vector3(0, 1.0, 0), 0);
let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!ok) failures++;
};

function stepN(n, fn) {
  for (let i = 0; i < n; i++) {
    fn?.(i);
    car.step(dt);
    physics.step();
    car.postStep();
    const p = car.position;
    if (!Number.isFinite(p.x + p.y + p.z)) throw new Error('NaN in vehicle state');
  }
}
const upY = () => new THREE.Vector3(0, 1, 0).applyQuaternion(car.quaternion).y;
const yaw = () => {
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(car.quaternion);
  return Math.atan2(-f.x, -f.z);
};
const setInput = (o) => Object.assign(car.input, { throttle: 0, brake: 0, steer: 0, handbrake: 0 }, o);
const resetCar = () => {
  car.reset(new THREE.Vector3(0, 0.8, 0), 0);
  setInput({});
  stepN(240);
};

// 1. Settle at rest
resetCar();
const y0 = car.position.y;
const p0 = car.position.clone();
stepN(240);
const drift = car.position.distanceTo(p0);
check('settles at rest', drift < 0.01 && Math.hypot(car.body.linvel().x, car.body.linvel().z) < 0.01, `drift=${drift.toFixed(4)}m height=${y0.toFixed(3)} loads=${car.wheels.map((w) => w.load.toFixed(0)).join('/')}`);

// 2. Acceleration 0-100 km/h, full throttle
resetCar();
setInput({ throttle: 1 });
let t = 0, t100 = null, maxSlip = 0;
const pitchLog = [];
stepN(120 * 20, () => {
  t += dt;
  maxSlip = Math.max(maxSlip, car.wheels[2].slipRatio);
  if (t100 === null && car.kmh >= 100) t100 = t;
  if (Math.abs(t - 1) < dt / 2) pitchLog.push(new THREE.Euler().setFromQuaternion(car.quaternion, 'YXZ').x);
});
check('0-100 km/h', t100 !== null && t100 > 4 && t100 < 8.5, `t=${t100?.toFixed(2)}s, maxRearSlip=${maxSlip.toFixed(2)}, squat pitch@1s=${(pitchLog[0] * 57.3).toFixed(2)}deg`);
check('speed after 20s', car.kmh > 180, `${car.kmh.toFixed(0)} km/h gear ${car.gearLabel} rpm ${car.rpm.toFixed(0)}`);

// 3. Braking 100-0
resetCar();
setInput({ throttle: 1 });
stepN(120 * 15, () => { if (car.kmh > 100) setInput({}); });
for (let g = 0; g < 2400 && car.kmh < 99; g++) stepN(1, () => setInput({ throttle: 1 }));
setInput({ brake: 1 });
const bStart = car.position.clone();
let tb = 0, dive = 0;
for (let i = 0; i < 1200 && car.forwardSpeed > 0.05; i++) stepN(1, () => {
  tb += dt;
  dive = Math.min(dive, new THREE.Euler().setFromQuaternion(car.quaternion, 'YXZ').x);
});
const bDist = car.position.distanceTo(bStart);
check('braking 100-0 (ABS)', bDist > 30 && bDist < 42 && Math.abs(yaw()) < 0.05, `dist=${bDist.toFixed(1)}m time=${tb.toFixed(2)}s dive=${(dive * 57.3).toFixed(2)}deg yaw=${yaw().toFixed(3)}`);

// 4. Steady-state cornering at ~70 km/h, full steering -> must not roll over
function corner(kmh, seconds, steer = 1) {
  resetCar();
  setInput({ throttle: 1 });
  stepN(120 * 20, () => setInput({ throttle: car.kmh < kmh ? 1 : 0 }));
  let minUp = 1, maxLatG = 0, maxRoll = 0, yawRate = 0;
  stepN(120 * seconds, () => {
    setInput({ throttle: Math.max(0, Math.min(1, 0.4 + (kmh - car.kmh) * 0.1)), steer });
    minUp = Math.min(minUp, upY());
    maxLatG = Math.max(maxLatG, Math.abs(car.localAccel.x) / 9.81);
    maxRoll = Math.max(maxRoll, Math.abs(new THREE.Euler().setFromQuaternion(car.quaternion, 'YXZ').z));
    yawRate = car.body.angvel().y;
  });
  return { minUp, maxLatG, maxRoll, yawRate, kmhEnd: car.kmh, beta: car.bodySlipAngle };
}
for (const kmh of [40, 80, 120]) {
  const r = corner(kmh, 4);
  check(`corner ${kmh}km/h full lock`, r.minUp > 0.8, `latG=${r.maxLatG.toFixed(2)} roll=${(r.maxRoll * 57.3).toFixed(1)}deg yawRate=${r.yawRate.toFixed(2)} endSpeed=${r.kmhEnd.toFixed(0)} beta=${(r.beta * 57.3).toFixed(1)}deg`);
}

// 5. Slalom stability: rapid left-right at 100 km/h without assists
{
  resetCar();
  car.assists.steering = false;
  setInput({ throttle: 1 });
  stepN(120 * 20, () => { if (car.kmh > 100) setInput({ throttle: 0.4 }); });
  let minUp = 1, maxBeta = 0;
  let tt = 0;
  stepN(120 * 6, () => {
    tt += dt;
    setInput({ throttle: 0.5, steer: Math.sign(Math.sin(tt * Math.PI * 1.2)) });
    minUp = Math.min(minUp, upY());
    maxBeta = Math.max(maxBeta, Math.abs(car.bodySlipAngle));
  });
  check('slalom 100km/h (no assists)', minUp > 0.8 && maxBeta < 0.35, `minUp=${minUp.toFixed(2)} maxBodySlip=${(maxBeta * 57.3).toFixed(1)}deg`);
  car.assists.steering = true;
}

// 6. Handbrake turn at 60 km/h -> should rotate the car significantly
{
  resetCar();
  setInput({ throttle: 1 });
  stepN(120 * 20, () => { if (car.kmh > 60) setInput({ throttle: 0.3 }); });
  const y0 = yaw();
  let minUp = 1, maxBeta = 0;
  stepN(120 * 1.5, () => {
    setInput({ steer: -1, handbrake: 1 });
    minUp = Math.min(minUp, upY());
    maxBeta = Math.max(maxBeta, Math.abs(car.bodySlipAngle));
  });
  const dyaw = Math.abs(yaw() - y0);
  check('handbrake turn', dyaw > 0.8 && minUp > 0.8, `yawChange=${(dyaw * 57.3).toFixed(0)}deg maxSlip=${(maxBeta * 57.3).toFixed(0)}deg minUp=${minUp.toFixed(2)}`);
}

// 7. Power oversteer drift: cornering at the limit in 2nd, then full throttle, TCS + steering assist off
{
  resetCar();
  car.assists.tcs = false;
  car.assists.steering = false;
  stepN(120 * 20, () => setInput({ throttle: Math.max(0, Math.min(1, (50 - car.kmh) * 0.2)) }));
  stepN(120 * 2, () => setInput({ throttle: Math.max(0, Math.min(1, 0.3 + (50 - car.kmh) * 0.1)), steer: -1 }));
  let maxBeta = 0, minUp = 1;
  stepN(120 * 2, () => {
    setInput({ throttle: 1, steer: -1 });
    maxBeta = Math.max(maxBeta, Math.abs(car.bodySlipAngle));
    minUp = Math.min(minUp, upY());
  });
  check('power oversteer possible', maxBeta > 0.15 && minUp > 0.8, `maxBodySlip=${(maxBeta * 57.3).toFixed(0)}deg gear=${car.gearLabel}`);
  car.assists.tcs = true;
  car.assists.steering = true;
}

// 7b. Same maneuver with default assists (TCS + countersteer) must stay controllable
{
  resetCar();
  stepN(120 * 20, () => setInput({ throttle: Math.max(0, Math.min(1, (50 - car.kmh) * 0.2)) }));
  stepN(120 * 2, () => setInput({ throttle: Math.max(0, Math.min(1, 0.3 + (50 - car.kmh) * 0.1)), steer: -1 }));
  let maxBeta = 0;
  stepN(120 * 2, () => {
    setInput({ throttle: 1, steer: -1 });
    maxBeta = Math.max(maxBeta, Math.abs(car.bodySlipAngle));
  });
  check('assists keep it forgiving', maxBeta < 0.3, `maxBodySlip=${(maxBeta * 57.3).toFixed(0)}deg`);
}

// 8. Reverse
{
  resetCar();
  setInput({ brake: 1 });
  stepN(120 * 3);
  check('reverse via brake when stopped', car.forwardSpeed < -2 && car.gearLabel === 'R', `fwdSpeed=${car.forwardSpeed.toFixed(2)} gear=${car.gearLabel}`);
}

// 9. Grass has less grip
{
  car.reset(new THREE.Vector3(-2500, 0.8, 0), 0);
  setInput({});
  stepN(240);
  setInput({ throttle: 1 });
  let tg = null, tt = 0;
  stepN(120 * 20, () => { tt += dt; if (tg === null && car.kmh >= 100) tg = tt; });
  check('grass is slower', tg === null || tg > t100 + 0.5, `0-100 on grass=${tg?.toFixed(2)}s`);
}

// 11. Obstacles: run at a fixed speed over each and check the car stays upright and sane
function runOver(x, kmh, yaw = 0, seconds = 4) {
  car.reset(new THREE.Vector3(x, 0.8, 0), yaw);
  setInput({});
  stepN(240);
  let minUp = 1, maxVy = 0, maxY = 0, maxLoad = 0;
  stepN(120 * seconds, () => {
    setInput({ throttle: Math.max(0, Math.min(1, (kmh - car.kmh) * 0.3)), brake: car.kmh > kmh + 5 ? 0.3 : 0 });
    minUp = Math.min(minUp, upY());
    maxVy = Math.max(maxVy, Math.abs(car.body.linvel().y));
    maxY = Math.max(maxY, car.position.y);
    for (const w of car.wheels) maxLoad = Math.max(maxLoad, w.load);
  });
  return { minUp, maxVy, maxY, maxLoad, z: car.position.z };
}
{
  const r = runOver(600, 30, 0, 9);
  check('mount 15cm curb at 30 km/h', r.minUp > 0.9 && r.maxVy < 2.5 && r.z < -45 && r.maxVy > 0.1, `minUp=${r.minUp.toFixed(3)} maxVy=${r.maxVy.toFixed(2)} peakLoad=${(r.maxLoad / 1000).toFixed(1)}kN`);
  const r2 = runOver(600, 30, 0.6, 9);
  check('mount curb at an angle', r2.minUp > 0.85, `minUp=${r2.minUp.toFixed(3)} maxVy=${r2.maxVy.toFixed(2)}`);
  const r3 = runOver(700, 50, 0, 8);
  check('speed bump at 50 km/h', r3.z < -45 && r3.minUp > 0.9 && r3.maxY < 1.4, `minUp=${r3.minUp.toFixed(3)} maxY=${r3.maxY.toFixed(2)} maxVy=${r3.maxVy.toFixed(2)}`);
  const r4 = runOver(800, 75, 0, 6);
  check('ramp jump at 75 km/h lands upright', r4.minUp > 0.7 && upY() > 0.95, `minUp=${r4.minUp.toFixed(3)} apex=${r4.maxY.toFixed(2)}m endUp=${upY().toFixed(3)} landingPeakLoad=${(r4.maxLoad / 1000).toFixed(1)}kN`);
  car.reset(new THREE.Vector3(900, 0.8, 0), 0);
  setInput({});
  stepN(240);
  let crashed = false;
  stepN(120 * 8, () => { setInput({ throttle: 1 }); if (car.position.z < -58.5) crashed = true; });
  check('wall crash: no tunneling / NaN', !crashed && Number.isFinite(car.position.x), `z=${car.position.z.toFixed(2)} up=${upY().toFixed(2)}`);
}

// 10. Performance
{
  resetCar();
  const start = performance.now();
  stepN(1200, () => setInput({ throttle: 1, steer: 0.3 }));
  const ms = (performance.now() - start) / 1200;
  check('step cost', ms < 1.0, `${(ms * 1000).toFixed(0)} us per step (vehicle + world)`);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);

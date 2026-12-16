import * as THREE from 'three';

const MODES = ['chase', 'far', 'cockpit', 'hood'];
const MODE_LABELS = { chase: 'Chase', far: 'Far chase', cockpit: 'Cockpit', hood: 'Hood' };

const damp = (k, dt) => 1 - Math.exp(-k * dt);

/**
 * Third person chase cameras + first person cockpit/hood cameras.
 * Everything is framerate independent (exponential smoothing).
 */
export class CameraRig {
  constructor(camera, physics) {
    this.camera = camera;
    this.physics = physics;
    this.modeIndex = 0;
    this.baseFov = 68;
    this.lookBack = false;

    this.pos = new THREE.Vector3();
    this.heading = 0;
    this.height = 2;
    this.fov = this.baseFov;
    this.headOffset = new THREE.Vector3();
    this.initialized = false;
    this.ray = null;

    this._carPos = new THREE.Vector3();
    this._carQuat = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._target = new THREE.Vector3();
  }

  get mode() {
    return MODES[this.modeIndex];
  }
  get label() {
    return MODE_LABELS[this.mode];
  }
  next() {
    this.modeIndex = (this.modeIndex + 1) % MODES.length;
    this.initialized = false;
  }
  setMode(m) {
    const i = MODES.indexOf(m);
    if (i >= 0) this.modeIndex = i;
    this.initialized = false;
  }
  get isFirstPerson() {
    return this.mode === 'cockpit' || this.mode === 'hood';
  }

  /** Crash shake, 0..1 severity. Adds up across hits and decays. */
  addShake(severity) {
    this.trauma = Math.min(1, (this.trauma || 0) + severity);
  }

  update(dt, vehicle, visual) {
    const carPos = this._carPos.copy(visual.group.position);
    const carQuat = this._carQuat.copy(visual.group.quaternion);
    const speed = vehicle.speed;

    const fwd = this._v.set(0, 0, -1).applyQuaternion(carQuat);
    const carYaw = Math.atan2(-fwd.x, -fwd.z);

    if (this.isFirstPerson) this.updateFirstPerson(dt, vehicle, visual, carPos, carQuat, speed);
    else this.updateChase(dt, vehicle, visual, carPos, carYaw, speed);

    // Crash shake (all camera modes): trauma^2 so small hits stay subtle.
    // Bent wheels add a faint continuous judder that grows with speed.
    const tr = this.trauma || 0;
    const judder = (this.vibration || 0) * Math.min(1, speed / 20);
    if (tr > 0.001 || judder > 0.001) {
      const k = tr * tr;
      const amp = (this.isFirstPerson ? 0.05 : 0.22) * k + judder * 0.012;
      const t = performance.now() / 1000;
      const n = (f, o) => Math.sin(t * f + o) * 0.6 + Math.sin(t * f * 2.3 + o * 1.7) * 0.4;
      this.camera.position.x += n(37, 0) * amp;
      this.camera.position.y += n(41, 2) * amp;
      this.camera.position.z += n(31, 4) * amp * 0.6;
      this.camera.rotateZ(n(29, 6) * (0.05 * k + judder * 0.002));
      this.trauma = Math.max(0, tr - dt * 1.4);
    }

    // Nitro widens the view a little (the sense of speed), smoothly.
    const boost = vehicle.nitro ? vehicle.nitro.level : 0;
    const targetFov = this.baseFov + Math.min(16, speed * 0.22) + (this.isFirstPerson ? 4 : 0) + boost * 8;
    this.fov += (targetFov - this.fov) * damp(3, dt);
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  updateChase(dt, vehicle, visual, carPos, carYaw, speed) {
    const far = this.mode === 'far';
    // Look a little into the direction of travel when sliding.
    let targetHeading = carYaw;
    if (speed > 4 && vehicle.forwardSpeed > 0) {
      const v = vehicle.body.linvel();
      const velYaw = Math.atan2(-v.x, -v.z);
      let d = velYaw - carYaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      targetHeading = carYaw + d * 0.45;
    }
    if (vehicle.forwardSpeed < -3) targetHeading = carYaw; // reversing: stay behind
    if (this.lookBack) targetHeading += Math.PI;

    // Frame the car by its size: tuned for a 4.4 m, 1.27 m tall coupe.
    const dims = visual.dims || { length: 4.38, roofY: 0.665, groundY: -0.6 };
    const roofH = dims.roofY - dims.groundY;
    const sizeK = dims.length - 4.38;
    const dist = (far ? 8.2 : 5.4) + sizeK * (far ? 1.1 : 0.9) + (roofH - 1.27) * 0.6 + Math.min(speed, 60) * (far ? 0.03 : 0.022);
    const h = dims.groundY + roofH + (far ? 2.235 : 1.085) + sizeK * 0.1 + Math.min(speed, 60) * 0.004;
    const lookH = dims.groundY + roofH + 0.185;

    if (!this.initialized) {
      this.heading = targetHeading;
      this.height = carPos.y + h;
      this.initialized = true;
    }
    let dh = targetHeading - this.heading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    // Faster follow at speed so the camera doesn't fall behind in sweepers.
    this.heading += dh * damp(this.lookBack ? 30 : 3.2 + speed * 0.04, dt);
    this.height += (carPos.y + h - this.height) * damp(5, dt);

    const desired = this._target.set(
      carPos.x + Math.sin(this.heading) * dist,
      this.height,
      carPos.z + Math.cos(this.heading) * dist,
    );
    const look = this._v.set(carPos.x, carPos.y + lookH, carPos.z);

    // Keep the camera out of buildings.
    const R = this.physics.RAPIER;
    const dir = new THREE.Vector3().subVectors(desired, look);
    const len = dir.length();
    dir.divideScalar(len);
    if (!this.ray) this.ray = new R.Ray(look, dir);
    this.ray.origin = { x: look.x, y: look.y, z: look.z };
    this.ray.dir = { x: dir.x, y: dir.y, z: dir.z };
    const hit = this.physics.world.castRay(this.ray, len, true, R.QueryFilterFlags.EXCLUDE_DYNAMIC);
    if (hit && hit.timeOfImpact < len) {
      desired.copy(look).addScaledVector(dir, Math.max(1.2, hit.timeOfImpact - 0.3));
    }

    this.camera.position.copy(desired);
    // Subtle high-speed shake, a touch more under nitro.
    const boostShake = vehicle.nitro ? vehicle.nitro.level * 0.012 : 0;
    if (speed > 25 || boostShake > 0) {
      const s = Math.max(0, speed - 25) * 0.00025 + boostShake;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s;
    }
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(look.x, look.y + (far ? 0.4 : 0.25), look.z);
  }

  updateFirstPerson(dt, vehicle, visual, carPos, carQuat, speed) {
    const eye = this.mode === 'cockpit' ? visual.driverEye : visual.hoodEye || this._target.set(0, 0.42, -0.6);
    // Head reacts to g-forces (spring-like lag), body motion comes from the real chassis.
    const a = vehicle.localAccel;
    const targetOffset = new THREE.Vector3(
      THREE.MathUtils.clamp(-a.x * 0.006, -0.06, 0.06),
      THREE.MathUtils.clamp(-a.y * 0.002, -0.03, 0.03),
      THREE.MathUtils.clamp(-a.z * 0.005, -0.05, 0.05),
    );
    this.headOffset.lerp(targetOffset, damp(6, dt));

    const localPos = this._v.copy(eye).add(this.headOffset);
    this.camera.position.copy(localPos.applyQuaternion(carQuat).add(carPos));

    // Look slightly into corners, following the steering.
    const lookYaw = (this.lookBack ? Math.PI : 0) + vehicle.steerAngle * 0.35;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), lookYaw);
    const pitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.05);
    this.camera.quaternion.copy(carQuat).multiply(q).multiply(pitch);
  }
}

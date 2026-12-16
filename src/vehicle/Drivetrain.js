const RPM_PER_RADS = 60 / (2 * Math.PI);

/**
 * Engine + clutch + gearbox. Produces total drive torque at the driven axle
 * and the extra rotational inertia the engine adds to the driven wheels.
 */
export class Drivetrain {
  constructor(cfg) {
    this.cfg = cfg;
    this.gear = 1; // -1 = reverse, 0 = neutral, 1..n
    this.targetGear = 1;
    this.shiftTimer = 0;
    this.shiftCooldown = 0;
    this.rpm = cfg.idleRpm;
    this.clutch = 1; // 0 = open, 1 = locked
    this.automatic = true;
    this.limiterActive = false;
    this.throttleOut = 0;
    this.torqueOut = 0;
    this.boost = 0; // extra engine torque fraction from nitrous (0 = none)
    this.torqueScale = 1; // engine damage (misfires, lost power)
    this.engineOn = true; // false = stalled / destroyed
  }

  get gearCount() {
    return this.cfg.gearRatios.length;
  }

  ratioFor(gear) {
    const c = this.cfg;
    if (gear === 0) return 0;
    if (gear < 0) return -c.reverseRatio * c.finalDrive;
    return c.gearRatios[gear - 1] * c.finalDrive;
  }

  get ratio() {
    return this.ratioFor(this.gear);
  }

  get isShifting() {
    return this.shiftTimer > 0;
  }

  /** Engine torque (Nm) at full throttle for a given rpm, from the curve. */
  engineTorqueAt(rpm) {
    const curve = this.cfg.torqueCurve;
    if (rpm <= curve[0][0]) return curve[0][1];
    for (let i = 1; i < curve.length; i++) {
      if (rpm <= curve[i][0]) {
        const [r0, t0] = curve[i - 1];
        const [r1, t1] = curve[i];
        return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
      }
    }
    return curve[curve.length - 1][1];
  }

  shiftTo(gear) {
    gear = Math.max(-1, Math.min(this.gearCount, gear));
    if (gear === this.gear && !this.isShifting) return;
    if (gear === this.targetGear && this.isShifting) return;
    this.targetGear = gear;
    this.shiftTimer = this.cfg.shiftTime;
    this.shiftCooldown = this.cfg.shiftTime + 0.45;
  }

  shiftUp() {
    const g = this.isShifting ? this.targetGear : this.gear;
    if (g < this.gearCount) this.shiftTo(g === -1 ? 1 : g + 1);
  }

  shiftDown() {
    const g = this.isShifting ? this.targetGear : this.gear;
    if (g > 1) this.shiftTo(g - 1);
    else if (g === 1) this.shiftTo(-1);
  }

  /** rpm the engine would have in `gear` at a given road speed (m/s). */
  rpmAtSpeed(gear, speed) {
    return Math.abs((speed / this.cfg.wheelRadius) * this.ratioFor(gear)) * RPM_PER_RADS;
  }

  updateAutomatic(throttle, forwardSpeed, drivenSlip, braking) {
    if (!this.automatic || this.gear <= 0 || this.isShifting || this.shiftCooldown > 0) return;
    const c = this.cfg;
    const speed = Math.max(0, forwardSpeed);
    // Road-speed rpm, allowing a little wheelspin so the engine can't sit on
    // the limiter while the wheels slip.
    const roadRpm = this.rpmAtSpeed(this.gear, speed);
    const rpm = Math.max(roadRpm, Math.min(this.rpm, roadRpm * 1.12));
    // Upshift: near the top of the rev range, based on road speed so that
    // wheelspin doesn't trigger shifts.
    const upRpm = throttle > 0.2 ? c.autoUpshiftRpm : 3200 + 2400 * throttle;
    if (!braking && rpm > upRpm && this.gear < this.gearCount && drivenSlip < 0.35) {
      this.shiftTo(this.gear + 1);
      return;
    }
    if (this.gear > 1) {
      const lowerRpm = this.rpmAtSpeed(this.gear - 1, speed);
      // Kickdown on heavy throttle, otherwise downshift when lugging.
      const kickdown = throttle > 0.85 && lowerRpm < c.autoUpshiftRpm - 900;
      const lugging = rpm < c.autoDownshiftRpm * (0.75 + 0.5 * throttle) && lowerRpm < c.redlineRpm - 1200;
      if (kickdown || lugging) this.shiftTo(this.gear - 1);
    }
  }

  /**
   * @param dt step
   * @param throttle 0..1
   * @param wheelOmega average angular velocity of the driven wheels (rad/s)
   * @param forwardSpeed m/s along the car's forward axis
   * @param clutchOverride 0..1, 0 = force open (e.g. handbrake)
   * @returns total torque to distribute to driven wheels (Nm, signed in wheel spin dir)
   */
  update(dt, throttle, wheelOmega, forwardSpeed, clutchOverride, drivenSlip, braking = false) {
    const c = this.cfg;
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      if (this.shiftTimer <= this.cfg.shiftTime * 0.5 && this.gear !== this.targetGear) {
        this.gear = this.targetGear;
      }
      if (this.shiftTimer <= 0) this.shiftTimer = 0;
    }
    this.updateAutomatic(throttle, forwardSpeed, drivenSlip, braking);

    const ratio = this.ratio;
    const wheelSideRpm = Math.abs(wheelOmega * ratio) * RPM_PER_RADS;
    // Wheels turning against the selected gear direction: the clutch must slip.
    const against = ratio !== 0 && wheelOmega * Math.sign(ratio) < -0.5;

    if (!this.engineOn) {
      // Dead engine: no drive, the crank winds down, the car just rolls.
      this.rpm = Math.max(0, this.rpm - 2500 * dt);
      this.throttleOut = 0;
      this.torqueOut = 0;
      this.coupledInertia = 0;
      this.clutch = 0;
      return 0;
    }
    let clutch = 1;
    if (ratio === 0 || this.isShifting) clutch = 0;
    clutch *= clutchOverride;

    // Rev limiter with hysteresis.
    if (this.rpm > c.limiterRpm) this.limiterActive = true;
    else if (this.rpm < c.limiterRpm - 250) this.limiterActive = false;
    const thr = this.limiterActive ? 0 : throttle;
    this.throttleOut = thr;

    let torque = 0;
    this.coupledInertia = 0;

    if (clutch <= 0.01) {
      // Free revving: engine spins up/down toward a throttle dependent target.
      const target = c.idleRpm + thr * (c.limiterRpm - c.idleRpm);
      const rate = thr > this.rpm / c.limiterRpm ? 9000 : 5000;
      this.rpm += Math.sign(target - this.rpm) * Math.min(Math.abs(target - this.rpm), rate * dt);
      this.clutch = 0;
    } else if (wheelSideRpm < c.clutchEngageRpm || against) {
      // Launch / creeping: clutch slips, engine sits at a launch rpm.
      const launchRpm = c.idleRpm + thr * (4200 - c.idleRpm);
      const target = Math.max(launchRpm, wheelSideRpm);
      this.rpm += (target - this.rpm) * Math.min(1, dt * 8);
      const engTorque = this.engineTorqueAt(this.rpm) * (1 + this.boost) * this.torqueScale * thr;
      torque = engTorque * ratio * c.drivetrainEfficiency * clutch;
      // Partially engaged clutch still drags a bit of engine inertia.
      const engagement = against ? 0.2 : wheelSideRpm / c.clutchEngageRpm;
      this.coupledInertia = c.engineInertia * ratio * ratio * engagement * 0.5;
      this.clutch = engagement;
    } else {
      // Locked clutch: engine speed is dictated by the wheels.
      this.rpm = wheelSideRpm;
      const full = this.engineTorqueAt(this.rpm) * (1 + this.boost) * this.torqueScale;
      const brake = (c.engineBrakeTorque * this.rpm) / c.redlineRpm + c.engineFriction;
      const engTorque = full * thr - brake * (1 - thr);
      torque = engTorque * ratio * (engTorque > 0 ? c.drivetrainEfficiency : 1) * clutch;
      this.coupledInertia = c.engineInertia * ratio * ratio * clutch;
      this.clutch = clutch;
    }

    this.rpm = Math.max(c.idleRpm * 0.95, Math.min(this.rpm, c.limiterRpm + 150));
    if (this.torqueScale < 0.5 && thr > 0.1) this.rpm += (Math.random() - 0.5) * 300; // stumbling engine
    this.torqueOut = torque;
    return torque;
  }
}

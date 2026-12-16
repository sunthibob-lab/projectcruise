/**
 * Nitrous tank. Boost never moves the car directly: while active it raises the
 * engine's torque (see Drivetrain.boost), so the extra force still has to go
 * through the gearbox, the tires and their grip.
 *
 * Rules:
 *  - a full tank lasts `duration` seconds of continuous boost,
 *  - it refills over `rechargeTime` seconds, starting `regenDelay` s after use,
 *  - emptying the tank completely overheats the system: `cooldown` seconds with
 *    no regeneration, and boost stays locked until the tank is back to `minRestart`.
 */
export const DEFAULT_BOOST = {
  torque: 1.5, // engine torque multiplier at full boost
  topSpeedBonus: 0.08, // fraction added to the car's speed limiter while boosting
  duration: 4.5,
  rechargeTime: 16,
  regenDelay: 1.2,
  cooldown: 2.5,
  minRestart: 0.25,
};

export class Nitro {
  constructor(cfg = {}) {
    this.cfg = { ...DEFAULT_BOOST, ...cfg };
    this.tank = 1; // 0..1
    this.level = 0; // 0..1, smoothed injection (drives torque and effects)
    this.active = false;
    this.overheated = false;
    this.cooldown = 0;
    this.regenDelay = 0;
    this.justStarted = false; // edge flags for audio / effects
    this.justStopped = false;
  }

  get percent() {
    return Math.round(this.tank * 100);
  }

  /** Can the player start a boost right now? */
  get ready() {
    return !this.overheated && this.tank > 0.02;
  }

  get status() {
    if (this.active) return 'active';
    if (this.overheated) return this.cooldown > 0 ? 'cooldown' : 'recharging';
    if (this.tank < 1 && this.regenDelay <= 0) return 'recharging';
    return this.tank >= 1 ? 'full' : 'ready';
  }

  /** @param want boost requested and the engine is actually pulling (throttle on, in gear). */
  update(dt, want) {
    const c = this.cfg;
    const was = this.active;
    this.active = want && this.ready;
    if (this.active) {
      this.tank = Math.max(0, this.tank - dt / c.duration);
      this.regenDelay = c.regenDelay;
      if (this.tank <= 0) {
        this.overheated = true;
        this.cooldown = c.cooldown;
        this.active = false;
      }
    } else {
      if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
      else if (this.regenDelay > 0) this.regenDelay = Math.max(0, this.regenDelay - dt);
      else this.tank = Math.min(1, this.tank + dt / c.rechargeTime);
      if (this.overheated && this.cooldown <= 0 && this.tank >= c.minRestart) this.overheated = false;
    }
    // Injection ramps in quickly and bleeds off a little slower: strong but not a kick.
    const target = this.active ? 1 : 0;
    const rate = target > this.level ? 5 : 3.5;
    this.level += Math.sign(target - this.level) * Math.min(Math.abs(target - this.level), rate * dt);
    this.justStarted = this.active && !was;
    this.justStopped = !this.active && was;
    return this.level;
  }

  refill() {
    this.tank = 1;
    this.level = 0;
    this.active = this.overheated = false;
    this.cooldown = this.regenDelay = 0;
  }
}

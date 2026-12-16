/**
 * Keyboard + gamepad input. Produces analog driving axes and edge-triggered actions.
 */
const BINDINGS = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  boost: ['ShiftLeft', 'ShiftRight'],
};
const ACTIONS = {
  camera: ['KeyC'],
  reset: ['KeyR'],
  pause: ['Escape', 'KeyP'],
  shiftUp: ['KeyE'],
  shiftDown: ['KeyQ'],
  help: ['KeyH'],
  telemetry: ['F3'],
  lookBack: ['KeyB'],
};

export class Input {
  constructor() {
    this.down = new Set();
    this.pressed = new Set(); // actions triggered since last poll
    this.usingGamepad = false;
    this.prevPad = {};
    this.uiBoost = false; // held via the on-screen BOOST button

    window.addEventListener('keydown', (e) => {
      if (e.code === 'F3' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!e.repeat) {
        for (const [action, codes] of Object.entries(ACTIONS)) {
          if (codes.includes(e.code)) this.pressed.add(action);
        }
      }
      this.down.add(e.code);
      this.usingGamepad = false;
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => this.down.clear());
  }

  key(name) {
    return BINDINGS[name].some((c) => this.down.has(c)) ? 1 : 0;
  }

  consume(action) {
    const had = this.pressed.has(action);
    this.pressed.delete(action);
    return had;
  }

  isHeld(action) {
    return ACTIONS[action].some((c) => this.down.has(c)) || !!this.padHeld?.[action];
  }

  /** Returns the current driving axes (keyboard and gamepad merged). */
  /** Gamepad rumble (if the pad supports it). strength 0..1. */
  rumble(strength, ms = 180) {
    if (!this.usingGamepad || !navigator.getGamepads) return;
    const pad = Array.from(navigator.getGamepads()).find((p) => p && p.connected);
    pad?.vibrationActuator?.playEffect?.('dual-rumble', {
      duration: ms, strongMagnitude: Math.min(1, strength), weakMagnitude: Math.min(1, strength * 0.6),
    }).catch?.(() => {});
  }

  poll() {
    let throttle = this.key('throttle');
    let brake = this.key('brake');
    let steer = this.key('right') - this.key('left');
    let handbrake = this.key('handbrake');
    let boost = !!this.key('boost') || this.uiBoost;

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && Array.from(pads).find((p) => p && p.connected);
    this.padHeld = {};
    if (pad) {
      const dz = (v, d = 0.12) => (Math.abs(v) < d ? 0 : (v - Math.sign(v) * d) / (1 - d));
      const lx = dz(pad.axes[0] || 0);
      const rt = pad.buttons[7]?.value || 0;
      const lt = pad.buttons[6]?.value || 0;
      const a = pad.buttons[0]?.pressed;
      if (Math.abs(lx) > 0 || rt > 0.05 || lt > 0.05 || a) this.usingGamepad = true;
      if (this.usingGamepad) {
        // Slight expo curve on the stick for finer control near center.
        steer = Math.sign(lx) * Math.pow(Math.abs(lx), 1.4) || steer;
        throttle = Math.max(throttle, rt);
        brake = Math.max(brake, lt);
        handbrake = Math.max(handbrake, a ? 1 : 0);
      }
      if (pad.buttons[2]?.pressed) boost = true; // X / Square
      const edge = (i, action) => {
        const p = !!pad.buttons[i]?.pressed;
        if (p && !this.prevPad[i]) this.pressed.add(action);
        this.prevPad[i] = p;
      };
      edge(3, 'camera');
      edge(9, 'pause');
      edge(5, 'shiftUp');
      edge(4, 'shiftDown');
      edge(8, 'reset');
      this.padHeld.lookBack = !!pad.buttons[1]?.pressed;
    }
    return { throttle, brake, steer, handbrake, boost, analog: this.usingGamepad };
  }
}

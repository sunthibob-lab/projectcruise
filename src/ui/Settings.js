const KEY = 'project-cruise-settings-v1';

export const DEFAULTS = {
  abs: true,
  tcs: true,
  steeringAssist: true,
  autoGearbox: true,
  units: 'kmh',
  fov: 68,
  shadows: true,
  renderScale: 1,
  volume: 0.6,
  telemetry: false,
  traffic: 'normal',
  car: 'starter',
  carColors: {},
};

/** Persistent settings with change listeners. */
export class Settings {
  constructor() {
    let stored = {};
    try {
      stored = JSON.parse(localStorage.getItem(KEY) || '{}');
    } catch {
      stored = {};
    }
    this.values = { ...DEFAULTS, ...stored };
    this.listeners = [];
  }

  get(k) {
    return this.values[k];
  }

  set(k, v) {
    this.values[k] = v;
    try {
      localStorage.setItem(KEY, JSON.stringify(this.values));
    } catch {
      /* storage unavailable (private mode) - settings stay in memory */
    }
    for (const fn of this.listeners) fn(k, v, this.values);
  }

  onChange(fn) {
    this.listeners.push(fn);
    fn(null, null, this.values);
  }
}

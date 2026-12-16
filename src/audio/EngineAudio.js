/**
 * Synthesized engine, tire and wind audio (WebAudio, no assets).
 * Must be started from a user gesture.
 */
export class EngineAudio {
  constructor() {
    this.ctx = null;
    this.volume = 0.6;
    this.profile = { cylinders: 4, tone: 1, gain: 1, sub: 0.45, bright: 0.06, rumble: 0 };
    this.wasBoosting = false;
  }

  /** Engine character for the current car (cylinder count sets the firing frequency). */
  setProfile(p = {}) {
    this.profile = { cylinders: 4, tone: 1, gain: 1, sub: 0.45, bright: 0.06, rumble: 0, ...p };
    this.applyProfile();
  }

  applyProfile() {
    if (!this.ctx) return;
    const p = this.profile, t = this.ctx.currentTime;
    const gains = [0.35, 0.3, p.bright, p.sub * 1.1];
    this.oscs.forEach((o, i) => o.gain.gain.setTargetAtTime(gains[i], t, 0.05));
    this.lfoDepth.gain.setTargetAtTime(p.rumble * 0.08, t, 0.05);
  }

  start() {
    if (this.ctx) {
      this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(ctx.destination);

    // Engine: two detuned saws + a sub sine through a lowpass whose cutoff follows load.
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.Q.value = 2.5;
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.master);
    this.oscs = [
      { type: 'sawtooth', mult: 1, gain: 0.35, detune: 0 },
      { type: 'sawtooth', mult: 0.5, gain: 0.3, detune: 7 },
      { type: 'square', mult: 2, gain: 0.06, detune: -5 },
      { type: 'sine', mult: 0.25, gain: 0.5, detune: 0 },
    ].map((o) => {
      const osc = ctx.createOscillator();
      osc.type = o.type;
      osc.detune.value = o.detune;
      const g = ctx.createGain();
      g.gain.value = o.gain;
      osc.connect(g);
      g.connect(this.engineFilter);
      osc.start();
      return { osc, mult: o.mult, gain: g };
    });
    // V8-style burble: slow amplitude wobble of the engine note.
    this.lfo = ctx.createOscillator();
    this.lfoDepth = ctx.createGain();
    this.lfoDepth.gain.value = 0;
    this.lfo.connect(this.lfoDepth);
    this.lfoDepth.connect(this.engineGain.gain);
    this.lfo.start();

    // Noise source shared by tire squeal and wind.
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const makeNoise = () => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.start();
      return src;
    };

    this.tireFilter = ctx.createBiquadFilter();
    this.tireFilter.type = 'bandpass';
    this.tireFilter.frequency.value = 1100;
    this.tireFilter.Q.value = 6;
    this.tireGain = ctx.createGain();
    this.tireGain.gain.value = 0;
    makeNoise().connect(this.tireFilter);
    this.tireFilter.connect(this.tireGain);
    this.tireGain.connect(this.master);

    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 500;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    makeNoise().connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.master);

    // Gravel / grass rumble
    this.roughFilter = ctx.createBiquadFilter();
    this.roughFilter.type = 'lowpass';
    this.roughFilter.frequency.value = 220;
    this.roughGain = ctx.createGain();
    this.roughGain.gain.value = 0;
    makeNoise().connect(this.roughFilter);
    this.roughFilter.connect(this.roughGain);
    this.roughGain.connect(this.master);

    // Nitro: high hiss + low roar, faded by boost level.
    this.noiseBuf = buf;
    this.boostHissFilter = ctx.createBiquadFilter();
    this.boostHissFilter.type = 'bandpass';
    this.boostHissFilter.frequency.value = 3200;
    this.boostHissFilter.Q.value = 0.9;
    this.boostRoarFilter = ctx.createBiquadFilter();
    this.boostRoarFilter.type = 'lowpass';
    this.boostRoarFilter.frequency.value = 260;
    this.boostGain = ctx.createGain();
    this.boostGain.gain.value = 0;
    const hiss = makeNoise();
    hiss.connect(this.boostHissFilter);
    this.boostHissFilter.connect(this.boostGain);
    const roarGain = ctx.createGain();
    roarGain.gain.value = 2.2;
    makeNoise().connect(this.boostRoarFilter);
    this.boostRoarFilter.connect(roarGain);
    roarGain.connect(this.boostGain);
    this.boostGain.connect(this.master);
    this.applyProfile();
  }

  /** Short filtered noise burst: `from`..`to` Hz sweep (nitro kick / blow-off). */
  noiseSweep(from, to, dur, vol, type = 'bandpass') {
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = type === 'bandpass' ? 1.4 : 0.7;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  boostStart() {
    this.noiseSweep(350, 2600, 0.45, 0.45);
    // Low thump as the extra fuel lights up.
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.3);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + 0.4);
  }

  boostEnd() {
    this.noiseSweep(5000, 1500, 0.3, 0.2, 'highpass'); // "pssh" blow-off
  }

  /** One-shot impact sound scaled by contact force (N). */
  crash(force) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    if (this.lastCrash && t - this.lastCrash < 0.18) return;
    this.lastCrash = t;
    const k = Math.min(1, force / 120000);
    if (k < 0.04) return;
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * 0.4);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 500 + 2500 * k;
    const g = ctx.createGain();
    g.gain.value = 0.25 + 0.75 * k;
    src.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    // Low thump
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(90, t);
    osc.frequency.exponentialRampToValueAtTime(35, t + 0.25);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.6 * k, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    osc.connect(og);
    og.connect(this.master);
    src.start(t);
    osc.start(t);
    osc.stop(t + 0.32);
  }

  /** A short burst of filtered noise with an envelope (crunch / scrape / clatter). */
  noiseBurst(dur, vol, type, freq, q = 0.8, delay = 0) {
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.02);
  }

  /** Decaying tone (metallic ring, thump, glass ping). */
  tone(freq, endFreq, dur, vol, type = 'sine', delay = 0) {
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq !== freq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /**
   * Collision sound. severity 0..1 (from the measured velocity change), kind:
   * wall | pole | vehicle | ground | object.
   */
  impact(severity, kind = 'wall') {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    if (this.lastImpact && t - this.lastImpact < 0.08) return;
    this.lastImpact = t;
    const k = Math.max(0.05, Math.min(1, severity));
    // Body: low thump whose weight grows with the hit.
    this.tone(70 + 40 * k, 30, 0.25 + 0.2 * k, 0.35 + 0.6 * k);
    // Crunch: broadband noise, brighter and longer for harder hits.
    this.noiseBurst(0.12 + 0.35 * k, 0.25 + 0.7 * k, 'lowpass', 600 + 3800 * k);
    if (k > 0.25) this.noiseBurst(0.25 + 0.3 * k, 0.25 * k, 'bandpass', 1800, 1.5, 0.04); // crumpling metal
    // Metal ring: inharmonic partials, a pole rings more, a wall less.
    if (kind !== 'ground') {
      const base = kind === 'pole' ? 310 : kind === 'vehicle' ? 190 : 150;
      const ring = (kind === 'pole' ? 0.16 : 0.08) * (0.4 + k);
      for (const [m, d] of [[1, 0.5], [2.76, 0.35], [5.4, 0.22]]) this.tone(base * m, base * m * 0.97, d + k * 0.3, ring / m, 'triangle');
    }
  }

  /** Breaking glass / plastic lenses. */
  glass(amount = 1) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.noiseBurst(0.18, 0.18 * amount, 'highpass', 4500);
    for (let i = 0; i < 7; i++) {
      const f = 2600 + Math.random() * 4200;
      this.tone(f, f, 0.08 + Math.random() * 0.18, 0.05 * amount, 'sine', Math.random() * 0.35);
    }
  }

  /** Engine dying: falling note and a final clunk. */
  engineDie() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.tone(90, 25, 1.1, 0.25, 'sawtooth');
    this.noiseBurst(0.5, 0.25, 'lowpass', 300, 0.8, 0.9);
    this.tone(55, 30, 0.3, 0.4, 'sine', 0.95);
  }

  /** Short two-tone police siren heard from `distance` metres. */
  siren(distance = 30) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const ctx = this.ctx, t = ctx.currentTime;
    const vol = 0.18 / (1 + distance / 25);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.05);
    g.gain.setValueAtTime(vol, t + 2.2);
    g.gain.linearRampToValueAtTime(0, t + 2.6);
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    for (let k = 0; k < 5; k++) {
      o.frequency.setValueAtTime(k % 2 ? 960 : 700, t + k * 0.5);
      o.frequency.linearRampToValueAtTime(k % 2 ? 700 : 960, t + k * 0.5 + 0.45);
    }
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2400;
    o.connect(lp); lp.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 2.7);
  }

  /** Car horn from a traffic car `distance` meters away. */
  horn(distance) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const vol = 0.22 / (1 + distance / 12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.02);
    g.gain.setValueAtTime(vol, t + 0.45);
    g.gain.linearRampToValueAtTime(0, t + 0.5);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    lp.connect(g);
    g.connect(this.master);
    for (const f of [370, 466]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(lp);
      o.start(t);
      o.stop(t + 0.52);
    }
  }

  setVolume(v) {
    this.volume = v;
    if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  suspend() {
    this.ctx?.suspend();
  }
  resume() {
    this.ctx?.resume();
  }

  update(vehicle) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    const rpm = vehicle.rpm;
    const thr = vehicle.drivetrain.throttleOut;
    // 4-cylinder four-stroke firing frequency = rpm / 60 * 2.
    const p = this.profile;
    const fire = (rpm / 60) * (p.cylinders / 2); // four-stroke: cylinders/2 firings per rev
    for (const o of this.oscs) o.osc.frequency.setTargetAtTime(fire * o.mult, t, 0.015);
    if (!vehicle.damage || vehicle.damage.engine > 0.95) this.lfo.frequency.setTargetAtTime(Math.max(4, fire / 8), t, 0.05);
    const nitro = vehicle.nitro ? vehicle.nitro.level : 0;
    const load = Math.min(1.3, 0.35 + 0.65 * thr + nitro * 0.3);
    this.engineFilter.frequency.setTargetAtTime((300 + rpm * 0.35 * load + thr * 600) * p.tone * (4 / p.cylinders) ** 0.35, t, 0.03);
    // Damage: a rough, uneven note; misfires cut it out; a dead engine is silent.
    const dmg = vehicle.damage;
    const health = dmg ? dmg.engine : 1;
    const dead = !vehicle.drivetrain.engineOn;
    const misfire = dmg && dmg.misfireTime > 0;
    const wear = 1 - health;
    this.lfoDepth.gain.setTargetAtTime(p.rumble * 0.08 + wear * 0.11, t, 0.05);
    if (wear > 0.05) this.lfo.frequency.setTargetAtTime(Math.max(3, fire / (6 + Math.random() * 6)), t, 0.02);
    this.oscs[2].gain.gain.setTargetAtTime(p.bright + wear * 0.12, t, 0.1); // rattly harmonics
    const eg = dead ? 0 : (0.1 + 0.16 * load + (rpm / 7000) * 0.06) * p.gain * (misfire ? 0.25 : 1);
    this.engineGain.gain.setTargetAtTime(eg, t, dead ? 0.25 : misfire ? 0.01 : 0.04);
    if (misfire && !this.wasMisfire && thr > 0.2) this.noiseBurst(0.06, 0.12, 'lowpass', 900); // backfire pop
    this.wasMisfire = misfire;

    // Nitro sounds
    const boosting = !!vehicle.nitro?.active;
    if (boosting && !this.wasBoosting) this.boostStart();
    if (!boosting && this.wasBoosting) this.boostEnd();
    this.wasBoosting = boosting;
    this.boostGain.gain.setTargetAtTime(nitro * 0.16, t, 0.06);

    let slide = 0, rough = 0, grounded = 0;
    for (const w of vehicle.wheels) {
      if (!w.contact) continue;
      grounded++;
      const paved = w.surface && (w.surface.name === 'asphalt' || w.surface.name === 'concrete' || w.surface.name === 'curb');
      if (paved) slide += Math.min(1, w.sliding * 0.9) * Math.min(1, w.load / 3000);
      else rough += 1;
    }
    slide = Math.min(1, slide / 2);
    const sp = vehicle.speed;
    this.tireGain.gain.setTargetAtTime(slide * 0.22 * Math.min(1, sp / 3), t, 0.05);
    this.tireFilter.frequency.setTargetAtTime(900 + slide * 500, t, 0.1);
    this.windGain.gain.setTargetAtTime(Math.min(0.25, sp * sp * 0.00008), t, 0.1);
    this.windFilter.frequency.setTargetAtTime(300 + sp * 20, t, 0.1);
    this.roughGain.gain.setTargetAtTime(grounded ? (rough / grounded) * Math.min(0.35, sp * 0.03) : 0, t, 0.1);
  }
}

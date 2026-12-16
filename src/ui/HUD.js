const SVGNS = 'http://www.w3.org/2000/svg';
const START = 135; // degrees (SVG, 0 = +x, clockwise)
const SWEEP = 270;

function polar(cx, cy, r, deg) {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}
function arcPath(cx, cy, r, a0, a1) {
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}
function el(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
}

/** good / moderate / severe / critical for a 0..1 health value. */
const condClass = (x) => (x >= 0.75 ? 'good' : x >= 0.5 ? 'moderate' : x >= 0.25 ? 'severe' : 'critical');

/** Speedometer / tachometer cluster, indicators and telemetry overlay. */
export class HUD {
  constructor(root, settings, redline = 7000) {
    this.settings = settings;
    this.root = root;
    this.buildGauge(redline);
    this.cameraChip = root.querySelector('#camera-chip');
    this.absChip = root.querySelector('#chip-abs');
    this.tcsChip = root.querySelector('#chip-tcs');
    this.surfaceChip = root.querySelector('#chip-surface');
    this.telemetry = root.querySelector('#telemetry');
    this.toast = root.querySelector('#toast');
    this.toastTimer = 0;
    this.buildTelemetry();
    this.frame = 0;
    // Nitro meter
    const bt = root.querySelector('#boost');
    this.boost = {
      root: bt,
      fill: bt.querySelector('.boost-fill'),
      pct: bt.querySelector('.boost-pct'),
      status: bt.querySelector('.boost-status'),
      lastPct: -1,
      lastStatus: '',
    };
    // Vehicle condition
    const ce = root.querySelector('#condition');
    this.cond = {
      root: ce,
      pct: ce.querySelector('.cond-pct'),
      status: ce.querySelector('.cond-status'),
      rows: Object.fromEntries([...ce.querySelectorAll('.cond-row')].map((r) => [r.dataset.k, { root: r, bar: r.querySelector('i'), val: r.querySelector('b') }])),
      revision: -1,
    };
    this.failureEl = root.querySelector('#failure');
    // Police pursuit
    this.pursuitEl = root.querySelector('#pursuit');
    this.pursuitBanner = root.querySelector('#pursuit-banner');
    this.pursuitBannerTimer = 0;
    this.pursuitUi = {
      units: this.pursuitEl.querySelector('.p-units'),
      esc: this.pursuitEl.querySelector('.p-bar.esc i'),
      bust: this.pursuitEl.querySelector('.p-bar.bust i'),
      on: false,
    };
  }

  /** Condition panel: overall %, status, and engine / tires / suspension / body bars. */
  updateCondition(damage) {
    const c = this.cond;
    if (damage.revision === c.revision) return;
    c.revision = damage.revision;
    const overall = damage.overall;
    const cls = damage.failed ? 'critical' : condClass(overall);
    c.root.className = cls;
    c.pct.textContent = `${Math.round(overall * 100)}%`;
    c.status.textContent = damage.failed ? `DISABLED · ${damage.failReason}` : damage.level.label;
    const vals = { engine: damage.engine, tires: damage.tireHealth, suspension: damage.suspHealth, body: damage.bodyHealth };
    for (const [k, v] of Object.entries(vals)) {
      const r = c.rows[k];
      r.root.className = `cond-row ${condClass(v)}`;
      r.bar.style.transform = `scaleX(${Math.max(0, v).toFixed(3)})`;
      r.val.textContent = Math.round(v * 100);
    }
  }

  flashCondition() {
    const el = this.cond.root;
    el.classList.remove('hit');
    void el.offsetWidth;
    el.classList.add('hit');
  }

  showFailure(reason) {
    this.failureEl.querySelector('.fail-reason').textContent = reason;
    this.failureEl.classList.add('show');
  }

  hideFailure() {
    this.failureEl.classList.remove('show');
  }

  get failureShown() {
    return this.failureEl.classList.contains('show');
  }

  updateBoost(nitro) {
    const b = this.boost;
    const pct = nitro.percent;
    if (pct !== b.lastPct) {
      b.fill.style.transform = `scaleX(${nitro.tank.toFixed(3)})`;
      b.pct.textContent = `${pct}%`;
      b.lastPct = pct;
    }
    const st = nitro.status;
    let text;
    if (st === 'active') text = 'BOOSTING';
    else if (st === 'cooldown') text = `OVERHEATED ${nitro.cooldown.toFixed(1)}s`;
    else if (nitro.overheated) text = 'RECHARGING';
    else if (st === 'full') text = 'READY · HOLD SHIFT';
    else if (st === 'recharging') text = 'RECHARGING';
    else text = 'READY';
    if (text !== b.lastStatus) {
      b.status.textContent = text;
      b.lastStatus = text;
    }
    b.root.classList.toggle('active', st === 'active');
    b.root.classList.toggle('locked', nitro.overheated);
    b.root.classList.toggle('low', !nitro.overheated && nitro.tank < 0.25);
  }

  /** Rebuild the tachometer for a car's rev range. */
  setRedline(redline, limiter = redline + 300) {
    this.maxRpm = Math.ceil((limiter + 200) / 1000) * 1000;
    this.buildGauge(redline);
  }

  buildGauge(redline) {
    const MAX_RPM = (this.maxRpm ||= 8000);
    const host = this.root.querySelector('#gauge');
    host.replaceChildren();
    const svg = el('svg', { viewBox: '0 0 240 240', width: '100%', height: '100%' }, host);
    const cx = 120, cy = 120;
    el('circle', { cx, cy, r: 112, fill: 'rgba(10,14,20,0.55)', stroke: 'rgba(255,255,255,0.08)', 'stroke-width': 2 }, svg);
    // RPM track
    el('path', { d: arcPath(cx, cy, 100, START, START + SWEEP), stroke: 'rgba(255,255,255,0.12)', 'stroke-width': 10, fill: 'none', 'stroke-linecap': 'round' }, svg);
    const redA = START + (redline / MAX_RPM) * SWEEP;
    el('path', { d: arcPath(cx, cy, 100, redA, START + SWEEP), stroke: 'rgba(255,60,60,0.45)', 'stroke-width': 10, fill: 'none' }, svg);
    this.rpmArc = el('path', { d: arcPath(cx, cy, 100, START, START + 1), stroke: '#4fd1ff', 'stroke-width': 10, fill: 'none', 'stroke-linecap': 'round' }, svg);
    // Ticks + labels
    for (let k = 0; k <= MAX_RPM / 1000; k++) {
      const a = START + (k * 1000 / MAX_RPM) * SWEEP;
      const [x0, y0] = polar(cx, cy, 88, a);
      const [x1, y1] = polar(cx, cy, 80, a);
      el('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: k * 1000 >= redline ? '#ff5050' : 'rgba(255,255,255,0.7)', 'stroke-width': 2 }, svg);
      const [tx, ty] = polar(cx, cy, 68, a);
      const t = el('text', { x: tx, y: ty + 4, 'text-anchor': 'middle', 'font-size': 11, fill: 'rgba(255,255,255,0.6)', 'font-family': 'inherit' }, svg);
      t.textContent = k;
    }
    for (let k = 0; k < MAX_RPM / 500; k++) {
      if (k % 2 === 0) continue;
      const a = START + (k * 500 / MAX_RPM) * SWEEP;
      const [x0, y0] = polar(cx, cy, 88, a);
      const [x1, y1] = polar(cx, cy, 84, a);
      el('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: 'rgba(255,255,255,0.35)', 'stroke-width': 1.5 }, svg);
    }
    // Needle
    this.needle = el('g', {}, svg);
    el('path', { d: `M ${cx - 3} ${cy} L ${cx} ${cy - 92} L ${cx + 3} ${cy} Z`, fill: '#ff6a3d' }, this.needle);
    el('circle', { cx, cy, r: 6, fill: '#ff6a3d' }, svg);
    // Digital speed + gear
    this.speedText = el('text', { x: cx, y: cy + 46, 'text-anchor': 'middle', 'font-size': 40, 'font-weight': 700, fill: '#fff', 'font-family': 'inherit' }, svg);
    this.unitText = el('text', { x: cx, y: cy + 62, 'text-anchor': 'middle', 'font-size': 11, fill: 'rgba(255,255,255,0.55)', 'letter-spacing': 2, 'font-family': 'inherit' }, svg);
    this.gearText = el('text', { x: cx, y: cy + 98, 'text-anchor': 'middle', 'font-size': 26, 'font-weight': 700, fill: '#4fd1ff', 'font-family': 'inherit' }, svg);
    this.cx = cx;
    this.cy = cy;
    this.shiftLight = this.root.querySelector('#shift-light');
    this.redline = redline;
  }

  buildTelemetry() {
    this.wheelEls = [];
    const grid = this.telemetry.querySelector('.wheels');
    ['FL', 'FR', 'RL', 'RR'].forEach((name) => {
      const d = document.createElement('div');
      d.className = 'wheel';
      d.innerHTML = `<div class="wname">${name}</div><div class="bar"><div class="fill"></div></div><div class="wtext"></div>`;
      grid.appendChild(d);
      this.wheelEls.push({ fill: d.querySelector('.fill'), text: d.querySelector('.wtext'), root: d });
    });
    this.gDot = this.telemetry.querySelector('.gdot');
    this.telText = this.telemetry.querySelector('.ttext');
  }

  /** Police pursuit panel: { active, escape (0-1), busted (0-1), cars: Set } */
  setPursuit(p) {
    const u = this.pursuitUi;
    if (p.active !== u.on) {
      u.on = p.active;
      this.pursuitEl.classList.toggle('show', p.active);
    }
    if (!p.active) return;
    u.esc.style.transform = `scaleX(${p.escape.toFixed(3)})`;
    u.bust.style.transform = `scaleX(${p.busted.toFixed(3)})`;
    const n = p.cars.size;
    const t = `${n} UNIT${n === 1 ? '' : 'S'}`;
    if (u.units.textContent !== t) u.units.textContent = t;
  }

  showPursuitResult(outcome) {
    const busted = outcome === 'busted';
    this.pursuitBanner.className = 'show ' + (busted ? 'busted' : 'escaped');
    this.pursuitBanner.innerHTML = busted ? 'BUSTED<small>The police have you. Drive on when you are ready.</small>' : 'ESCAPED<small>You lost the police.</small>';
    this.pursuitBannerTimer = 3.2;
  }

  showToast(msg) {
    this.toast.textContent = msg;
    this.toast.classList.add('show');
    this.toastTimer = 1.6;
  }

  update(dt, vehicle, cameraLabel, fps) {
    this.frame++;
    const mph = this.settings.get('units') === 'mph';
    const speed = Math.abs(vehicle.forwardSpeed) * (mph ? 2.23694 : 3.6);
    const rpm = vehicle.rpm;
    const a = START + Math.min(1, rpm / this.maxRpm) * SWEEP;
    this.rpmArc.setAttribute('d', arcPath(this.cx, this.cy, 100, START, Math.max(START + 0.5, a)));
    this.rpmArc.setAttribute('stroke', rpm > this.redline - 400 ? '#ff4d4d' : '#4fd1ff');
    this.needle.setAttribute('transform', `rotate(${a + 90} ${this.cx} ${this.cy})`);
    this.speedText.textContent = Math.round(speed);
    this.unitText.textContent = mph ? 'MPH' : 'KM/H';
    const dtr = vehicle.drivetrain;
    this.gearText.textContent = dtr.isShifting ? '·' : vehicle.gearLabel;
    this.shiftLight.classList.toggle('on', rpm > this.redline - 350 && dtr.gear > 0);

    this.cameraChip.textContent = `CAM · ${cameraLabel}`;
    this.updateBoost(vehicle.nitro);
    if (vehicle.damage) this.updateCondition(vehicle.damage);
    this.absChip.classList.toggle('active', vehicle.absActive);
    this.absChip.classList.toggle('off', !vehicle.assists.abs);
    this.tcsChip.classList.toggle('active', vehicle.tcsActive);
    this.tcsChip.classList.toggle('off', !vehicle.assists.tcs);
    const surf = vehicle.wheels.find((w) => w.contact)?.surface?.name;
    this.surfaceChip.textContent = surf ? surf.toUpperCase() : 'AIRBORNE';

    if (this.pursuitBannerTimer > 0) {
      this.pursuitBannerTimer -= dt;
      if (this.pursuitBannerTimer <= 0) this.pursuitBanner.classList.remove('show');
    }
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toast.classList.remove('show');
    }

    if (this.settings.get('telemetry') && this.frame % 3 === 0) {
      this.telemetry.classList.add('show');
      const maxLoad = 8000;
      vehicle.wheels.forEach((w, i) => {
        const e = this.wheelEls[i];
        e.fill.style.height = `${Math.min(100, (w.load / maxLoad) * 100)}%`;
        e.fill.style.background = w.sliding > 0.05 ? '#ff6a3d' : '#4fd1ff';
        e.text.innerHTML = `${(w.load / 1000).toFixed(1)} kN<br>sr ${w.slipRatio.toFixed(2)}<br>sa ${((w.slipAngle * 180) / Math.PI).toFixed(1)}°<br>${w.surface ? w.surface.name : '—'}`;
      });
      const la = vehicle.localAccel;
      const gx = Math.max(-1.5, Math.min(1.5, la.x / 9.81));
      const gz = Math.max(-1.5, Math.min(1.5, la.z / 9.81));
      this.gDot.style.transform = `translate(${gx * 30}px, ${gz * 30}px)`;
      this.telText.innerHTML =
        `${fps.toFixed(0)} fps · ${Math.round(rpm)} rpm · thr ${(vehicle.throttle * 100).toFixed(0)}% · brk ${(vehicle.brake * 100).toFixed(0)}%<br>` +
        `steer ${((vehicle.steerAngle * 180) / Math.PI).toFixed(1)}° · body slip ${((vehicle.bodySlipAngle * 180) / Math.PI).toFixed(1)}° · lat ${(la.x / 9.81).toFixed(2)}g · long ${(-la.z / 9.81).toFixed(2)}g`;
    } else if (!this.settings.get('telemetry')) {
      this.telemetry.classList.remove('show');
    }
  }
}

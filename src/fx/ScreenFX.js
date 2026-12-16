/**
 * Screen-space speed effects, kept subtle so they never hide the road:
 *  - speed lines streaking from the screen edges at high speed (stronger under nitro),
 *  - a soft blue/orange vignette while the nitro is firing.
 * Drawn on a 2D canvas over the WebGL view at CSS-pixel resolution (cheap).
 */
const COUNT = 46;

export class ScreenFX {
  constructor(canvas, vignette) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.vignette = vignette;
    this.strength = 0;
    this.cleared = true;
    this.lastVignette = -1;
    this.lines = Array.from({ length: COUNT }, () => this.spawn({}, true));
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  spawn(l, initial = false) {
    l.angle = Math.random() * Math.PI * 2;
    l.r = initial ? 0.45 + Math.random() * 0.6 : 0.42 + Math.random() * 0.2;
    l.speed = 0.6 + Math.random() * 0.9;
    l.len = 0.08 + Math.random() * 0.14;
    l.width = 1 + Math.random() * 1.6;
    return l;
  }

  resize() {
    this.w = this.canvas.width = window.innerWidth;
    this.h = this.canvas.height = window.innerHeight;
    this.cleared = false;
  }

  /** @param kmh vehicle speed, @param boost nitro level 0..1, @param enabled false hides everything (menus) */
  update(dt, kmh, boost, enabled = true) {
    const speedPart = Math.min(1, Math.max(0, (kmh - 110) / 130)) * 0.55;
    const target = enabled ? Math.min(1, speedPart + boost * 0.65 * Math.min(1, kmh / 60)) : 0;
    this.strength += (target - this.strength) * Math.min(1, dt * 4);

    const vig = enabled ? Math.round(boost * 100) / 100 : 0;
    if (vig !== this.lastVignette) {
      this.vignette.style.opacity = (vig * 0.85).toFixed(2);
      this.lastVignette = vig;
    }

    const g = this.ctx;
    if (this.strength < 0.015) {
      if (!this.cleared) {
        g.clearRect(0, 0, this.w, this.h);
        this.cleared = true;
      }
      return;
    }
    this.cleared = false;
    g.clearRect(0, 0, this.w, this.h);
    const cx = this.w / 2, cy = this.h * 0.46;
    const R = Math.hypot(this.w, this.h) / 2;
    const s = this.strength;
    g.lineCap = 'round';
    g.strokeStyle = boost > 0.2 ? 'rgb(200,230,255)' : 'rgb(255,255,255)';
    for (const l of this.lines) {
      l.r += dt * l.speed * (0.5 + s * 1.6);
      if (l.r > 1.15) this.spawn(l);
      // Fade in away from the centre so the driving view stays clean.
      const edge = Math.min(1, Math.max(0, (l.r - 0.45) / 0.3));
      const a = s * 0.42 * edge;
      if (a < 0.01) continue;
      const r0 = l.r * R, r1 = (l.r + l.len * (0.5 + s)) * R;
      const dx = Math.cos(l.angle), dy = Math.sin(l.angle);
      g.globalAlpha = a;
      g.lineWidth = l.width;
      g.beginPath();
      g.moveTo(cx + dx * r0, cy + dy * r0);
      g.lineTo(cx + dx * r1, cy + dy * r1);
      g.stroke();
    }
    g.globalAlpha = 1;
  }
}

import * as THREE from 'three';
import { conditionOf } from '../vehicle/Damage.js';
import { CarVisual } from '../vehicle/CarVisual.js';
import { CARS, CAR_BY_ID, restHeight } from '../vehicle/Cars.js';
import { carRatings } from '../vehicle/ratings.js';

const hex = (n) => `#${n.toString(16).padStart(6, '0')}`;
const easeOut = (t) => 1 - (1 - t) ** 3;
const easeIn = (t) => t * t * t;
const PLATFORM_TOP = 0.14;

/**
 * Garage: browse the five cars on a turntable, pick a colour, see measured
 * performance, and drive. Renders its own small scene into the game's canvas
 * while open (the game is paused, so the city isn't drawn at the same time).
 */
export class Garage {
  constructor(root, settings, handlers) {
    this.root = root;
    this.el = root.querySelector('#garage');
    this.settings = settings;
    this.handlers = handlers; // { onDrive(id, color), onBack(), getDamage(id), onRepair(id) }
    this.isOpen = false;
    this.index = Math.max(0, CARS.findIndex((c) => c.id === settings.get('car')));
    this.visuals = new Map();
    this.spin = -0.6;
    this.dragging = false;
    this.anim = null; // { from, to, dir, t }
    this.buildScene();
    this.bindUI();
  }

  // ---------------------------------------------------------------- scene
  buildScene() {
    const scene = (this.scene = new THREE.Scene());
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(60, 24, 12),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: { top: { value: new THREE.Color(0x0e1830) }, bottom: { value: new THREE.Color(0x2a4b6e) } },
        vertexShader: 'varying float vy; void main(){ vy = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying float vy; void main(){ gl_FragColor = vec4(mix(bottom, top, smoothstep(-0.1, 0.6, vy)), 1.0); }',
      }),
    );
    scene.add(sky);
    scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x2a2f3a, 1.3));
    const key = new THREE.DirectionalLight(0xfff2e0, 2.6);
    key.position.set(4, 8, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 1, far: 20 });
    key.shadow.bias = -0.0005;
    scene.add(key);
    const rimL = new THREE.DirectionalLight(0x4fd1ff, 1.4);
    rimL.position.set(-6, 3, -4);
    const rimR = new THREE.DirectionalLight(0xff8a4f, 1.0);
    rimR.position.set(6, 2, -5);
    scene.add(rimL, rimR);

    const floor = new THREE.Mesh(new THREE.CircleGeometry(30, 40), new THREE.MeshStandardMaterial({ color: 0x1a2232, roughness: 0.9 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.55, PLATFORM_TOP, 40), new THREE.MeshStandardMaterial({ color: 0x2c3446, roughness: 0.55, metalness: 0.3, flatShading: true }));
    deck.position.y = PLATFORM_TOP / 2;
    deck.receiveShadow = true;
    scene.add(deck);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.47, 0.03, 6, 64), new THREE.MeshBasicMaterial({ color: 0x4fd1ff }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = PLATFORM_TOP;
    scene.add(ring);
    // Low-poly backdrop pillars for some depth.
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x223049, roughness: 0.8, flatShading: true });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.3;
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.6, 7, 6), pillarMat);
      p.position.set(Math.cos(a) * 16, 3.5, Math.sin(a) * 16);
      scene.add(p);
    }
    this.turntable = new THREE.Group();
    scene.add(this.turntable);
    this.camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200);
  }

  visualFor(id) {
    if (!this.visuals.has(id)) {
      const cfg = CAR_BY_ID[id];
      const v = new CarVisual(null, this.colorFor(id), cfg);
      v.group.position.y = PLATFORM_TOP + restHeight(cfg);
      v.group.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      this.visuals.set(id, v);
    }
    return this.visuals.get(id);
  }

  colorFor(id) {
    const saved = this.settings.get('carColors') || {};
    return saved[id] ?? CAR_BY_ID[id].colors[0];
  }

  get car() {
    return CARS[this.index];
  }

  // ---------------------------------------------------------------- UI
  bindUI() {
    const q = (s) => this.el.querySelector(s);
    this.ui = {
      name: q('.g-name'), tagline: q('.g-tagline'), count: q('.g-count'), stats: q('.g-stats'),
      colors: q('.g-colors'), info: q('.g-info'), drive: q('#g-drive'), dots: q('.g-dots'),
      cond: q('.g-cond'), condText: q('.g-cond-text'), repair: q('#g-repair'),
    };
    this.ui.repair.onclick = () => {
      this.handlers.onRepair?.(this.car.id);
      this.renderInfo();
    };
    q('#g-prev').onclick = () => this.browse(-1);
    q('#g-next').onclick = () => this.browse(1);
    q('#g-back').onclick = () => this.back();
    this.ui.drive.onclick = () => this.drive();
    this.ui.dots.innerHTML = CARS.map((c, i) => `<button class="g-dot" data-i="${i}" aria-label="${c.name}"></button>`).join('');
    this.ui.dots.onclick = (e) => {
      const i = e.target.dataset?.i;
      if (i !== undefined) this.browse(Number(i) - this.index);
    };
    // Drag the car around on the turntable.
    const stage = q('.g-stage');
    stage.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.dragX = e.clientX;
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.spin += (e.clientX - this.dragX) * 0.01;
      this.dragX = e.clientX;
    });
    const end = () => (this.dragging = false);
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.browse(-1);
      else if (e.code === 'ArrowRight' || e.code === 'KeyD') this.browse(1);
      else if (e.code === 'Enter') this.drive();
    });
  }

  renderInfo() {
    const car = this.car;
    const r = carRatings(car);
    const mph = this.settings.get('units') === 'mph';
    const top = mph ? `${Math.round(r.topSpeed.kmh / 1.609)} mph` : `${r.topSpeed.kmh} km/h`;
    const rows = [
      ['Top speed', top, r.topSpeed.rating],
      ['Acceleration', `${r.acceleration.value.toFixed(1)} s <small>0–100 km/h</small>`, r.acceleration.rating],
      ['Handling', `${r.handling.value.toFixed(2)} g <small>grip</small>`, r.handling.rating],
      ['Braking', `${r.braking.value.toFixed(1)} m <small>100–0 km/h</small>`, r.braking.rating],
      ['Boost', `+${r.boost.value}% <small>${car.boost.duration.toFixed(1)} s tank</small>`, r.boost.rating],
      ['Off-road', `${r.offroad.value.toFixed(2)} g <small>on grass</small>`, r.offroad.rating],
    ];
    const ui = this.ui;
    ui.name.textContent = car.name;
    ui.tagline.textContent = `${car.tagline} · ${car.drive}`;
    ui.count.textContent = `${this.index + 1} / ${CARS.length}`;
    ui.stats.innerHTML = rows.map(([label, value, rating]) => `
      <div class="g-stat">
        <div class="g-stat-top"><span>${label}</span><b>${value}</b></div>
        <div class="g-bar"><i style="width:${rating * 10}%"></i></div>
      </div>`).join('');
    // Condition (damage carried over from driving) and the preview car's dents.
    const state = this.handlers.getDamage?.(car.id) || null;
    const cond = conditionOf(state);
    ui.cond.className = `g-cond ${cond.level.key}${cond.overall > 0.999 ? ' intact' : ''}`;
    ui.condText.innerHTML = `Condition <b>${Math.round(cond.overall * 100)}%</b> · ${cond.failed ? 'Disabled' : cond.level.label}`;
    const vis = this.visualFor(car.id);
    vis.damage.apply(state);
    vis.damage.update();
    const current = this.colorFor(car.id);
    ui.colors.innerHTML = car.colors.map((c) => `<button class="g-swatch${c === current ? ' on' : ''}" data-c="${c}" style="--c:${hex(c)}" aria-label="Colour ${hex(c)}"></button>`).join('');
    ui.colors.onclick = (e) => {
      const c = e.target.dataset?.c;
      if (c === undefined) return;
      this.setColor(Number(c));
    };
    for (const [i, d] of [...ui.dots.children].entries()) d.classList.toggle('on', i === this.index);
    const equipped = this.settings.get('car') === car.id;
    ui.drive.textContent = this.mode === 'pause' && !equipped ? 'Select & drive' : 'Drive';
    // Restart the fade/slide-in transition of the info panel.
    ui.info.classList.remove('enter');
    void ui.info.offsetWidth;
    ui.info.classList.add('enter');
  }

  setColor(c) {
    const id = this.car.id;
    const saved = { ...(this.settings.get('carColors') || {}), [id]: c };
    this.settings.set('carColors', saved);
    this.visualFor(id).setColor(c);
    for (const b of this.ui.colors.children) b.classList.toggle('on', Number(b.dataset.c) === c);
  }

  browse(step) {
    if (!step) return;
    const from = this.visualFor(this.car.id);
    this.index = (this.index + step + CARS.length) % CARS.length;
    const to = this.visualFor(this.car.id);
    if (from !== to) {
      if (this.anim) this.turntable.remove(this.anim.from.group);
      this.anim = { from, to, dir: Math.sign(step), t: 0 };
      this.turntable.add(to.group);
    }
    this.renderInfo();
  }

  // ---------------------------------------------------------------- open / close
  /** @param mode 'start' (from the title screen) or 'pause' (from the pause menu) */
  open(mode) {
    this.mode = mode;
    this.isOpen = true;
    this.index = Math.max(0, CARS.findIndex((c) => c.id === this.settings.get('car')));
    this.turntable.clear();
    this.anim = null;
    const v = this.visualFor(this.car.id);
    v.group.position.x = 0;
    this.turntable.add(v.group);
    this.el.classList.add('show');
    this.root.classList.add('garage-mode');
    this.renderInfo();
  }

  close() {
    this.isOpen = false;
    this.el.classList.remove('show');
    this.root.classList.remove('garage-mode');
  }

  back() {
    this.close();
    this.handlers.onBack(this.mode);
  }

  drive() {
    const id = this.car.id;
    this.close();
    this.handlers.onDrive(id, this.colorFor(id), this.mode);
  }

  // ---------------------------------------------------------------- per frame
  render(renderer, dt) {
    if (!this.dragging) this.spin += dt * 0.25;
    this.turntable.rotation.y = this.spin;
    if (this.anim) {
      const a = this.anim;
      a.t += dt / 0.55;
      const t = Math.min(1, a.t);
      // Old car slides off the deck, the new one rolls in from the other side.
      const outT = Math.min(1, t * 2), inT = Math.max(0, t * 2 - 1);
      const side = new THREE.Vector3(-a.dir * 9, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.spin);
      a.from.group.position.x = side.x * easeIn(outT);
      a.from.group.position.z = side.z * easeIn(outT);
      a.to.group.position.x = -side.x * (1 - easeOut(inT));
      a.to.group.position.z = -side.z * (1 - easeOut(inT));
      a.to.group.visible = inT > 0;
      if (t >= 1) {
        this.turntable.remove(a.from.group);
        a.to.group.position.set(0, a.to.group.position.y, 0);
        a.to.group.visible = true;
        this.anim = null;
      }
    }
    // Frame the car beside the info panel on wide screens, above it on narrow ones.
    const w = window.innerWidth, h = window.innerHeight;
    const cam = this.camera;
    cam.aspect = w / h;
    const car = this.car;
    const size = car.chassisHalfExtents[2] * 2;
    const dist = 9.6 + (size - 4.3) * 1.4;
    cam.position.set(dist * 0.8, 2.1 + (size - 4.3) * 0.2, dist * 0.6);
    cam.lookAt(0, 0.55, 0);
    if (w > 900) cam.setViewOffset(w, h, -Math.min(260, w * 0.17), h * 0.03, w, h);
    else cam.setViewOffset(w, h, 0, h * 0.2, w, h);
    cam.updateProjectionMatrix();
    renderer.render(this.scene, cam);
  }
}

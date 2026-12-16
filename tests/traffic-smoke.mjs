// Combined browser test of the traffic update (needs `npm run dev`): everything runs together in
// the real game page — 45 AI cars of all types, pedestrians, parked cars and lay-bys, lane markings,
// buses at bus stops, a police pursuit with its HUD, and simplified <-> full physics switching while
// the player drives at speed. Screenshots go to tests/tmp.
//
// PERFORMANCE NOTE: headless Chromium here renders with SwiftShader (software GL). The frame rate it
// reports is NOT representative of a real GPU and is printed only as "software". The CPU-side
// simulation timings (JavaScript: AI, physics, pedestrians, instance updates) are measured separately
// and are independent of the renderer.
import { createRequire } from 'module';
import { mkdirSync } from 'fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const url = process.env.URL || 'http://localhost:5173/';
const outDir = process.env.OUT || 'tests/tmp';
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/GL Driver Message/.test(m.text())) errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); if (!ok) failures++; };
const shot = (name) => page.screenshot({ path: `${outDir}/${name}.png` });
const sleep = (ms) => page.waitForTimeout(ms);

await page.goto(url);
await page.waitForSelector('#btn-start:not([disabled])', { timeout: 60000 });
await page.evaluate(() => { try { localStorage.clear(); } catch {} });
await page.click('#btn-start');
await sleep(500);

// ---- which renderer are we on? ----
const gpu = await page.evaluate(() => {
  const g = window.__cruise, gl = g.renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
});
const software = /swiftshader|software|llvmpipe|basic render/i.test(gpu);
console.log(`renderer: ${gpu} -> ${software ? 'SOFTWARE rendering: frame rates below are not real-GPU numbers' : 'hardware rendering'}`);

// ---- set up: busy city, instrumentation ----
await page.evaluate(() => {
  const g = window.__cruise;
  g.traffic.setDensity(45);
  g.traffic.fill();
  const L = g.city.roadLines;
  g.vehicle.body.setTranslation({ x: L[3] + 6, y: 1.2, z: L[3] + 30 }, true);
  g.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  const T = (window.__T = { frames: 0, t: {} });
  const wrap = (obj, name, key) => { const f = obj[name].bind(obj); obj[name] = (...a) => { const t0 = performance.now(); const r = f(...a); T.t[key] = (T.t[key] || 0) + performance.now() - t0; return r; }; };
  wrap(g.traffic, 'update', 'traffic AI + spawning'); wrap(g.traffic, 'preStep', 'traffic vehicle step'); wrap(g.traffic, 'postStep', 'traffic post-step');
  wrap(g.peds, 'update', 'pedestrians update'); wrap(g.peds, 'render', 'pedestrians instances'); wrap(g.trafficRenderer, 'update', 'traffic instances');
  wrap(g.physics, 'step', 'rapier world step');
  const raf = () => { T.frames++; requestAnimationFrame(raf); };
  requestAnimationFrame(raf);
  window.__busEvents = []; window.__pursuitEvents = [];
  const prev = g.traffic.onBusStop;
  g.traffic.onBusStop = (car, type, stop, d) => { window.__busEvents.push({ type, t: performance.now() }); prev?.(car, type, stop, d); };
  const prevP = g.traffic.onPursuit;
  g.traffic.onPursuit = (e, d) => { window.__pursuitEvents.push({ e, ...d }); prevP?.(e, d); };
});
await sleep(8000);

// ---- 1. city dressing: lay-bys, parked cars, markings, props ----
const city = await page.evaluate(() => {
  const g = window.__cruise;
  const inst = g.city.parked.renderer.styles;
  let drawn = 0; for (const st of Object.values(inst)) drawn += st.paint.count;
  return { bays: g.city.layBys.length, parked: g.city.parked.cars.length, drawn, shelters: g.city.roadProps.busStops.length, props: g.city.roadProps.count };
});
console.log('city:', JSON.stringify(city));
check('lay-bys carved into the sidewalks', city.bays >= 50, `${city.bays}`);
check('parked cars placed and drawn', city.parked >= 60 && city.drawn === city.parked, `${city.parked} cars, ${city.drawn} drawn`);
check('bus stops with shelters and signs', city.shelters >= 15 && city.props > 100, `${city.shelters} stops, ${city.props} sign poles`);
await shot('smoke-1-city');

// ---- 2. traffic + pedestrians running together ----
await sleep(12000);
let info = await page.evaluate(() => {
  const g = window.__cruise, t = g.traffic, types = {};
  for (const c of t.cars) types[c.style] = (types[c.style] || 0) + 1;
  return { cars: t.cars.length, types, lite: t.stats.lite, full: t.stats.full, accidents: t.stats.accidents, peds: g.peds.stats, recycled: t.stats.recycled };
});
console.log('traffic:', JSON.stringify(info));
check('45 cars alive with at least 5 vehicle types', info.cars >= 44 && Object.keys(info.types).length >= 5, JSON.stringify(info.types));
check('pedestrians cross at crosswalks', info.peds.crossings > 0, JSON.stringify(info.peds));
check('simplified physics in use for distant cars', info.lite > 0 && info.full > 0, `${info.full} full / ${info.lite} simplified`);
await shot('smoke-2-traffic');

// ---- 3. bus at a bus stop, passengers ----
const busInfo = await page.evaluate(() => {
  const g = window.__cruise, t = g.traffic;
  const bs = g.city.roadProps.busStops[4];
  const L = g.city.roadLines;
  // park the player on the road beside the shelter, a bus arrives from 24 m upstream
  const pos = bs.along - bs.dir * 24;
  const cross = bs.axis === 'z' ? L[bs.r] - bs.dir * 6 : L[bs.r] + bs.dir * 6;
  const x = bs.axis === 'z' ? cross : pos, z = bs.axis === 'z' ? pos : cross;
  const v = g.vehicle;
  const px = bs.axis === 'z' ? L[bs.r] - bs.dir * 2 : bs.along - bs.dir * 18, pz = bs.axis === 'z' ? bs.along - bs.dir * 18 : L[bs.r] + bs.dir * 2;
  v.body.setTranslation({ x: px - (bs.axis === 'z' ? 3 : 0), y: 1.2, z: pz }, true);
  v.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
  v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  const bus = t.spawnAt({ start: { axis: bs.axis, r: bs.r, dir: bs.dir, lane: 1, pos }, x, z, yaw: Math.atan2(bs.axis === 'x' ? -bs.dir : 0, bs.axis === 'z' ? -bs.dir : 0) }, 'bus', 'normal');
  window.__bus = bus;
  // a few walkers waiting at the shelter
  g.peds.peds.slice(0, 5).forEach((p, i) => { p.pos.set(bs.x - 1.2 + i * 0.7, 0.15, bs.z + (bs.axis === 'z' ? 3 : 0)); g.peds.attach(p); });
  g.cameraRig.mode = 'far';
  return { stop: bs };
});
await page.waitForFunction(() => window.__busEvents.some((e) => e.type === 'arrive'), null, { timeout: 90000, polling: 250 }).catch(() => {});
await sleep(2500);
await shot('smoke-3-bus-stop');
const bus = await page.evaluate(() => {
  const g = window.__cruise, states = {};
  for (const p of g.peds.peds) states[p.state] = (states[p.state] || 0) + 1;
  return { arrived: window.__busEvents.filter((e) => e.type === 'arrive').length, hazards: window.__bus.driver.dwelling, speed: window.__bus.vehicle.speed, states };
});
console.log('bus:', JSON.stringify(bus));
check('bus reaches its stop and dwells (hazards on)', bus.arrived >= 1 && bus.speed < 0.5 && bus.hazards, JSON.stringify({ arrived: bus.arrived, speed: bus.speed }));
await page.waitForFunction(() => window.__busEvents.some((e) => e.type === 'depart'), null, { timeout: 60000, polling: 250 }).catch(() => {});
const departed = await page.evaluate(() => window.__busEvents.some((e) => e.type === 'depart'));
check('bus drives off again after its stop', departed);

// ---- 4. police pursuit ----
await page.evaluate(() => {
  const g = window.__cruise, t = g.traffic, L = g.city.roadLines;
  g.cameraRig.mode = 'chase';
  const v = g.vehicle;
  v.body.setTranslation({ x: L[3] + 6, y: 1.2, z: L[3] + 30 }, true);
  v.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
  v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  // make sure a cruiser is around: one 120 m up the road
  const cop = t.spawnAt({ start: { axis: 'z', r: 3, dir: 1, lane: 1, pos: L[3] + 150 }, x: L[3] - 6, z: L[3] + 150, yaw: Math.PI }, 'police', 'normal');
  window.__cop = cop;
  t.violationCooldown = 0;
  t.reportViolation('red light');
});
await sleep(1500);
const hud = await page.evaluate(() => ({ shown: document.querySelector('#pursuit').classList.contains('show'), units: document.querySelector('.p-units').textContent, active: window.__cruise.traffic.pursuit.active, siren: [...window.__cruise.traffic.pursuit.cars].some((c) => c.siren) }));
check('pursuit starts and the HUD indicator shows', hud.active && hud.shown && hud.siren, JSON.stringify(hud));
await shot('smoke-4-pursuit');
await page.waitForFunction(() => window.__pursuitEvents.some((e) => e.e === 'end'), null, { timeout: 120000, polling: 300 }).catch(() => {});
const end = await page.evaluate(() => ({ events: window.__pursuitEvents.map((e) => e.e + (e.outcome ? ':' + e.outcome : '')), banner: document.querySelector('#pursuit-banner').className, text: document.querySelector('#pursuit-banner').textContent, copSiren: window.__cruise.traffic.cars.some((c) => c.siren), hudShown: document.querySelector('#pursuit').classList.contains('show') }));
console.log('pursuit end:', JSON.stringify(end));
check('stopping next to the police ends the pursuit (busted) with a banner', end.events.includes('end:busted') && /show/.test(end.banner) && /BUSTED/.test(end.text), JSON.stringify(end));
check('sirens and HUD switch off afterwards', !end.copSiren && !end.hudShown);
await shot('smoke-5-busted');

// ---- 5. simplified <-> full physics switching while driving at speed ----
const sw = await page.evaluate(async () => {
  const g = window.__cruise, t = g.traffic, L = g.city.roadLines, v = g.vehicle;
  // Put the player on the ring road and drive north at 45 m/s through the traffic for ~12 s.
  v.body.setTranslation({ x: L[6] - 2, y: 1.2, z: L[6] - 20 }, true);
  v.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
  v.body.setLinvel({ x: 0, y: 0, z: -45 }, true);
  const rec = new Map(); let frames = 0, switches = 0;
  const worst = { ratio: 0, yaw: 0, dy: 0 };
  const qyaw = (q) => Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
  const t0 = performance.now();
  await new Promise((res) => {
    const tick = () => {
      frames++;
      for (const c of t.cars) {
        const p = c.vehicle.position, d = c.driver;
        const r = rec.get(c) || { lite: d.lite, hist: [] };
        if (r.prev) {
          const dist = Math.hypot(p.x - r.prev.x, p.z - r.prev.z), dyaw = Math.abs(Math.atan2(Math.sin(qyaw(c.vehicle.quaternion) - r.prev.yaw), Math.cos(qyaw(c.vehicle.quaternion) - r.prev.yaw)));
          const respawned = dist > 30; // recycled by the traffic manager, not a mode switch
          if (d.lite !== r.lite && !respawned) {
            switches++;
            const med = [...r.hist].sort((a, b) => a - b)[Math.floor(r.hist.length / 2)] || dist;
            // jump = how much further than usual the car moved in the frame of the switch (relative speed is large: ignore tiny values)
            if (med > 0.5) worst.ratio = Math.max(worst.ratio, dist / med);
            worst.yaw = Math.max(worst.yaw, dyaw);
            worst.dy = Math.max(worst.dy, Math.abs(p.y - r.prev.y));
          }
          r.hist.push(dist); if (r.hist.length > 5) r.hist.shift();
        }
        r.prev = { x: p.x, z: p.z, y: p.y, yaw: qyaw(c.vehicle.quaternion) }; r.lite = d.lite; rec.set(c, r);
      }
      if (performance.now() - t0 < 12000) requestAnimationFrame(tick); else res();
    };
    requestAnimationFrame(tick);
  });
  return { frames, switches, worst };
});
console.log('mode switches while driving at 45 m/s:', JSON.stringify(sw));
check('cars switched simplified <-> full while the player drove past', sw.switches > 0, `${sw.switches} switches`);
check('no position / heading / height pop at a switch', sw.worst.ratio < 2.5 && sw.worst.yaw < 0.12 && sw.worst.dy < 0.05, JSON.stringify(sw.worst));
await shot('smoke-6-fast');

// ---- CPU timings ----
const perf = await page.evaluate(() => {
  const T = window.__T, out = {};
  for (const [k, v] of Object.entries(T.t)) out[k] = +(v / T.frames).toFixed(3);
  return { frames: T.frames, msPerFrame: out };
});
console.log(`CPU-side cost per rendered frame, JavaScript only, measured over ${perf.frames} frames (valid on any GPU):`);
console.table(perf.msPerFrame);
console.log(`Rendered frame rate in this run: ${software ? 'SOFTWARE rendering (SwiftShader), not a real-GPU result' : 'hardware'}: ${(perf.frames / 60).toFixed(1)} fps (approx.)`);
check('no console errors / warnings', errors.length === 0, errors.slice(0, 5).join(' | '));
await browser.close();
process.exit(failures ? 1 : 0);

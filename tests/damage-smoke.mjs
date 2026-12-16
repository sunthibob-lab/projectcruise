// Browser test for crashes & damage. Requires `npm run dev`.
// Drives the player's car into a real city building at several speeds, checks the
// HUD, visual damage, effects, the failure banner, repairs (banner, pause menu,
// garage), per-car damage when swapping cars, and console errors.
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
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); if (!ok) failures++; };
const shot = (name) => page.screenshot({ path: `${outDir}/${name}.png` });
const state = () => page.evaluate(() => {
  const g = window.__cruise, v = g.vehicle, d = v.damage, dv = g.carVisual.damage;
  return {
    id: v.cfg.id, kmh: +v.kmh.toFixed(1), overall: +d.overall.toFixed(3), failed: d.failed, level: d.level.key,
    engineOn: v.drivetrain.engineOn, events: (window.__events || []).length,
    hudPct: document.querySelector('.cond-pct').textContent, hudClass: document.querySelector('#condition').className,
    banner: document.querySelector('#failure').classList.contains('show'),
    dented: dv.movedVertices || 0, crack: dv.crack.visible,
    particles: g.particles.glow.n + g.particles.solid.n, debris: g.debris.items.length,
    hidden: dv.loose.filter((l) => !l.mesh.visible).length, paused: g.paused, garageOpen: g.garage.isOpen,
  };
});
const waitFor = async (fn, arg, timeout = 30000) => {
  try { await page.waitForFunction(fn, arg, { timeout, polling: 100 }); return true; } catch { return false; }
};

await page.goto(url);
await page.waitForSelector('#btn-start:not([disabled])', { timeout: 60000 });
await page.evaluate(() => { try { localStorage.clear(); } catch {} });
await page.click('#btn-start');
await page.waitForTimeout(500);

// Find a building wall near the spawn with clear road in front of it, and a run-up.
const setup = await page.evaluate(() => {
  const g = window.__cruise, R = g.physics.RAPIER, w = g.physics.world;
  window.__events = [];
  g.vehicle.damage.onImpact((e) => window.__events.push({ kind: e.kind, dv: e.dv, amount: e.amount }));
  const p0 = g.vehicle.position;
  let best = null;
  for (let k = 0; k < 16; k++) {
    const yaw = (k / 16) * Math.PI * 2;
    const dir = { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) };
    const ray = new R.Ray({ x: p0.x, y: p0.y + 0.4, z: p0.z }, dir);
    const hit = w.castRayAndGetNormal(ray, 160, true, R.QueryFilterFlags.EXCLUDE_DYNAMIC);
    if (!hit) continue;
    const surf = g.physics.surfaceOf(hit.collider).name;
    if (surf !== 'concrete' || hit.timeOfImpact < 30) continue;
    const facing = -(hit.normal.x * dir.x + hit.normal.z * dir.z);
    if (facing < 0.9) continue;
    if (!best || hit.timeOfImpact < best.dist) best = { yaw, dist: hit.timeOfImpact, dir };
  }
  if (!best) return null;
  window.__wall = { origin: { x: p0.x, y: p0.y, z: p0.z }, ...best };
  return best;
});
check('found a building to crash into', !!setup, JSON.stringify(setup));
if (!setup) process.exit(1);

/** Put the car `runUp` m before the wall, moving at kmh toward it (real body velocity). */
const crash = async (kmh, runUp = 14) => {
  const n0 = (await state()).events;
  await page.evaluate(({ kmh, runUp }) => {
    const g = window.__cruise, W = window.__wall, v = g.vehicle;
    const d = W.dist - runUp;
    const pos = v.position.clone().set(W.origin.x + W.dir.x * d, W.origin.y, W.origin.z + W.dir.z * d);
    g.traffic.clearArea(pos, 30);
    v.reset(pos, W.yaw);
    const s = kmh / 3.6;
    v.body.setLinvel({ x: W.dir.x * s, y: 0, z: W.dir.z * s }, true);
    for (const w of v.wheels) w.omega = s / v.cfg.wheelRadius;
  }, { kmh, runUp });
  await waitFor((n) => (window.__events || []).length > n, n0, 20000);
  await page.waitForTimeout(1500);
};

// ---- Light tap: no damage ----
await crash(9, 6);
let s = await state();
check('9 km/h tap into a building: no damage', s.overall === 1 && s.hudPct === '100%', JSON.stringify({ overall: s.overall, events: s.events }));

// ---- Moderate crash ----
await crash(38);
s = await state();
const ev = await page.evaluate(() => window.__events.slice(-1)[0]);
check('38 km/h building crash: detected as a wall impact', ev && ev.kind === 'wall', JSON.stringify(ev));
check('moderate crash: HUD shows damage', s.overall < 0.95 && s.hudPct !== '100%' && !s.banner, `${s.hudPct} ${s.hudClass}`);
check('moderate crash: body visibly dented', s.dented > 100, `${s.dented} vertices pushed in > 1 cm`);
await page.evaluate(() => { const g = window.__cruise; g.cameraRig.initialized = false; });
await page.waitForTimeout(800);
await shot('d1-moderate-chase');

// Look at the damaged front from outside (orbit the chase camera around by turning the car).
await page.evaluate(() => {
  const g = window.__cruise, v = g.vehicle, W = window.__wall;
  v.reset(v.position.clone(), W.yaw + Math.PI); // face away from the wall, then look back at the crumpled nose
});
await page.keyboard.down('KeyB');
await page.waitForTimeout(1200);
await shot('d2-moderate-front');
await page.keyboard.up('KeyB');

// ---- Repeated / heavy crash ----
await crash(70);
s = await state();
check('70 km/h crash: more damage accumulates', s.overall < 0.8, `${s.hudPct} level ${s.level}`);
check('impact effects spawned (sparks / dust / glass / chunks)', s.particles > 10, `${s.particles} particles`);
await shot('d3-heavy');
await crash(100);
s = await state();
check('100 km/h crash: car disabled, failure banner shown', s.failed && s.banner && !s.engineOn, `${s.hudPct} ${s.level}`);
check('front bumper / parts detached as debris', s.debris > 0 && s.hidden > 0, `debris ${s.debris}, hidden parts ${s.hidden}`);
check('windshield cracked', s.crack);
await page.waitForTimeout(600);
await shot('d4-disabled');
// Undriveable: holding throttle does nothing.
await page.evaluate(() => {
  const g = window.__cruise, v = g.vehicle, W = window.__wall;
  const d = W.dist - 30;
  v.reset(v.position.clone().set(W.origin.x + W.dir.x * d, W.origin.y, W.origin.z + W.dir.z * d), W.yaw + Math.PI);
});
await page.waitForTimeout(800);
await page.keyboard.down('KeyW');
await page.waitForTimeout(2500);
s = await state();
await page.keyboard.up('KeyW');
check('disabled car: throttle has no effect', s.kmh < 2 && !s.engineOn, `${s.kmh} km/h`);
// Cockpit view still shows the damage (crack overlay).
await page.keyboard.press('KeyC');
await page.keyboard.press('KeyC');
await page.waitForTimeout(700);
await shot('d5-cockpit-cracked');
const camMode = await page.evaluate(() => window.__cruise.cameraRig.mode);
s = await state();
check('damage persists across camera views', s.crack && s.dented > 100, `camera ${camMode}`);
await page.keyboard.press('KeyC');
await page.keyboard.press('KeyC');

// ---- Repair from the failure banner ----
await page.click('#btn-repair-now');
await page.waitForTimeout(400);
s = await state();
check('REPAIR VEHICLE: banner gone, 100%, engine back', !s.banner && s.overall === 1 && s.engineOn && s.hudPct === '100%', `${s.hudPct}`);
check('repair: dents, cracks and parts restored', s.dented === 0 && !s.crack && s.hidden === 0, JSON.stringify({ dented: s.dented, hidden: s.hidden }));
await page.keyboard.down('KeyW');
await page.waitForTimeout(2500);
s = await state();
await page.keyboard.up('KeyW');
check('repaired car drives again', s.kmh > 10, `${s.kmh} km/h`);
await shot('d6-repaired');

// ---- Pause-menu repair ----
await crash(45);
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
const btn = await page.evaluate(() => ({ text: document.querySelector('#btn-repair').textContent, disabled: document.querySelector('#btn-repair').disabled }));
check('pause menu offers repair with the condition %', !btn.disabled && /\d+%/.test(btn.text), btn.text.trim());
await shot('d7-pause-repair');
await page.click('#btn-repair');
await page.waitForTimeout(200);
s = await state();
check('pause-menu repair restores the car', s.overall === 1, s.hudPct);

// ---- Garage: per-car damage, swap and come back, repair there ----
await page.click('#btn-resume');
await crash(45);
const dmgStarter = (await state()).overall;
await page.keyboard.press('Escape');
await page.click('#btn-garage');
await page.waitForTimeout(800);
const gc = await page.textContent('.g-cond-text');
check('garage shows the damaged car\'s condition', /Condition \d+%/.test(gc) && !gc.includes('100%'), gc);
await shot('d8-garage-damaged');
await page.click('#g-next');
await page.waitForTimeout(700);
await page.click('#g-drive');
await page.waitForTimeout(700);
s = await state();
check('switch to another car after damage: new car is undamaged', s.id !== 'starter' && s.overall === 1, s.id);
await page.keyboard.press('Escape');
await page.click('#btn-garage');
await page.waitForTimeout(500);
await page.click('#g-prev');
await page.waitForTimeout(700);
const gc2 = await page.textContent('.g-cond-text');
check('first car keeps its damage while parked', gc2.includes(`${Math.round(dmgStarter * 100)}%`), gc2);
await page.click('#g-repair');
await page.waitForTimeout(200);
const gc3 = await page.textContent('.g-cond-text');
check('garage repair', gc3.includes('100%'), gc3);
await page.click('#g-drive');
await page.waitForTimeout(700);
s = await state();
check('back in the repaired first car', s.id === 'starter' && s.overall === 1, `${s.id} ${s.overall}`);

// ---- Frame cost with effects ----
const ms = await page.evaluate(async () => {
  const g = window.__cruise;
  const W = window.__wall, v = g.vehicle;
  const d = W.dist - 14;
  v.reset(v.position.clone().set(W.origin.x + W.dir.x * d, W.origin.y, W.origin.z + W.dir.z * d), W.yaw);
  v.body.setLinvel({ x: W.dir.x * 20, y: 0, z: W.dir.z * 20 }, true);
  const t0 = performance.now();
  for (let i = 0; i < 240; i++) g.fixedStep(g.physics.dt);
  return (performance.now() - t0) / 240;
});
check('physics step cost incl. damage detection', ms < 4, `${ms.toFixed(2)} ms/step (software rendering machine)`);

const errs = errors.filter((e) => !/GPU stall|ReadPixels|WebGL|swiftshader/i.test(e));
check('no console errors', errs.length === 0, errs.slice(0, 5).join('\n'));
await browser.close();
console.log(failures ? `\n${failures} FAILED` : '\nAll damage browser checks passed');
process.exit(failures ? 1 : 0);

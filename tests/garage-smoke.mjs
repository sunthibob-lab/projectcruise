// Browser test for the garage and nitro. Requires `npm run dev`.
// Opens the garage from the title screen and the pause menu, drives every car,
// fires the nitro, cycles cameras, and fails on any console error.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const url = process.env.URL || 'http://localhost:5173/';
const outDir = process.env.OUT || 'tests/tmp';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); if (!ok) failures++; };
const shot = (name) => page.screenshot({ path: `${outDir}/${name}.png` });
const state = () => page.evaluate(() => {
  const g = window.__cruise, v = g.vehicle;
  return {
    id: v.cfg.id, kmh: +v.kmh.toFixed(1), y: +v.position.y.toFixed(2), upY: +(1 - 2 * (v.quaternion.x ** 2 + v.quaternion.z ** 2)).toFixed(2),
    tank: +v.nitro.tank.toFixed(3), level: +v.nitro.level.toFixed(2), active: v.nitro.active, fov: +g.camera.fov.toFixed(1),
    bodies: g.physics.world.bodies.len(), color: g.carVisual.paint.color.getHex(), cam: g.cameraRig.mode,
    boostClass: document.querySelector('#boost').className, boostPct: document.querySelector('.boost-pct').textContent,
    flames: g.carVisual.flames.items[0].g.visible, garageOpen: g.garage.isOpen, paused: g.paused,
  };
});

await page.goto(url);
await page.waitForSelector('#btn-start:not([disabled])', { timeout: 60000 });
await page.evaluate(() => { try { localStorage.clear(); } catch {} });

// ---- Garage from the title screen ----
await page.click('#btn-start-garage');
await page.waitForTimeout(800);
await shot('g0-garage');
const names = [];
for (let i = 0; i < 5; i++) {
  names.push(await page.textContent('.g-name'));
  await page.waitForTimeout(650);
  await shot(`g1-car${i}`);
  await page.click('#g-next');
}
check('garage browses five distinct cars', new Set(names).size === 5, names.join(' | '));
check('garage wraps around to the first car', (await page.textContent('.g-name')) === names[0]);
// Pick the Street Racer in its second colour.
await page.click('#g-next');
await page.waitForTimeout(700);
await page.click('.g-swatch:nth-child(2)');
await page.waitForTimeout(200);
await shot('g2-street-color');
await page.click('#g-drive');
await page.waitForTimeout(600);
let s = await state();
check('Drive from title-screen garage starts the game in the chosen car', s.id === 'street' && !s.garageOpen && !s.paused, JSON.stringify({ id: s.id }));
check('chosen colour is applied', s.color === 0xff7a1a, s.color.toString(16));
const bodies0 = s.bodies;

// ---- Nitro ----
await page.keyboard.down('KeyW');
await page.waitForTimeout(2500);
const before = await state();
await page.keyboard.down('ShiftLeft');
await page.waitForTimeout(900);
s = await state();
await shot('n1-boost-chase');
check('nitro activates with Shift + throttle', s.active && s.level > 0.9 && s.flames, `level ${s.level} flames ${s.flames}`);
check('nitro drains the tank', s.tank < 0.97, `tank ${s.tank}`);
check('FOV widens during boost', s.fov > before.fov + 3, `${before.fov} -> ${s.fov}`);
check('HUD shows boost active', s.boostClass.includes('active'), s.boostClass);
await page.keyboard.press('KeyC'); await page.keyboard.press('KeyC');
await page.waitForTimeout(500);
await shot('n2-boost-cockpit');
await page.keyboard.press('KeyC'); await page.keyboard.press('KeyC');
await page.keyboard.up('ShiftLeft');
await page.waitForTimeout(400);
const after = await state();
// Software rendering runs the simulation slower than real time: wait on game state, not the clock.
await page.waitForFunction((t) => window.__cruise.vehicle.nitro.tank > t + 0.05, after.tank, { timeout: 30000 }).catch(() => {});
const regen = await state();
check('nitro regenerates after release', regen.tank > after.tank + 0.05 && !regen.active, `${after.tank} -> ${regen.tank} (${regen.boostPct})`);
await page.keyboard.up('KeyW');
// On-screen BOOST button works too.
await page.keyboard.down('KeyW');
const box = await page.locator('#boost').boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.down();
await page.waitForTimeout(500);
s = await state();
await page.mouse.up();
check('on-screen BOOST button fires the nitro', s.active, `active ${s.active}`);
await page.keyboard.up('KeyW');

// ---- Every car, swapped from the pause menu ----
for (const target of ['starter', 'muscle', 'super', 'suv', 'street']) {
  await page.keyboard.down('KeyS');
  await page.waitForTimeout(900);
  await page.keyboard.up('KeyS');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await page.click('#btn-garage');
  await page.waitForTimeout(300);
  for (let i = 0; i < 5 && (await state()) && (await page.textContent('.g-name')) !== names[['starter', 'street', 'muscle', 'super', 'suv'].indexOf(target)]; i++) {
    await page.click('#g-next');
    await page.waitForTimeout(150);
  }
  await page.click('#g-drive');
  await page.waitForTimeout(1500);
  s = await state();
  check(`swap to ${target}: new car, same number of physics bodies, upright`, s.id === target && s.bodies === bodies0 && s.upY > 0.95 && !s.paused, JSON.stringify({ id: s.id, bodies: s.bodies, upY: s.upY, y: s.y }));
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(2500);
  await page.keyboard.down('ShiftLeft');
  await page.waitForTimeout(700);
  s = await state();
  await shot(`c-${target}-boost`);
  check(`${target}: drives and boosts`, s.kmh > 15 && s.active, `${s.kmh} km/h, boost ${s.active}`);
  await page.keyboard.up('ShiftLeft');
  await page.keyboard.up('KeyW');
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('KeyC');
    await page.waitForTimeout(350);
    await shot(`c-${target}-cam${i + 1}`);
  }
  await page.keyboard.press('KeyC');
}

// ---- Frame cost ----
const perf = await page.evaluate(() => new Promise((resolve) => {
  const g = window.__cruise;
  const orig = g.loop;
  let n = 0, total = 0;
  g.loop = (t) => { const a = performance.now(); orig(t); total += performance.now() - a; n++; };
  setTimeout(() => { g.loop = orig; resolve({ frames: n, msPerFrame: +(total / n).toFixed(2) }); }, 4000);
}));
console.log('frame cost (CPU, software GL)', perf);

// Title-screen garage Esc returns to the pause menu when opened from it.
await page.keyboard.press('Escape');
await page.click('#btn-garage');
await page.waitForTimeout(200);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
check('Esc in garage returns to the pause menu', await page.isVisible('#pause .panel') && !(await state()).garageOpen);

await browser.close();
const real = errors.filter((e) => !/GPU stall|GL Driver Message|swiftshader|ReadPixels/i.test(e));
check('no console errors', real.length === 0, real.slice(0, 5).join('\n'));
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);

// Browser smoke test: loads the game, drives for a few seconds, cycles cameras,
// opens the pause menu, and fails on any console error. Requires `npm run dev`.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')); }
const url = process.env.URL || 'http://localhost:5173/';
const outDir = process.env.OUT || 'tests/tmp';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.goto(url);
await page.waitForSelector('#btn-start:not([disabled])', { timeout: 60000 });
await page.screenshot({ path: `${outDir}/0-start.png` });
await page.click('#btn-start');
await page.keyboard.down('KeyW');
await page.waitForTimeout(4000);
const state = () => page.evaluate(() => { const v = window.__cruise.vehicle; return { kmh: v.kmh.toFixed(1), gear: v.gearLabel, rpm: v.rpm.toFixed(0), fps: window.__cruise.fps.toFixed(1), pos: v.position.toArray().map((x) => x.toFixed(1)).join(',') }; });
console.log('after 4s throttle', await state());
await page.screenshot({ path: `${outDir}/1-chase.png` });
await page.keyboard.down('KeyA');
await page.waitForTimeout(1200);
await page.keyboard.up('KeyA');
await page.screenshot({ path: `${outDir}/2-turn.png` });
for (let i = 1; i <= 3; i++) {
  await page.keyboard.press('KeyC');
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${outDir}/3-cam${i}.png` });
}
await page.keyboard.press('KeyC');
await page.keyboard.up('KeyW');
await page.keyboard.press('F3');
await page.keyboard.down('KeyS');
await page.waitForTimeout(2500);
await page.keyboard.up('KeyS');
console.log('after braking', await state());
await page.screenshot({ path: `${outDir}/4-telemetry.png` });
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
await page.screenshot({ path: `${outDir}/5-pause.png` });
await page.click('#btn-settings');
await page.waitForTimeout(200);
await page.screenshot({ path: `${outDir}/6-settings.png` });
await browser.close();
const real = errors.filter((e) => !/GPU stall|GL Driver Message|swiftshader|ReadPixels/i.test(e));
console.log(real.length ? `Console problems:\n${real.join('\n')}` : 'No console errors');
process.exit(real.length ? 1 : 0);

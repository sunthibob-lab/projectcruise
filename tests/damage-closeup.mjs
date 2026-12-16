// Close-up screenshots of crash damage on every car (visual check). Requires `npm run dev`.
//   node tests/damage-closeup.mjs            -> tests/tmp/closeup-<car>.png
import { createRequire } from 'module';
import { mkdirSync } from 'fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const url = process.env.URL || 'http://localhost:5173/';
const outDir = process.env.OUT || 'tests/tmp';
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
await page.goto(url);
await page.waitForSelector('#btn-start:not([disabled])', { timeout: 60000 });
await page.click('#btn-start');
await page.waitForTimeout(300);
const cars = (process.env.CARS || 'starter,street,muscle,super,suv').split(',');
for (const id of cars) {
  await page.evaluate((id) => {
    const g = window.__cruise;
    g.setPlayerCar(id, g.carColor(id));
    const v = g.vehicle, d = v.damage;
    // Deterministic damage at body-space points (same code path as a real impact).
    const V = v.position.constructor;
    const [hx, , hz] = v.cfg.chassisHalfExtents;
    d.applyImpact(new V(-0.3, 0.1, -hz), new V(0, 0, -1), 0.55, 16, 'wall'); // front-left
    d.applyImpact(new V(hx, 0.15, -0.2), new V(1, 0, 0), 0.35, 11, 'vehicle'); // right side / door
    d.applyImpact(new V(0.4, 0.05, hz), new V(0, 0, 1), 0.3, 10, 'wall'); // rear
    g.paused = true;
    g.cameraRig.update = function () {
      const c = this.camera, p = g.carVisual.group.position;
      const f = new V(0, 0, -1).applyQuaternion(v.quaternion), r = new V(1, 0, 0).applyQuaternion(v.quaternion);
      c.position.copy(p).addScaledVector(f, 4.2).addScaledVector(r, 3.4).add(new V(0, 1.6, 0));
      c.lookAt(p.x, p.y + 0.1, p.z);
    };
  }, id);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${outDir}/closeup-${id}.png` });
  console.log('shot', id, await page.evaluate(() => window.__cruise.carVisual.damage.vertexCount));
}
await browser.close();

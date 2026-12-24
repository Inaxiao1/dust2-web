import { useMatchBuild } from './qa-match-page.mjs';
// Deterministic view of supplied local rigs. Only this isolated host changes poses.
// Counts draws and triangles on submitted frames, not handset frame rate.
import { launch } from '../server/infection/host.js';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const dir = await mkdtemp(join(tmpdir(), 'inf-actors-'));
console.log('Images', dir);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
});
let h;
try {
  h = await launch({ port: 0, key: 'depot' });
  const page = await browser.newPage({
    viewport: { width: 1120, height: 610 },
    isMobile: true,
    hasTouch: true,
  });
  const errors = [],
    downloads = new Set();
  const base = 'http://127.0.0.1:' + h.port + '/';
  await page.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.url());
    if (r.url().includes('/weapons/')) downloads.add(new URL(r.url()).pathname.split('/').at(-1));
  });
  page.on('console', (m) => {
    if (m.type() === 'error' && /Shader Error|VALIDATE_STATUS/.test(m.text())) errors.push(m.text());
    if (m.type() === 'warning' && /THREE|角色|备用/.test(m.text())) console.log(m.text().slice(0, 120));
  });
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    let calls = 0,
      triangles = 0;
    window.drawSamples = [];
    for (const fn of ['drawElements', 'drawArrays']) {
      const original = gl[fn];
      gl[fn] = function (...args) {
        calls++;
        if (args[0] === this.TRIANGLES) triangles += (fn === 'drawElements' ? args[1] : args[2]) / 3;
        return original.apply(this, args);
      };
    }
    const frame = () => {
      if (calls) window.drawSamples.push([calls, triangles]);
      calls = triangles = 0;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const noWorker = process.env.QA_NO_WORKER === '1';
  if (noWorker)
    await page.addInitScript(() => {
      window.Worker = class {
        constructor() {
          throw new DOMException('Disabled', 'SecurityError');
        }
      };
    });
  await useMatchBuild(page, base.slice(0,-1));
  await page.goto(base + 'play.html?map=de_pyramid&matchMode=infection&autostart=1');
  await page.waitForSelector('#resume-button');
  const room = [...h.rooms.values()][0],
    m = room.match,
    snapshot = m.snapshot.bind(m);

  const positions = [
    [-1.53, 1.86, Math.PI * 0.61],
    [0, 2.15, Math.PI * 0.81],
    [1.45, 1.72, Math.PI * 0.76],
  ];
  let crowd = false,
    weapon = 'ak47',
    throwing = false,
    reload = 0;
  m.step = () => {
    m.frames++;
  };
  m.snapshot = () => {
    const frame = snapshot();
    frame.players.forEach((p, i) => {
      const [x, z, yaw] = positions[i - 1] || [((i % 5) - 2) * 1.17, -Math.floor((i - 4) / 5) * 1.3, Math.PI];
      Object.assign(p, {
        x: i ? x : 0,
        y: 0,
        z: i ? z : 4.7,
        yaw: i ? yaw : 0,
        pitch: i ? 0 : -0.19,
        life: 5,
        status: i < 4 || crowd ? 'alive' : 'out',
        height: 1.8,
        ground: true,
        moving: false,
        role: i === 3 ? 'guardian' : 'scout',
        weapon: i === 1 ? weapon : i === 2 ? 'awp' : i === 3 ? null : 'ak47',
      });
      // Local prediction reads the private movement body, not the public pose.
      // Pin both so the camera cannot stay at a random spawn facing a wall.
      if (!p.bot) Object.assign(m.actors.get(p.id).body, {
        x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, height: p.height, grounded: true,
        vx: 0, vy: 0, vz: 0,
      });
      if (i === 1 && reload) p.reloadUntil = frame.time + reload;
      if (i === 1 && throwing) p.throwUntil = frame.time + 0.7;
    });
    return frame;
  };
  await page.tap('#resume-button');
  await page.addStyleTag({
    content: '#hud,#touch-controls,#crosshair,.touch-controls,#mouse-recovery{display:none!important}',
  });
  await page.waitForTimeout(1900);
  async function sample(label) {
    await page.evaluate(() => (drawSamples.length = 0));
    await page.waitForFunction(() => drawSamples.length > 6);
    const result = await page.evaluate(() => drawSamples.slice(-5).sort((a, b) => a[1] - b[1])[2]);
    console.log(label, result);
    await page.screenshot({ path: join(dir, label + '.png') });
    return result;
  }
  const near = await sample('rifles');
  reload = 1.43;
  await page.waitForTimeout(370);
  await sample('reload');
  reload = 0;
  throwing = true;
  await page.waitForTimeout(280);
  await sample('throw');
  throwing = false;
  weapon = 'deagle';
  await page.waitForTimeout(450);
  await sample('pistol');
  weapon = 'knife';
  await page.waitForTimeout(450);
  await sample('blade');
  crowd = true;
  weapon = 'ak47';
  await page.waitForTimeout(630);
  const far = await sample('crowd');
  console.log('downloads', [...downloads]);
  assert.ok(far[1] > near[1]);
  // The fixed scene has 15 remote bodies and a three-gun detail budget.
  assert.ok(far[0] <= 115 && far[1] < 315000);
  if (noWorker) assert.ok(near[1] < 94000);
  else {
    assert.ok(near[1] > 95000 && near[1] < 105000);
    assert.ok(downloads.has('awp-vanilla.glb'));
    assert.ok(!downloads.has('awp-dragon-lore.glb'));
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  h?.close();
}

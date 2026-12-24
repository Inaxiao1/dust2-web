// Browser regression for the actual shared controls on the local map pool.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const origin = 'http://127.0.0.1:' + Number(process.env.PERF_PORT || 39759);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
});
const errors = [];
const modes = [
  ['deathmatch', 'de_dust2', '团队死斗'],
  ['defuse', 'de_dust2', '经典爆破'],
  ['infection', 'de_pyramid', '生化对抗'],
];
try {
  for (const [mode, map, label] of modes) {
    const p = await browser.newPage({
      viewport: { width: 844, height: 390 },
      hasTouch: true,
      isMobile: true,
    });
    p.setDefaultTimeout(12000);
    p.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(mode, e.message);
    });
    await p.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
    await p.addInitScript(() => {
      // Measure only the layout editor's stable joystick, not input or WebGL.
      window.measurements = 0;
      const rect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () {
        if (this.dataset?.layoutId === 'move' && this.closest('#touch-controls')) window.measurements++;
        return rect.call(this);
      };
    });
    try {
      await p.goto(origin + '/perf/play/' + map + '/?autostart=1&touch=1&bots=1&matchMode=' + mode, {
        waitUntil: 'domcontentloaded',
      });
      const entry = p.locator('#pause-menu[data-entry="first"] .pause-card[data-tabbed="1"]');
      await entry.waitFor({ state: 'visible', timeout: 45000 });
      assert.match(await entry.locator('#resume-button').textContent(), /进入战场/);
      assert.equal(await entry.locator('[data-device-mode]:visible').count(), 3);
      assert.equal(await entry.locator('.pause-footer').isVisible(), false);
      await entry.locator('#resume-button').tap();
      await p.waitForSelector('#touch-controls:not([hidden]) .touch-fire');
      await p.waitForFunction((label) => document.querySelector('#mode-label').textContent === label, label);
      const button = (name) => p.locator('#touch-controls [data-action=' + name + ']').first();
      const stable = async () =>
        p.evaluate(async () => {
          const frames = async (n) => {
            for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
          };
          await frames(8);
          const before = window.measurements;
          await frames(24);
          return window.measurements - before;
        });
      const before = await stable();
      console.log(mode, 'layout measurements in 24 steady frames', before);
      assert.equal(before, 0, 'idle touch UI remeasured without a layout change');
      const original = await p.evaluate(() => window.measurements);
      await p.setViewportSize({ width: 390, height: 844 });
      await p.waitForFunction((n) => window.measurements > n, original);
      await p.setViewportSize({ width: 844, height: 390 });
      await button('knife').tap();
      await p.waitForFunction(() => document.querySelector('#slot3').classList.contains('selected'));
      await button('secondary').tap();
      await p.waitForFunction(() => document.querySelector('#slot2').classList.contains('selected'));
      assert.equal(await button('inspect').getAttribute('aria-label'), '检视武器');
      assert.equal(await button('inspect').getAttribute('data-action-kind'), null);
      if (mode !== 'infection') {
        await p.waitForFunction(() => {
          const { player } = window.__dust2.getStatus();
          return (
            player?.slot === 2 &&
            !(player.fireReadyRemaining > 0) &&
            !document.querySelector('.touch-fire').disabled
          );
        });
        const ammo = await p.evaluate(() => window.__dust2.getStatus().player.ammo);
        await p.locator('.touch-fire').tap();
        await p.waitForFunction((before) => {
          const { player, shooting } = window.__dust2.getStatus();
          return shooting.shotId > 0 && player.ammo < before;
        }, ammo);
        await button('reload').tap();
        await p.waitForFunction(() => window.__dust2.getStatus().viewModel.action === 'reload');
        assert.equal(await button('utility').textContent(), '道具');
      }
      await button('menu').tap();
      await p.waitForSelector('#pause-menu:not([hidden])');
      await p.tap('#resume-button');
      await p.waitForSelector('#touch-controls:not([hidden]) .touch-fire');
      assert.equal(await stable(), 0);
      await button('menu').tap();
      await p.tap('#leave-button');
      await p.waitForURL((url) => url.pathname === '/perf/');
      console.log(mode, 'touch, rotation, weapon slots, menu resume, leave OK');
    } catch (error) {
      console.error(
        mode,
        await p.evaluate(() => ({
          display: document.querySelector('#mode-label')?.textContent,
          phase: document.querySelector('#hud')?.dataset.phase,
          pause: document.querySelector('#pause-menu')?.hidden,
          touch: document.querySelector('#touch-controls')?.hidden,
          weapon: window.__dust2?.getStatus()?.player?.weapon,
        }))
      );
      throw error;
    } finally {
      await p.close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

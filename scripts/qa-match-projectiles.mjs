// Run on the local preview only. Exercise standard rooms after changes to the shared flight effects.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const base = 'http://127.0.0.1:' + Number(process.env.PERF_PORT || 39759);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
});
try {
  for (const mode of ['deathmatch', 'defuse']) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    p.setDefaultTimeout(9000);
    await p.route('**/*', (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()));
    const errors = [];
    p.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    p.on('response', (r) => {
      if (r.status() >= 400 && r.url().includes('cs2-utility')) errors.push(r.url());
    });
    try {
      await p.goto(base + '/perf/play/de_dust2/?autostart=1&bots=1&matchMode=' + mode, {
        waitUntil: 'domcontentloaded',
      });
      await p.waitForFunction(() => window.__dust2?.getStatus().connected, null, { timeout: 45000 });
      const resume = async () => {
        if (await p.locator('#resume-button').isVisible()) await p.click('#resume-button');
        await p.waitForFunction(() => !!document.pointerLockElement);
      };
      await resume();
      await p.waitForFunction(() => window.__dust2.getStatus().player?.buyAllowed);
      const buy = async (id) => {
        await p.keyboard.press('KeyB');
        const item = p.locator('[data-buy="' + id + '"]');
        await item.click();
        await p.waitForFunction((w) => window.__dust2.getStatus().player.utilityCounts?.[w] === 1, id);
        await p.click('#close-buy');
        await p.waitForTimeout(250);
        await resume();
        await p.waitForFunction(
          (w) => {
            const s = window.__dust2.getStatus();
            return s.viewModel.id === w && !s.viewModel.waiting && s.round.phase === 'live';
          },
          id,
          { timeout: 16000 }
        );
        await p.waitForTimeout(850);
      };
      const toss = async (id) => {
        await buy(id);
        await p.mouse.down();
        await p.waitForTimeout(300);
        await p.mouse.up();
        await p.waitForFunction((w) => window.__dust2.getStatus().grenades.some((g) => g.weapon === w), id);
        await p.waitForFunction((w) => !window.__dust2.getStatus().grenades.some((g) => g.weapon === w), id);
        assert.equal(
          await p.evaluate((w) => window.__dust2.getStatus().player.utilityCounts?.[w] || 0, id),
          0
        );
        console.log(mode, id, 'thrown and consumed');
      };
      await toss('hegrenade');
      if (mode === 'deathmatch') {
        await toss('smokegrenade');
        await p.waitForFunction(() => window.__dust2.getStatus().smokes.length === 1);
        await p.waitForTimeout(450);
        assert.equal(await p.locator('#smoke-effect').count(), 1);
      }
      assert.deepEqual(errors, []);
    } catch (error) {
      console.error(
        mode,
        await p.evaluate(() => {
          const s = window.__dust2?.getStatus();
          return {
            alive: s?.player?.alive,
            phase: s?.round?.phase,
            buyAllowed: s?.player?.buyAllowed,
            money: s?.player?.money,
            owned: s?.player?.utilityCounts,
            weapon: s?.viewModel?.id,
            paused: !document.querySelector('#pause-menu')?.hidden,
            buy: document.querySelector('[data-buy="hegrenade"]')?.outerHTML.slice(0, 180),
            text: document.body.innerText.slice(-177),
          };
        })
      );
      throw error;
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
}

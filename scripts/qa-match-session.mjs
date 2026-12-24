// Run against a local review build. Drop connections only in the test page.
// Never contact production gateways or print room credentials.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const port = Number(process.env.PERF_PORT || 39759);
const origin = new URL('http://127.0.0.1:' + port);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
});
const errors = [];
async function client(mode) {
  const p = await browser.newPage({ viewport: { width: 1120, height: 650 } });
  p.on('pageerror', (err) => errors.push(err.message));
  p.setDefaultTimeout(45000);
  await p.route('**/*', (r) =>
    new URL(r.request().url()).origin === origin.origin ? r.continue() : r.abort()
  );
  await p.addInitScript(() => {
    const probe = (window.matchProbe = { joins: 0, welcome: 0, frames: 0, resumed: 0, fail: false });
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"join"') && JSON.parse(data).type === 'join') {
        probe.joins++;
        probe.socket = this;
        if (probe.fail) {
          this.close(4100, 'test-timeout');
          return;
        }
        this.addEventListener('message', ({ data }) => {
          if (typeof data !== 'string') return;
          const msg = JSON.parse(data);
          if (msg.type === 'welcome') {
            probe.welcome++;
            if (msg.resumed) probe.resumed++;
            probe.room = msg.room;
            probe.id = msg.id;
            probe.frames = 0;
          }
          if (msg.type === 'snapshot' || msg.type === 'snapshotDelta' || msg.type === 'frame') probe.frames++;
        });
      }
      return send.call(this, data);
    };
  });
  const map = mode === 'infection' ? 'de_pyramid' : 'de_dust2';
  await p.goto(origin.origin + '/perf/play/' + map + '/?autostart=1&bots=1&matchMode=' + mode, {
    waitUntil: 'domcontentloaded',
  });
  await p.waitForFunction(() => matchProbe.welcome === 1 && matchProbe.frames > 3);
  return p;
}
const status = (page) =>
  page.evaluate(() => {
    const { joins, welcome, frames, resumed, room, id } = matchProbe;
    return { joins, welcome, frames, resumed, room, id };
  });
try {
  for (const mode of ['deathmatch', 'defuse', 'infection']) {
    const page = await client(mode);
    const before = await status(page);
    await page.evaluate(() => matchProbe.socket.close(4101, 'test-drop'));
    await page.waitForFunction(() => matchProbe.welcome === 2 && matchProbe.frames > 3);
    const after = await status(page);
    assert.equal(after.room, before.room);
    assert.equal(after.joins, before.joins + 1);
    if (mode === 'infection') assert.equal(after.id, before.id);
    else assert.equal(after.resumed, 1);
    console.log(mode, 'automatic recovery and continued frame delivery passed');
    if (mode === 'deathmatch') {
      // An entire round can be longer than the TTL saved on the initial welcome.
      // Simulate an expired storage entry before the real reload.
      await page.evaluate(() => sessionStorage.removeItem('cs.resume.v1'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => matchProbe.frames > 3);
      const restored = await status(page);
      assert.equal(restored.room, before.room);
      assert.equal(restored.resumed, 1);
      console.log('late refresh restored player');
      await page.evaluate(() => {
        matchProbe.fail = true;
        matchProbe.socket.close(4101, 'test-offline');
      });
      await page.waitForFunction(() => matchProbe.joins >= 5);
      await page.waitForTimeout(1700);
      assert.equal((await status(page)).joins, 5);
      assert.ok(await page.evaluate(() => !sessionStorage.getItem('cs.resume.v1')));
      console.log('four unsuccessful retries stop and release the cached seat');
    } else {
      let connections = 0;
      page.on('websocket', () => connections++);
      await page.evaluate(() => {
        matchProbe.socket.close(4101, 'test-leave');
      });
      await page.waitForFunction(() => matchProbe.socket.readyState === WebSocket.CLOSED);
      await page.evaluate(() => document.querySelector('#leave-button').click());
      await page.waitForURL((u) => !u.pathname.includes('/play/'));
      await page.waitForTimeout(1300);
      assert.ok(await page.evaluate(() => !sessionStorage.getItem('cs.resume.v1')));
      assert.equal(connections, 0);
      console.log(mode, 'leaving during backoff cancelled retry');
    }
    await page.close();
  }
  const pending = await browser.newPage();
  let opened = 0;
  pending.on('websocket', () => opened++);
  pending.on('pageerror', (e) => errors.push(e.message));
  let release, started;
  const blocked = new Promise((r) => {
    release = r;
  });
  const requested = new Promise((r) => {
    started = r;
  });
  await pending.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== origin.origin) return route.abort();
    if (u.pathname.endsWith('/config')) {
      started();
      await blocked;
    }
    return route.continue();
  });
  await pending.goto(origin.origin + '/perf/play/de_pyramid/?matchMode=infection&autostart=1', {
    waitUntil: 'domcontentloaded',
  });
  await Promise.race([
    requested,
    pending.waitForTimeout(15000).then(() => assert.fail('config never requested')),
  ]);
  await pending.click('#cancel-load');
  await pending.waitForURL((u) => !u.pathname.includes('/play/'));
  release();
  await pending.waitForTimeout(900);
  assert.equal(opened, 0);
  console.log('cancelled map load did not open a socket');
  await pending.close();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

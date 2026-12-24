// Run on an empty local map pool. No production hosts or saved credentials.
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const origin = 'http://127.0.0.1:' + Number(process.env.PERF_PORT || 39759);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
});
const errors = [];
const url = (map, mode) =>
  origin + '/perf/play/' + map + '/?room=NOPE45&join=1&quickJoin=1&matchMode=' + mode;
async function client() {
  const p = await browser.newPage({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
  p.setDefaultTimeout(25000);
  p.on('pageerror', (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  await p.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  return p;
}
async function join(map, mode) {
  const p = await client();
  const response = p.waitForResponse((r) => new URL(r.url()).pathname === '/perf/quick-join.json');
  await p.goto(url(map, mode), { waitUntil: 'domcontentloaded' });
  const r = await response;
  const query = new URL(r.url()).searchParams;
  assert.equal(query.get('preferredMap'), map);
  assert.equal(query.get('mode'), mode);
  assert.equal(query.get('exclude'), 'NOPE45');
  assert.equal(query.get('sameMap'), '1');
  const rec = await r.json();
  await p.waitForSelector('#resume-button');
  const room = new URL(p.url()).searchParams.get('room');
  assert.ok(room && room !== 'NOPE45');
  assert.equal(new URL(p.url()).pathname, '/perf/play/' + map + '/');
  if (mode !== 'infection') assert.equal(await p.evaluate(() => window.__dust2.getStatus().room), room);
  console.log(mode, map, rec.action, 'after stale room');
  return { p, room, rec };
}
const leave = async ({ p }) => {
  await p.bringToFront();
  await p.tap('#resume-button');
  await p.tap('#touch-controls [data-action=menu]');
  await p.tap('#leave-button');
  await p.waitForURL((u) => u.pathname === '/perf/');
  await p.close();
};
try {
  for (const [map, mode, another] of [
    ['de_dust2', 'deathmatch', 'defuse'],
    ['de_pyramid', 'infection', 'infection'],
  ]) {
    const host = await join(map, mode);
    assert.equal(host.rec.action, 'create');
    assert.equal(host.rec.mode, mode);
    await host.p.waitForTimeout(750);
    const peer = await join(map, another);
    assert.equal(peer.rec.action, 'join');
    assert.equal(peer.rec.room.mode, mode);
    assert.equal(peer.room, host.room);
    await leave(peer);
    await leave(host);
  }
  for (const [map, mode] of [
    ['de_dust2', 'defuse'],
    ['de_pyramid', 'infection'],
  ]) {
    const p = await client();
    let unblock, seen;
    const held = new Promise((resolve) => {
      unblock = resolve;
    });
    const pending = new Promise((resolve) => {
      seen = resolve;
    });
    await p.route('**/perf/quick-join.json?*', async (r) => {
      seen();
      await held;
      await r.fulfill({ json: { action: 'create', mode, mapId: map } }).catch(() => {});
    });
    await p.goto(url(map, mode), { waitUntil: 'domcontentloaded' });
    await Promise.race([
      pending,
      p.waitForSelector('#loading-error:not([hidden])').then(() => {
        throw Error('search did not start');
      }),
    ]);
    let extra = 0;
    p.on('websocket', () => extra++);
    await p.tap('#cancel-load');
    await p.waitForURL((u) => u.pathname === '/perf/');
    unblock();
    await p.waitForTimeout(400);
    assert.equal(extra, 0);
    await p.close();
    console.log(mode, 'cancel during recommendation left no new socket');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

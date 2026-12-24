import { useMatchBuild } from './qa-match-page.mjs';
// One touch client stays connected while the local host advances simulation between
// checkpoints. Network snapshots and rendering still run in real time at checkpoints.
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { launch } from '../server/infection/host.js';
import { tickRate, infectionRules } from '../shared/infection.js';

const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
});
let host;
try {
  host = await launch({ port: 0 });
  assert.equal(host.map.key, 'pyramid', 'The pyramid fixture is required for this test');
  const page = await browser.newPage({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.url());
  });
  const cdp = await page.context().newCDPSession(page);
  await page.addInitScript(() => {
    // A playing voice owns an onended callback until it stops. Track only
    // currently attached callbacks and avoid retaining their source nodes.
    const scheduled = AudioScheduledSourceNode.prototype;
    const ended = Object.getOwnPropertyDescriptor(scheduled, 'onended');
    const voices = new Map();
    let serial = 0;
    const ids = new WeakMap();
    Object.defineProperty(scheduled, 'onended', {
      ...ended,
      set(value) {
        ended.set.call(this, value);
        if (!ids.has(this)) ids.set(this, ++serial);
        if (ended.get.call(this)) voices.set(ids.get(this), new WeakRef(this));
        else voices.delete(ids.get(this));
      },
    });
    window.countVoices = () => {
      for (const [id, ref] of voices) if (!ref.deref()) voices.delete(id);
      return voices.size;
    };
    // Count explicit WebGL allocations without keeping the objects alive.
    const counts = (window.resources = { lost: 0 });
    document.addEventListener('webglcontextlost', () => counts.lost++, true);
    const gl = WebGL2RenderingContext.prototype;
    for (const kind of ['Buffer', 'Texture', 'Program', 'VertexArray']) {
      counts[kind] = 0;
      const live = new WeakSet();
      const create = gl['create' + kind],
        remove = gl['delete' + kind];
      gl['create' + kind] = function (...args) {
        const item = create.apply(this, args);
        if (item) {
          live.add(item);
          counts[kind]++;
        }
        return item;
      };
      gl['delete' + kind] = function (item) {
        if (live.delete(item)) counts[kind]--;
        return remove.call(this, item);
      };
    }
  });
  const sample = async (stage) => {
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    );
    await cdp.send('HeapProfiler.collectGarbage');
    const heap = await cdp.send('Runtime.getHeapUsage');
    const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters');
    const gl = await page.evaluate(() => ({ ...window.resources, voices: window.countVoices() }));
    console.log(
      JSON.stringify({
        stage,
        heapMiB: +(heap.usedSize / 1048576).toFixed(2),
        nodes,
        jsEventListeners,
        ...gl,
      })
    );
    assert.equal(gl.lost, 0);
    assert.ok(gl.Texture && gl.Buffer);
    assert.ok(gl.voices < 64, 'Active voices must remain bounded');
    return jsEventListeners - gl.voices;
  };
  const origin = 'http://127.0.0.1:' + host.port;
  await page.route(origin + '/perf/', (route) => route.fulfill({ contentType: 'text/html', body: 'Lobby' }));
  await useMatchBuild(page, origin);
  await page.goto(origin + '/play.html?map=de_pyramid&matchMode=infection&autostart=1');
  await page.tap('#resume-button');
  await page.waitForSelector('#identity:not(:empty)');
  await page.waitForLoadState('networkidle');
  const room = host.rooms.get(new URL(page.url()).searchParams.get('room'));
  const [peer] = room.peers.values();
  const socket = peer.socket;
  const phase = (n, text) =>
    page.waitForFunction(
      ([n, text]) => document.querySelector('#phase').textContent.includes('第 ' + n + ' 局　' + text),
      [n, text],
      { timeout: 10000 }
    );
  let listenerBaseline;
  for (let n = 1; n <= 10; n++) {
    await phase(n, '准备阶段');
    assert.equal(room.round, n);
    assert.equal(peer.socket, socket);
    const m = room.match;
    assert.equal(m.actors.size, 16);
    assert.equal(m.actors.get(peer.id).state.score, 0);
    const listeners = await sample(n);
    if (n === 2) listenerBaseline = listeners;
    if (n > 2) assert.equal(listeners, listenerBaseline, 'listeners changed across rounds');
    if (n === 1) {
      await page.tap('#touch-controls [data-action=buy]', { timeout: 4000 });
      await page.waitForSelector('#buy-menu:not([hidden])', { timeout: 3000 });
    }
    const limit = (infectionRules.warmup + infectionRules.duration + 1) * tickRate;
    while (m.state.phase === 'warmup' && m.frames < limit) m.step();
    await phase(n, '士气');
    assert.equal(await page.locator('#buy-menu').isVisible(), false);
    assert.ok(await page.locator('#touch-controls [data-action=menu]').isVisible());
    assert.ok([...m.actors.values()].some((a) => a.spec.claw));
    while (!m.state.winner && m.frames < limit) m.step();
    assert.ok(m.state.winner);
    await page.waitForFunction(() =>
      document.querySelector('#center-message').textContent.includes('即将换局')
    );
    assert.equal(
      Object.values(room.wins).reduce((a, b) => a + b, 0),
      n
    );
    // Only shorten the intermission after the client has seen settlement.
    room.restart = room.frame + 1;
  }
  await phase(11, '准备阶段');
  assert.equal(peer.socket, socket);
  assert.equal(await sample(11), listenerBaseline);
  await page.tap('#touch-controls [data-action=menu]');
  await page.tap('#leave-button');
  await page.waitForURL(origin + '/perf/');
  for (let i = 0; i < 30 && host.rooms.size; i++) await pause(100);
  assert.equal(host.rooms.size, 0);
  await cdp.send('HeapProfiler.collectGarbage');
  console.log('after leave', await cdp.send('Memory.getDOMCounters'));
  assert.ok((await cdp.send('Memory.getDOMCounters')).jsEventListeners <= listenerBaseline);
  assert.deepEqual(errors, []);
  console.log('Completed 10 rotations, room reclaimed', room.wins);
} finally {
  host?.close();
  await browser.close();
}

// Run a real loopback lobby and lazy map worker. Never contact external game nodes.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const output = await mkdtemp(join(tmpdir(), 'cs-mode-qa-'));
const b = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
});
const gateway = spawn(process.execPath, ['server/performance-maps.js'], {
  env: {
    ...process.env,
    PORT: '0',
    PERF_HOST: '127.0.0.1',
    PERF_INFECTION: '1',
    PERF_CONTROL_PLANE_URL: '',
    PERF_CLUSTER_CONFIG: '',
    PERF_CLUSTER_PEERS: '',
  },
  stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
});
const exited = once(gateway, 'exit');
let origin, url;
const bad = [];
async function load(t) {
  const p = await b.newPage({
    viewport: t ? { width: 844, height: 390 } : { width: 1366, height: 768 },
    hasTouch: t,
    isMobile: t,
  });
  await p.route('**/*', (r) =>
    r
      .request()
      .url()
      .startsWith(origin + '/')
      ? r.continue()
      : r.abort()
  );
  p.on('pageerror', (e) => {
    bad.push(e.message);
    console.log('ERROR', e.stack?.slice(0, 350));
  });
  p.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('net::ERR_FAILED'))
      console.log('err', m.text().slice(0, 155));
  });
  p.on('response', (r) => {
    if (r.status() >= 400) {
      console.log('bad', r.status(), r.url());
      bad.push(r.url());
    }
  });
  p.on('websocket', (w) => {
    console.log(w.url());
    w.on('close', () => console.log('closed'));
  });
  p.setDefaultTimeout(9500);
  await p.goto(url);
  await p.waitForSelector('[data-quick-mode=infection]');
  return p;
}
const shot = (p, s) => p.screenshot({ path: join(output, s + '.jpg'), quality: 78 });
const create = (p) => p.locator('#openCustomModal:visible,#openCustomFromBar:visible').first().click();
async function checkCanvas(page) {
  const rect = await page.locator('#game-canvas').boundingBox();
  const { width, height } = page.viewportSize();
  assert.deepEqual(rect, { x: 0, y: 0, width, height }, 'Game world must cover the same viewport as the HUD');
}
let pc, m;
try {
  while (!origin)
    origin = String((await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10000) }))[0]).match(
      /http:\/\/127\.0\.0\.1:\d+/
    )?.[0];
  url = origin + '/perf/';
  console.log('Screenshots', output);
  pc = await load(false);
  await pc.click('[data-quick-mode=any]');
  const third=pc.locator('.stage-map-tile:visible').nth(2);
  assert.equal(await third.getAttribute('data-map'),'de_pyramid');
  await third.click();
  await pc.waitForFunction(()=>document.querySelector('#quickJoinTitle').textContent.includes('日轮石室'));
  await pc.waitForTimeout(500);
  await shot(pc,'any-pyramid');
  await create(pc);
  await pc.waitForSelector('[data-custom-mode=infection].active');
  await pc.click('#closeCustomModal');
  for (const mode of ['defuse', 'deathmatch']) {
    await pc.click('[data-quick-mode=' + mode + ']');
    await create(pc);
    await pc.waitForSelector('[data-custom-mode=' + mode + '].active');
    assert.equal(await pc.locator('#customWinTargetRow button:visible').count(), 3);
    assert.equal(await pc.locator('.cs-map-card[data-map=de_pyramid]:visible').count(), 0);
    await pc.click('#closeCustomModal');
  }
  await pc.click('[data-quick-mode=infection]');
  await pc.waitForTimeout(400);
  await shot(pc, 'lobby');
  await create(pc);
  await pc.click('[data-custom-mode=deathmatch]');
  assert.equal(await pc.locator('.cs-map-card[data-map=de_pyramid]:visible').count(), 0);
  await pc.click('[data-custom-mode=infection]');
  assert.equal(await pc.locator('.cs-map-card:visible').count(), 1);
  await pc.fill('#customRoomPassword', 'test123');
  await pc.getByText('P90', { exact: true }).first().click();
  await pc.waitForTimeout(300);
  await shot(pc, 'modal');
  await pc.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const screen = document.getElementById('loading-screen');
      if (!screen || screen.hidden) return;
      window.firstLoadingFrame = screen.textContent;
      observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  });
  await pc.click('#customLaunchBtn');
  await pc.waitForSelector('#resume-button', { timeout: 22000 });
  const firstFrame = await pc.evaluate(() => window.firstLoadingFrame);
  assert.match(firstFrame, /日轮石室/);
  assert.doesNotMatch(firstFrame, /炙热沙城|双爆破点|团队死斗/);
  assert.ok(!pc.url().includes('test123'));
  await pc.click('#resume-button');
  await pc.waitForSelector('#identity:not(:empty)');
  await pc.waitForFunction(() => document.querySelector('#hud').innerText.toLowerCase().includes('p90'));
  assert.equal(await pc.locator('#game-canvas').count(), 1);
  const scripts = await pc.evaluate(() =>
    performance.getEntriesByType('resource').map((r) => new URL(r.name).pathname)
  );
  assert.equal(scripts.filter((path) => /^\/perf\/assets\/main-[\w-]+\.js$/.test(path)).length, 1);
  assert.ok(!scripts.some((path) => path.endsWith('/play.js')));
  await checkCanvas(pc);
  await shot(pc, 'pc');
  const room = new URL(pc.url()).searchParams.get('room');
  assert.match(room, /^[A-F0-9]{6}$/);
  await pc.waitForFunction(() =>
    performance.getEntriesByType('resource').some((x) => x.name.includes('p90-vanilla.glb'))
  );
  await pc.waitForFunction(() => document.querySelector('#network-status').textContent.endsWith(' ms'));
  const seat = () => pc.evaluate(() => JSON.parse(sessionStorage.getItem('cs.resume.v1'))?.resumeToken);
  const before = await seat();
  assert.ok(before);
  await pc.reload();
  await pc.waitForSelector('#resume-button', { timeout: 22000 });
  assert.equal(new URL(pc.url()).searchParams.get('room'), room);
  assert.ok((await seat()) === before, 'Refresh must resume the same seat in a locked room');
  await pc.click('#resume-button');
  await pc.waitForFunction(() => document.querySelector('#hud').innerText.toLowerCase().includes('p90'));
  console.log('P90, RTT and locked refresh ok');
  await pc.keyboard.press('Escape');
  m = await load(true);
  await m.click('[data-quick-mode=infection]');
  await m.waitForTimeout(400);
  await shot(m, 'phone');
  await create(m);
  await m.waitForTimeout(400);
  await shot(m, 'create');
  for (const [width, height] of [
    [667, 375],
    [1024, 768],
    [390, 844],
    [844, 390],
  ]) {
    await m.setViewportSize({ width, height });
    await m.waitForTimeout(210);
    const rect = await m.locator('#customLaunchBtn').boundingBox();
    const password = await m.locator('#customRoomPassword').boundingBox();
    assert.ok(
      rect && password && password.y + password.height <= rect.y,
      'Password field is clipped at ' + width
    );
    assert.ok(
      rect && rect.x >= 0 && rect.x + rect.width <= width + 1 && rect.y + rect.height <= height + 1,
      JSON.stringify({ width, height, rect })
    );
    await shot(m, 'create-' + width);
  }
  await m.click('#closeCustomModal');
  await m.click('[data-room="de_pyramid:' + room + '"]');
  await m.fill('#roomPasswordInput', 'wrong');
  await m.click('#roomPasswordSubmit');
  await m.waitForSelector('#match-password-prompt input');
  // A player may spend longer than the join timeout looking up the password.
  if (process.env.INFECTION_QA_LONG_PASSWORD === '1') await m.waitForTimeout(32000);
  assert.ok(!m.url().includes('wrong'));
  await m.fill('#match-password-prompt input', 'test123');
  await m.click('#match-password-prompt button[type=submit]');
  await m.tap('#resume-button');
  await m.waitForSelector('#identity:not(:empty)');
  for (const [width, height] of [[667, 375], [1024, 768], [390, 844], [844, 390]]) {
    await m.setViewportSize({ width, height });
    await checkCanvas(m);
  }
  await shot(m, 'match');
  assert.equal(new URL(m.url()).searchParams.get('room'), room);
  await m.tap('#touch-controls [data-action=menu]');
  await m.tap('#leave-button');
  await m.waitForURL(url);
  assert.ok(
    await m.evaluate(() => sessionStorage.getItem('cs.resume.v1') === null),
    'Leave clears the saved seat'
  );
  await pc.close();
  await m.click('#quickJoinBtn');
  await m.waitForSelector('#resume-button');
  console.log('quick', m.url());
  await m.waitForTimeout(950);
  const listed = await (await fetch(url + 'rooms.json')).json();
  assert.ok(listed.rooms.some((r) => r.code === new URL(m.url()).searchParams.get('room') && !r.locked));
  const quickRoom = new URL(m.url()).searchParams.get('room');
  const other = await load(false);
  await other.click('[data-quick-mode=infection]');
  await other.click('#quickJoinBtn');
  await other.waitForSelector('#resume-button');
  assert.equal(new URL(other.url()).searchParams.get('room'), quickRoom);
  await other.goto(url + 'play/de_pyramid/?matchMode=infection&room=NOPE45&join=1&quickJoin=1');
  await other.waitForSelector('#resume-button');
  assert.equal(new URL(other.url()).searchParams.get('room'), quickRoom);
  console.log('public and quick retry ok', quickRoom);
  await other.goto(url + 'play/de_pyramid/?matchMode=infection&room=NOPE45&join=1');
  await other.waitForSelector('#loading-error:not([hidden])');
  assert.match(await other.locator('#loading-error-text').innerText(), /房间已经关闭/);
  const unused = await other.evaluate(
    () =>
      performance
        .getEntriesByType('resource')
        .filter((entry) => /\/weapons\/.*\.glb|\/gear\/[\w-]+-motion/.test(entry.name)).length
  );
  assert.equal(unused, 0, 'a closed room should not request weapon files');
  console.log('closed room did not start equipment downloads');
  await other.close();
  await m.close();
  pc = await load(false);
  await pc.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = () =>
      Promise.reject(new DOMException('Denied', 'NotAllowedError'));
  });
  const yaw = [];
  pc.on('websocket', (ws) =>
    ws.on('framesent', ({ payload }) => {
      const packet = JSON.parse(payload);
      if (packet.type === 'input') yaw.push(packet.yaw);
    })
  );
  await pc.goto(url + 'play/de_pyramid/?matchMode=infection&autostart=1&primary=awp');
  await pc.click('#resume-button');
  await pc.waitForSelector('#identity:not(:empty)');
  await pc.waitForTimeout(500);
  await pc.mouse.move(680, 350);
  await pc.mouse.move(920, 350, { steps: 8 });
  await pc.waitForTimeout(300);
  assert.ok(new Set(yaw).size > 1, 'Look input must still turn without pointer lock');
  for (const visible of [true, true, false]) {
    await pc.mouse.click(810, 330, { button: 'right' });
    await pc.waitForSelector('#scope', { state: visible ? 'visible' : 'hidden', timeout: 2500 });
  }
  console.log('fallback mouse and AWP zoom ok');
  // This synthetic mode exists only in the browser fixture. No test switch in production.
  const fixture = { id: 'practice', label: '模式测试', summary: '仅作回归', capacity: 8, autoRoster: true };
  await pc.route(origin + '/shared/match-modes.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body:
        "import {createModeRegistry,modeDefinitions} from '/shared/match-modes.js?original';export const matchModes=createModeRegistry([...modeDefinitions," +
        JSON.stringify(fixture) +
        ']);',
    })
  );
  await pc.route('**/perf/catalog.json*', async (route) => {
    const response = await route.fetch();
    const catalog = await response.json();
    const map = catalog.maps.find((m) => m.id === 'de_pyramid');
    map.modes.push(fixture.id);
    delete map.primaryWeapons;
    await route.fulfill({ response, json: catalog });
  });
  await pc.goto(url + '?mode=practice');
  await pc.waitForSelector('[data-quick-mode=practice].active');
  await create(pc);
  await pc.waitForSelector('[data-custom-mode=practice].active');
  assert.equal(await pc.locator('#primaryField:visible,#customWinTargetField:visible').count(), 0);
  assert.match(await pc.innerText('#customLaunchSummary'), /8 人/);
  await pc.route('**/perf/play/de_pyramid/?*', (route) =>
    route.fulfill({ contentType: 'text/html', body: 'fixture' })
  );
  await pc.click('#customLaunchBtn');
  await pc.waitForURL('**/perf/play/de_pyramid/?*');
  assert.deepEqual(Object.fromEntries(new URL(pc.url()).searchParams), {
    autostart: '1',
    matchMode: fixture.id,
  });
  console.log('fourth mode registration, picker and creation parameters ok');
  assert.deepEqual(bad, []);
} catch (e) {
  for (const p of [pc, m])
    if (p && !p.isClosed()) {
      console.log(p.url(), (await p.locator('body').innerText()).slice(0, 360));
      await shot(p, p === pc ? 'failpc' : 'failmb');
    }
  throw e;
} finally {
  await b.close();
  gateway.kill();
  await exited;
}

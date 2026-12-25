import { useMatchBuild } from './qa-match-page.mjs';
// End-to-end loopback smoke test. Only this process can stage the role transitions.
// No debug commands or client-controlled damage are exposed to the WebSocket host.
import { launch } from '../server/infection/host.js';
import { InfectionMatch } from '../server/infection/match.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
const { chromium } = await import(process.env.INFECTION_PLAYWRIGHT || 'playwright');
const output = resolve('artifacts/infection-local');
mkdirSync(output, { recursive: true });
const lab = resolve(output, 'lab.html');
execFileSync(process.execPath, ['scripts/infection-lab.mjs', lab]);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: ['--enable-unsafe-swiftshader'],
});
let h;
const errors = [];
const delayed = process.env.INFECTION_QA_DELAY === '1';
const hands = process.env.QA_HANDS || 'auto';
assert.ok(['auto', 'save', 'fallback'].includes(hands));
// Model an ordered WebSocket stream with deterministic jitter in each direction.
// No changes to the server's tick rate, input handling or reconnect policy.
let recovery = 'idle';
async function slowLink(page, probe) {
  await page.routeWebSocket('**/ws', (client) => {
    const server = client.connectToServer();
    let closed = false;
    function pipe(from, to) {
      let delivery = Promise.resolve(),
        deadline = 0,
        index = 0;
      from.onMessage((message) => {
        if (probe && recovery !== 'idle' && recovery !== 'restored') {
          const packet = JSON.parse(message);
          if (recovery === 'armed' && from === server && packet.state?.type === 'snapshotDelta') {
            // Simulate an unavailable base, not a dropped socket. Only the test proxy alters frames.
            packet.state.baseSid = -1;
            message = JSON.stringify(packet);
            recovery = 'missing';
          } else if (
            recovery === 'missing' &&
            from === client &&
            packet.type === 'snapAck' &&
            packet.ackSid === 0
          ) {
            recovery = 'requested';
          } else if (recovery === 'requested' && from === server && packet.state?.type === 'snapshot') {
            recovery = 'full';
          } else if (recovery === 'full' && from === client && packet.ackSid > 0) {
            recovery = 'restored';
          }
        }
        const now = performance.now();
        const jitter = [90, 140, 70, 110, 165, 80][index++ % 6];
        deadline = Math.max(deadline + 1, now + jitter);
        // Independent timers can run in reverse order under load. WebSocket
        // frames in one direction must remain ordered even during a stall.
        const due = deadline;
        delivery = delivery.then(async () => {
          if (closed) return;
          if (due > performance.now()) await pause(due - performance.now());
          if (!closed) to.send(message);
        });
      });
      from.onClose(() => {
        closed = true;
        to.close().catch(() => {});
      });
    }
    pipe(client, server);
    pipe(server, client);
  });
}
try {
  h = await launch({ port: 0 });
  const wait = async (f, desc) => {
    for (let j = 0; j < 150; j++) {
      if (f()) return;
      await pause(50);
    }
    throw Error('Timeout ' + desc);
  };
  const offline = await browser.newPage();
  offline.on('pageerror', (e) => errors.push(e.message));
  await offline.goto(pathToFileURL(lab).href);
  for (let i = 0; i < 30 && (await offline.isEnabled('#next')); i++) await offline.click('#next');
  console.log('offline', await offline.textContent('#stats'));
  assert.match(await offline.textContent('#stats'), /幸存方胜/);
  await offline.close();
  const src = 'http://127.0.0.1:' + h.port;
  const { models } = await (await fetch(src + '/config')).json();
  const haveRigs = !!models.alpha?.rig && !!models.carrier?.rig;
  const armTransfers = (page) =>
    page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .filter((x) => /\/(alpha|carrier)-(rig|first)\.glb/.test(x.name))
        .map((x) => ({ path: new URL(x.name).pathname, bytes: x.encodedBodySize, raw: x.decodedBodySize }))
    );
  const pages = await Promise.all(
    [false, true].map(async (touch) => {
      const p = await browser.newPage({
        viewport: touch ? { width: 844, height: 390 } : { width: 1152, height: 672 },
        hasTouch: touch,
        isMobile: touch,
      });
      await p.addInitScript((mode) => {
        performance.setResourceTimingBufferSize(2000);
        Object.defineProperty(navigator, 'connection', {
          value: { saveData: mode === 'save', effectiveType: '4g' },
        });
      }, hands);
      if (hands === 'fallback') {
        await p.route('**/*-rig.glb*', (route) =>
          route.fulfill({ contentType: 'model/gltf-binary', body: 'invalid rig' })
        );
      }
      p.on('pageerror', (e) => {
        errors.push(e.message);
        console.log('page error', e.message);
      });
      p.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning') console.log(m.type(), m.text().slice(0, 160));
      });
      p.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.url());
      });
      if (touch)
        await p.addInitScript(() => {
          localStorage.setItem(
            'dust2.touch-layout.v1',
            JSON.stringify({
              version: 1,
              buttons: {
                inspect: { hidden: true, x: 0.48, y: 0.9, size: 1, opacity: 1 },
              },
            })
          );
        });
      if (delayed) await slowLink(p, !touch);
      p.setDefaultTimeout(11000);
      await useMatchBuild(p, src);
      await p.route(src + '/perf/', (route) => route.fulfill({ contentType: 'text/html', body: 'Lobby' }));
      return p;
    })
  );
  const [pc, mb] = pages;
  async function verifyEntry(page) {
    const entry = page.locator('#pause-menu[data-entry="first"] .pause-card[data-tabbed="1"]');
    await entry.waitFor({ state: 'visible', timeout: 30000 });
    assert.equal(await entry.locator('#pause-title').textContent(), '准备就绪');
    assert.match(await entry.locator('#pause-context').textContent(), /房间 .*生化/);
    assert.match(await entry.locator('#resume-button').textContent(), /进入战场/);
    assert.equal(await entry.locator('.pause-footer').isVisible(), false);
    assert.equal(await entry.locator('[data-device-mode]:visible').count(), 3);
    await entry.locator('[data-device-mode=desktop]').click();
    assert.equal(await entry.locator('[data-device-mode=desktop]').getAttribute('aria-pressed'), 'true');
    await entry.locator('[data-device-mode=auto]').click();
    assert.equal(await entry.locator('[data-device-mode=auto]').getAttribute('aria-pressed'), 'true');
  }
  await pc.goto(src + '/play.html?map=de_pyramid&matchMode=infection&autostart=1');
  await pc.waitForSelector('#resume-button', { timeout: 30000 });
  await verifyEntry(pc);
  await pc.screenshot({ path: output + '/menu.jpg' });
  await pc.click('#resume-button');
  await pc.waitForSelector('#identity:not(:empty)');
  const code = new URL(pc.url()).searchParams.get('room');
  const r = h.rooms.get(code);
  const blended = new Set();
  const accept = r.input.bind(r);
  r.input = (peer, packet) => {
    const applied = accept(peer, packet);
    if (applied && packet.viewMix && Number.isFinite(r.match.actors.get(peer.id).input.viewTime))
      blended.add(peer.id);
    return applied;
  };
  await mb.goto(pc.url());
  await verifyEntry(mb);
  await mb.screenshot({ path: output + '/touch-entry.jpg' });
  await mb.tap('#resume-button');
  await mb.waitForSelector('#identity:not(:empty)');
  assert.equal(r.peers.size, 2);
  // Seed 1 leaves both testers on the human side. Pause the AI so the test
  // doesn't depend on the rate at which a headless renderer can aim.
  const m = (r.match = new InfectionMatch({ ...r.options, round: ++r.round, seed: 1 }));
  for (const a of m.actors.values()) m.link(a.id, true);
  r.baseline = null;
  await pc.bringToFront();
  await pc.keyboard.press('KeyB');
  await pc.waitForSelector('#buy-menu:not([hidden])');
  await pc.waitForFunction(() => !document.pointerLockElement);
  await pc.evaluate(() => {
    document.querySelector('#game-canvas').requestPointerLock = () =>
      Promise.reject(new DOMException('No user activation', 'SecurityError'));
  });
  while (m.state.phase === 'warmup') m.step();
  const [s, t] = m.actors.values();
  await Promise.all(
    pages.map((p) => p.waitForFunction(() => document.querySelector('#phase').textContent.includes('士气')))
  );
  await pc.bringToFront();
  await pc.waitForSelector('#buy-menu[hidden]', { state: 'attached' });
  await pc.waitForSelector('#mouse-recovery');
  await pc.mouse.click(576, 336);
  await pc.evaluate(() => { delete document.querySelector('#game-canvas').requestPointerLock; });
  await pc.mouse.click(576, 336);
  await pc.waitForFunction(() => document.pointerLockElement === document.querySelector('#game-canvas'));
  assert.equal(await pc.locator('#mouse-recovery').isVisible(), false);
  console.log('auto close, denied lock and canvas recovery passed');
  await pc.keyboard.press('KeyU');
  await pc.waitForSelector('#game-chat.open');
  await pc.keyboard.press('Digit1');
  await mb.waitForFunction(() => document.querySelector('#game-chat .chat-log').textContent.includes('集合守高点'));
  await pc.waitForFunction(() => JSON.parse(localStorage.getItem('cs.recent.players.v1') || '{}').players?.some(p => p.mode === 'infection' && p.name === '#2'));
  console.log('team radio and recent players OK');
  await pc.keyboard.down('Tab');
  await pc.waitForSelector('#scoreboard:not([hidden]) #score-body tr.own');
  assert.equal(await pc.locator('#score-body tr:not(.board-team)').count(), 16);
  await pc.keyboard.up('Tab');
  await pc.mouse.down();
  await pause(300);
  await pc.mouse.up();
  await wait(() => s.shots, 'pc fire');
  const rewinds = m.events.filter((e) => e.kind === 'shot' && e.id === s.id).map((e) => e.rewindMs || 0);
  assert.ok(
    rewinds.some((ms) => ms > 0) && rewinds.every((ms) => ms <= 200),
    'Rendered frame ack should enable bounded rewind'
  );
  console.log('PC shot rewind (ms)', rewinds);
  await mb.bringToFront();
  await mb.tap('#touch-controls [data-action=scoreboard]');
  await mb.waitForSelector('#score-body tr.own');
  await mb.tap('#dismiss-board');
  await mb.tap('#touch-controls [data-action=menu]');
  await mb.tap('#game-settings');
  await mb.waitForSelector('#settings-menu [data-panel=touch]:visible');
  await mb.tap('#settings-menu [data-tab=video]');
  await mb.waitForSelector('#settings-menu [data-panel=video]:visible');
  await mb.selectOption('#frame-limit', '30', { force: true });
  await mb.selectOption('#cs-radar-direction', 'north', { force: true });
  await mb.selectOption('#cs-flat-render-scale', '0.75', { force: true });
  await mb.locator('#cs-brightness').fill('108');
  assert.equal(await mb.evaluate(() => localStorage.getItem('dust2.frame-limit.v1')), '30');
  assert.equal(
    await mb.evaluate(() => JSON.parse(localStorage.getItem('dust2.cs-settings.v1')).radarRotate),
    false
  );
  assert.equal(await mb.evaluate(() => document.querySelector('#game-canvas').style.filter), 'brightness(108%)');
  await mb.tap('#settings-menu [data-tab=audio]');
  await mb.waitForSelector('#music-kit');
  await mb.locator('#master-volume').fill('0.35');
  assert.equal(await mb.inputValue('#volume'), '0.35');
  await mb.tap('#settings-menu [data-tab=touch]');
  await mb.tap('.touch-layout-open-btn');
  await mb.tap('#touch-layout-editor [data-cancel]');
  await mb.tap('#settings-menu [data-tab=crosshair]');
  await mb.waitForSelector('[data-panel=crosshair]:visible');
  await mb.tap('#settings-menu [data-tab=notices]');
  await mb.waitForSelector('[data-panel=notices] details');
  await mb.tap('#close-settings');
  await mb.tap('#resume-button');
  await mb.tap('.touch-fire');
  await wait(() => t.shots, 'mobile fire');
  await wait(() => blended.has(s.id) && blended.has(t.id), 'validated poses for desktop and touch');
  console.log('shots pc+mobile', s.shots, t.shots, 'both rendered poses confirmed');
  await mb.tap('#touch-controls [data-action=secondary]');
  await wait(() => t.kit.slot === 1, 'sidearm');
  await pause(1100);
  await mb.tap('#touch-controls [data-action=knife]');
  await wait(() => t.kit.slot === 2, 'knife');
  await mb.waitForFunction(() => document.querySelector('#slot3').classList.contains('selected'));
  await mb.tap('#touch-controls [data-action=primary]');
  await wait(() => t.kit.slot === 0, 'main');
  // Let the full equip animation settle before capturing the default HUD.
  await pause(1600);
  await mb.screenshot({ path: output + '/mobile.jpg' });
  const grenadeEvents = (kind, actor) => m.events.filter((e) => e.kind === kind && e.id === actor.id);
  const rounds = t.kit.slots[0].ammo;
  await mb.tap('#touch-controls [data-action=utility]');
  await wait(() => grenadeEvents('throw', t).length === 1, 'touch HE throw');
  await mb.waitForSelector('#touch-controls [data-action=utility]:disabled');
  await pause(145);
  await mb.screenshot({ path: output + '/throw.jpg', quality: 95 });
  assert.equal(t.kit.grenades, 0);
  assert.equal(t.kit.slots[0].ammo, rounds);
  await wait(() => grenadeEvents('blast', t).length === 1, 'one HE explosion');
  await mb.tap('.touch-fire');
  await wait(() => t.kit.slots[0].ammo < rounds, 'rifle resumes after HE');
  await mb.waitForFunction(() =>
    performance.getEntriesByType('resource').some((r) => r.name.includes('hegrenade-motion'))
  );
  const heFiles = await mb.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((r) => r.name.includes('hegrenade-motion') || r.name.includes('hegrenade.glb'))
      .map((r) => [new URL(r.name).pathname, r.encodedBodySize])
  );
  assert.equal(heFiles.length, 2);
  console.log('HE throw and rifle resumed', JSON.stringify(heFiles));
  for (const [width, height] of [
    [320, 568],
    [568, 320],
    [375, 667],
    [390, 844],
    [768, 1024],
    [667, 375],
    [1024, 768],
    [844, 390],
  ]) {
    await mb.setViewportSize({ width, height });
    const overlaps = await mb.evaluate(() => {
      const transient = [...document.querySelectorAll('.touch-alt[hidden],.touch-use[hidden]')];
      for (const button of transient) button.hidden = false;
      const nodes = [
        ...document.querySelectorAll(
          '#touch-controls button,.touch-joystick,#health,.ammo-stat,#identity,#phase'
        ),
      ].filter((n) => n.getClientRects().length);
      const overlaps = [];
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i].getBoundingClientRect();
        if (a.x < 0 || a.y < 0 || a.bottom > innerHeight || a.right > innerWidth)
          overlaps.push([nodes[i].dataset.layoutId || nodes[i].id || nodes[i].className, 'offscreen']);
        for (const b of nodes.slice(i + 1)) {
          const r = b.getBoundingClientRect();
          if (
            Math.min(a.right, r.right) - Math.max(a.left, r.left) > 2 &&
            Math.min(a.bottom, r.bottom) - Math.max(a.top, r.top) > 2
          )
            overlaps.push([
              nodes[i].dataset.layoutId || nodes[i].id || nodes[i].className,
              b.dataset.layoutId || b.id || b.className,
            ]);
        }
      }
      for (const button of transient) button.hidden = true;
      return overlaps;
    });
    if (width === 390) {
      await pause(800);
      await mb.screenshot({ path: output + '/portrait.jpg' });
    }
    if (overlaps.length) errors.push([width, height, overlaps]);
  }
  await pc.bringToFront();
  await pause(500);
  await pc.screenshot({ path: output + '/pc.jpg' });
  if (!(await pc.evaluate(() => !!document.pointerLockElement))) await pc.click('#mouse-recovery');
  await pc.keyboard.press('Digit4');
  await wait(() => grenadeEvents('throw', s).length === 1, 'keyboard HE throw');
  await pc.keyboard.press('Digit2');
  await wait(() => s.kit.slot === 1, 'switch during HE');
  await wait(() => grenadeEvents('blast', s).length === 1, 'keyboard HE explosion');
  assert.equal(s.kit.grenades, 0);
  await pc.keyboard.press('Digit1');
  await wait(() => s.kit.slot === 0, 'restore rifle');
  console.log('keyboard HE switch and blast passed');

  const p = [...r.peers.values()][0],
    orig = p.socket;
  if (delayed) {
    const ammo = s.kit.slots[0].ammo;
    recovery = 'armed';
    await wait(() => recovery === 'restored', 'in-place snapshot recovery');
    assert.equal(p.socket, orig);
    assert.equal(s.kit.slots[0].ammo, ammo);
    console.log('missing baseline recovered in place');
  }
  p.socket.terminate();
  await wait(() => p.socket && p.socket !== orig, 'resume websocket');
  await pause(500);
  console.log('reconnected', p.id, 'ammo', s.kit.slots[0].ammo, 'delayed', delayed);
  assert.equal(r.peers.size, 2);
  assert.equal(p.id, s.id);
  assert.equal(s.kit.slots[0].ammo, 30 - s.shots);
  const a = [...m.actors.values()].find((a) => a.spec.base === 'alpha');
  const infect = (t) => ({
    round: m.round,
    type: 'claw',
    id: a.id,
    life: a.state.life,
    target: t.id,
    targetLife: t.state.life,
  });
  if (haveRigs) {
    const first = await armTransfers(mb);
    assert.equal(first.filter((x) => x.path.includes('-first.')).length, 0, 'never preload a full view');
    assert.equal(first.length, hands === 'save' ? 0 : 2, 'respect data saver and preload budget');
  }
  m.resolve(m.state.time, [infect(t)]);
  await mb.bringToFront();
  await mb.waitForFunction(() => document.querySelector('#identity').textContent.includes('幽灵'));
  await pause(900);
  assert.match(await mb.locator('#toast').textContent(), /感染.*幽灵/);
  await mb.screenshot({ path: output + '/ghost.jpg' });
  await mb.tap('.touch-alt');
  await wait(() => m.events.some((e) => e.id === t.id && e.kind === 'heavy'), 'ghost heavy');
  m.resolve(
    m.state.time,
    [...m.actors.values()]
      .filter((q) => q.kit && q !== s)
      .slice(0, 10)
      .map(infect)
  );
  await pc.bringToFront();
  await pc.waitForFunction(() => document.querySelector('#phase').textContent.includes('最后防线'));
  await pc.keyboard.press('KeyF');
  await wait(() => s.spec.base === 'guardian', 'transform');
  await pause(900);
  assert.match(await pc.locator('#toast').textContent(), /守卫.*永久淘汰/);
  await pc.screenshot({ path: output + '/guard.jpg' });
  console.log('finale', s.spec.name, t.spec.name, 'errors', errors);
  // Seed 2200 selects the touch tester as the initial shield-bearing role.
  const next = (r.match = new InfectionMatch({ ...r.options, round: ++r.round, seed: 2200 }));
  for (const actor of next.actors.values()) next.link(actor.id, true);
  r.baseline = null;
  while (next.state.phase === 'warmup') next.step();
  const leader = next.actors.get(t.id);
  assert.equal(leader.spec.skill, 'shield');
  await mb.bringToFront();
  const inspect = mb.locator('#touch-controls [data-action=inspect]');
  const skillKey = mb.locator(
    '#touch-controls [data-action=inspect][data-action-kind=skill][data-layout-fallback]'
  );
  await skillKey.waitFor({ state: 'visible' });
  const savedLayout = await mb.evaluate(() => localStorage.getItem('dust2.touch-layout.v1'));
  for (const [width, height] of [
    [390, 844],
    [844, 390],
  ]) {
    await mb.setViewportSize({ width, height });
    await mb.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await skillKey.isVisible(), true);
    assert.equal(await skillKey.getAttribute('aria-label'), '开启护盾');
    assert.equal(
      await skillKey.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2) === el;
      }),
      true,
      'skill center receives input'
    );
  }
  assert.ok(!(await mb.textContent('#toast')).includes('最后防线'), 'previous round announcement cleared');
  if (haveRigs) {
    if (hands !== 'auto') {
      const file = hands === 'save' ? '/alpha-rig.glb' : '/alpha-first.glb';
      await mb.waitForFunction(
        (file) =>
          performance.getEntriesByType('resource').some((entry) => new URL(entry.name).pathname === file),
        file
      );
      await pause(500);
    }
    const list = await armTransfers(mb);
    const expected = hands === 'fallback' ? 'first' : 'rig';
    const used = list.filter((x) => x.path.includes('-' + expected + '.'));
    assert.deepEqual(used.map((x) => x.path).sort(), [
      '/alpha-' + expected + '.glb',
      '/carrier-' + expected + '.glb',
    ]);
    assert.equal(list.length, expected === 'rig' ? 2 : 4, 'a versioned file is requested at most once');
    if (expected === 'rig') {
      for (const { path, bytes, raw } of used) {
        assert.equal(raw, models[path.split('-')[0].slice(1)].rigBytes);
        assert.ok(bytes > 0 && bytes < raw);
      }
    }
    console.log('first-person', hands, JSON.stringify(list));
  }
  await mb.screenshot({ path: output + '/shield.jpg', quality: 93 });
  await skillKey.tap();
  await wait(() => leader.state.shieldUntil > next.state.time, 'shield with hidden inspect');
  assert.equal(
    await mb.evaluate(() => JSON.parse(localStorage.getItem('dust2.touch-layout.v1')).buttons.inspect.hidden),
    true
  );
  // Stage elimination. The native touch buttons should now switch between living allies.
  const [victim, killer] = [...next.actors.values()].filter((actor) => actor.kit);
  const action = (type, from, to) => ({
    round: next.round,
    type,
    id: from.id,
    life: from.state.life,
    target: to.id,
    targetLife: to.state.life,
    heavy: true,
  });
  next.resolve(next.state.time, [action('claw', leader, victim)]);
  await mb.waitForFunction(() => document.querySelector('#kill-title').textContent === '感染成功');
  assert.equal(await mb.locator('#kill-victim').textContent(), '#' + victim.id);
  next.resolve(next.state.time, Array(50).fill(action('blade', killer, leader)));
  assert.equal(leader.state.status, 'out');
  await mb.waitForFunction(() => document.querySelector('#identity').textContent.startsWith('观战 #'));
  await inspect.waitFor({ state: 'hidden' });
  assert.equal(await inspect.getAttribute('data-layout-fallback'), null);
  assert.equal(await inspect.getAttribute('data-action-kind'), null);
  assert.equal(await inspect.getAttribute('aria-label'), '检视武器');
  assert.equal(await mb.evaluate(() => localStorage.getItem('dust2.touch-layout.v1')), savedLayout);
  console.log('hidden inspect reserved for shield through orientation changes, restored after elimination');
  const watching = await mb.locator('#identity').textContent();
  await mb.tap('.touch-fire');
  await mb.waitForFunction((before) => document.querySelector('#identity').textContent !== before, watching);
  await mb.tap('.touch-alt');
  await mb.waitForFunction((before) => document.querySelector('#identity').textContent === before, watching);
  console.log('touch spectator cycling ok');
  // Spectator CSS also hides equipment. Verify that the user's own layout
  // still hides inspect after the player is alive with an ordinary kit.
  const again = (r.match = new InfectionMatch({ ...r.options, round: ++r.round, seed: 1 }));
  for (const actor of again.actors.values()) again.link(actor.id, true);
  r.baseline = null;
  await mb.waitForFunction(
    () =>
      document.querySelector('#phase').textContent.includes('准备阶段') &&
      !document.body.classList.contains('touch-spectator')
  );
  await mb.waitForSelector('#touch-controls [data-action=primary]:enabled');
  assert.equal(await inspect.evaluate((el) => el.hidden), false, 'inspect is allowed for the new human role');
  assert.equal(await inspect.isVisible(), false, 'saved hidden preference is reapplied');
  assert.equal(await inspect.getAttribute('data-layout-fallback'), null);
  assert.equal(await mb.evaluate(() => localStorage.getItem('dust2.touch-layout.v1')), savedLayout);
  await mb.tap('#touch-controls [data-action=knife]');
  await wait(() => again.actors.get(t.id).kit.slot === 2, 'touch switch in warmup');
  console.log('fresh human kit, hidden inspect and warmup weapon switch ok');
  while (again.state.phase === 'warmup') again.step();
  await mb.waitForFunction(() => document.querySelector('#phase').textContent.includes('士气'));
  const { loadout } = await import('../server/infection/combat.js');
  const shooter = again.actors.get(t.id);
  for (const [weapon, mode] of [['ssg08', 'scope'], ['sg553', 'optic']]) {
    shooter.kit = loadout(weapon);
    r.baseline = null;
    await mb.locator('.touch-alt:enabled').filter({ hasText: '开镜' }).waitFor({ state: 'visible' });
    await mb.tap('.touch-alt');
    await mb.waitForSelector('#scope:not([hidden])[data-mode=' + mode + ']');
    await wait(() => again.actors.get(t.id).input.alt, weapon + ' scoped input');
    shooter.kit = loadout('ak47');
    r.baseline = null;
    await mb.waitForSelector('.touch-alt', { state: 'hidden' });
    await mb.waitForSelector('#scope', { state: 'hidden', timeout: 1500 });
  }
  console.log('touch scope, optic and switch reset passed');
  await mb.tap('#touch-controls [data-action=menu]');
  await mb.tap('#leave-button');
  await mb.waitForURL(src + '/perf/');
  console.log('shared settings, scoreboard, hidden inspect skill and leave passed');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  h?.close();
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  load(url, context, nextLoad) {
    const clean = url.split('?')[0];
    if (clean.endsWith('.css')) {
      return { format: 'module', shortCircuit: true, source: 'export default "";' };
    }
    if (/\.(?:svg|png|webp|jpg)$/i.test(clean)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    return nextLoad(url, context);
  },
});

function makeElement(tag = 'div', id = '') {
  const classes = new Set();
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    textContent: '',
    hidden: false,
    title: '',
    src: '',
    alt: '',
    dataset: {},
    style: { setProperty: () => {} },
    children,
    get lastElementChild() { return children[children.length - 1] || null; },
    parentElement: null,
    offsetWidth: 0,
    innerHTML: '',
    addEventListener: () => {},
    get className() {
      return [...classes].join(' ');
    },
    set className(v) {
      classes.clear();
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
    },
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : Boolean(force);
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    append: (...nodes) => {
      for (const n of nodes) {
        if (n && typeof n === 'object') n.parentElement = el;
        children.push(n);
      }
    },
    appendChild: (n) => {
      if (n && typeof n === 'object') n.parentElement = el;
      children.push(n);
      return n;
    },
    replaceChildren: (...nodes) => {
      children.length = 0;
      el.append(...nodes);
    },
    replaceWith: () => {},
    remove: () => {
      if (!el.parentElement) return;
      const idx = el.parentElement.children.indexOf(el);
      if (idx >= 0) el.parentElement.children.splice(idx, 1);
    },
    querySelector: () => makeElement('span'),
    querySelectorAll: () => [],
    getContext: () => null,
  };
  return el;
}

test('HUD.event processes shot, hit, and kill events cleanly without throwing ReferenceError', async () => {
  const prevDoc = globalThis.document;
  const prevImage = globalThis.Image;
  const byId = new Map();
  const register = (id, tag = 'div') => {
    const el = makeElement(tag, id);
    byId.set(id, el);
    return el;
  };
  const hudRoot = register('hud');
  const weaponWrap = makeElement('div');
  const weaponName = register('weapon-name');
  weaponWrap.append(weaponName);
  const hitmarker = register('hitmarker');
  const hitDamage = register('hit-damage');
  const damageVignette = register('damage-vignette');
  const killFeed = register('kill-feed');
  const killConfirm = register('kill-confirm');
  register('kill-title');
  register('kill-victim');
  register('kill-weapon');
  register('kill-combo');
  register('toast');
  register('radar', 'canvas');

  globalThis.Image = class FakeImage {
    constructor() { this.src = ''; }
  };
  globalThis.document = {
    baseURI: 'https://example.test/perf/',
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => (sel === '.health-stat' ? hudRoot : null),
    createElement: (tag) => makeElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    createDocumentFragment: () => makeElement('fragment'),
  };

  try {
    const { HUD } = await import('../client/hud.js');
    const hud = new HUD();
    // Neutralize DOM-heavy sub-components whose own modules are tested separately.
    hud.deathScreen = { event: () => {}, update: () => {}, reset: () => {} };
    const cardUpdates = [];
    hud.killCards = { update: (snap, me) => cardUpdates.push({ snap, me }), reset: () => {} };

    const mePlayer = { id: 'p1', name: 'Hero', team: 'T', alive: true, health: 100, roundKills: 1, lifeKills: 1, killCards: [{ weapon: 'ak47', headshot: true }] };
    const enemyPlayer = { id: 'p2', name: 'Bot', team: 'CT', alive: false, health: 0, x: 10, y: 0, z: -5 };
    const snapshot = {
      mode: 'defuse',
      round: { number: 1, phase: 'live' },
      players: [mePlayer, enemyPlayer],
    };

    // 1. Own shot + enemy shot must never throw; enemy shot must reveal enemy on radar.
    hud.event({ id: 1, type: 'shot', shooterId: 'p1', weapon: 'ak47', origin: { x: 0, y: 1.6, z: 0 }, end: { x: 10, y: 1.6, z: -5 } }, snapshot, 'p1');
    assert.equal(hud.revealed.has('p1'), false);
    hud.event({ id: 2, type: 'shot', shooterId: 'p2', weapon: 'm4a1', origin: { x: 10, y: 1.6, z: -5 }, end: { x: 0, y: 1.6, z: 0 } }, snapshot, 'p1');
    assert.equal(hud.revealed.has('p2'), true, 'enemy shot should reveal shooter on radar');

    // 2. Hit feedback (marker + damage label + incoming damage vignette).
    hud.event({ id: 3, type: 'hit', shooterId: 'p1', targetId: 'p2', headshot: true, damage: 108, weapon: 'ak47' }, snapshot, 'p1');
    assert.equal(hitmarker.style.opacity, '1');
    assert.equal(hitDamage.style.opacity, '1');
    assert.equal(hitDamage.textContent, '爆头 108');

    hud.event({ id: 4, type: 'hit', shooterId: 'p2', targetId: 'p1', headshot: false, damage: 27, weapon: 'm4a1' }, snapshot, 'p1');
    assert.equal(damageVignette.style.opacity, '1');

    // 3. Kill event (own kill + kill feed + kill cards + radar clear).
    hud.event({
      id: 5,
      type: 'kill',
      killerId: 'p1',
      victimId: 'p2',
      weapon: 'ak47',
      headshot: true,
      killerRoundKills: 1,
      killerLifeKills: 1,
    }, snapshot, 'p1');
    assert.equal(cardUpdates.length, 1);
    assert.equal(cardUpdates[0].me.id, 'p1');
    assert.equal(killFeed.children.length, 1);
    assert.equal(killConfirm.classList.contains('visible'), true);
    assert.equal(hud.revealed.has('p2'), false);

    // 4. Assist kill must also resolve me?.controllerId without throwing.
    hud.event({
      id: 6,
      type: 'kill',
      killerId: 'p3',
      victimId: 'p2',
      assisterId: 'p1',
      assisterDamage: 65,
      weapon: 'ak47',
    }, snapshot, 'p1');
    assert.equal(killFeed.children.length, 2);

    // A new round may arrive before the old feedback timers expire.
    hud.toast('上一局');
    hud.reset();
    assert.equal(killFeed.children.length, 0);
    assert.equal(byId.get('toast').textContent, '');
    assert.equal(byId.get('toast').style.opacity, '0');
    assert.equal(hitmarker.style.opacity, '0');
    assert.equal(hitDamage.style.opacity, '0');
    assert.equal(hitDamage.textContent, '');
    assert.equal(damageVignette.style.opacity, '0');
    assert.equal(killConfirm.classList.contains('visible'), false);
  } finally {
    globalThis.document = prevDoc;
    globalThis.Image = prevImage;
  }
});

test('shared HUD frame retains latency meaning, loadout and team state across rooms', async () => {
  const { HUD } = await import('../client/hud.js');
  const prevDoc = globalThis.document;
  const root = makeElement('div', 'hud');
  const originalSet = root.setAttribute;
  let writes = 0;
  root.setAttribute = (key,value) => { if(key === 'data-team') writes++; originalSet(key,value); };
  const elements = Object.fromEntries(['score-ct', 'score-t', 'mode-label', 'room-label', 'board-room', 'network-status']
    .map(id => [id, makeElement('span',id)]));
  const hud = Object.assign(Object.create(HUD.prototype), {
    elements, feed: [], seenEvents: new Set(), revealed: new Map(),
    deathScreen: {reset() {}}, killCards: {reset() {}},
    loadout: { update(self) { this.weapon = self.weapon; } },
    updateVitals(self, meta) { this.hint = meta.labels?.hint; },
  });
  globalThis.document = { getElementById: () => root };
  try {
    const snap = { time: 3100, room: '81123', scores: {CT: 6, T: 10} };
    const me = { id: 3, weapon: 'knife', team: 'T' };
    const frame = { modeLabel: '生化对抗', boardLabel: '金字塔 · 81123 号房', labels: {hint: '护盾生效'} };
    assert.equal(hud.updateFrame(snap, me, {...frame, time: 100}), 0);
    assert.equal(elements['network-status'].textContent, '连接中');
    assert.equal(elements['score-ct'].textContent, '6');
    assert.equal(elements['score-t'].textContent, '10');
    assert.equal(elements['board-room'].textContent, frame.boardLabel);
    assert.equal(hud.hint, frame.labels.hint);
    assert.equal(hud.loadout.weapon, 'knife');
    assert.equal(hud.updateFrame(snap, me, {...frame, time: 3100, ping: 51}), 3);
    assert.equal(elements['network-status'].textContent, '51 ms');
    assert.ok(elements['network-status'].style.color);
    assert.equal(writes, 1, 'an unchanged team should not trigger a DOM update');
    hud.revealed.set(4, {});
    const tick = hud.updateFrame({...snap,room:'LOCAL'}, {...me,team:'CT'}, {
      modeLabel:'经典爆破', time:3500, transport:'LOCAL', ping:0, fps:60
    });
    assert.equal(tick, 0);
    assert.equal(hud.revealed.size, 0);
    assert.equal(writes, 2);
    assert.equal(hud.hint, undefined);
    assert.equal(elements['board-room'].textContent, '本地人机 · 经典爆破');
    assert.equal(elements['network-status'].textContent, '0 ms · 本地人机 · 60 FPS');
    assert.equal(elements['network-status'].style.color, '');
  } finally {
    globalThis.document = prevDoc;
  }
});

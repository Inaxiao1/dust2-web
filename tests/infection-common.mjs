import assert from 'node:assert/strict';
import test from 'node:test';
import { moveLook, holdScope, cycleScope } from '../client/desktop-mouse.js';
import { MatchView } from '../client/match-view.js';
import { readLocalEquipment } from '../client/toy-cloud-progress.js';
import { readStoredResume, saveStoredResume } from '../client/room-history.js';
import { STARTER_SKINS, STARTER_GLOVE_ID, createEmptyProgress } from '../shared/progression.js';
import { getWeapon } from '../shared/weapons.js';

test('Shared mouse look scales for zoom, wraps yaw and only limits pitch', () => {
  const look = (fov, invert = false) => {
    const angles = { yaw: 0, pitch: 0 };
    moveLook(angles, 80, 60, 1, fov, 2, 1, 1, invert);
    return angles;
  };
  const wide = look(90),
    narrow = look(40);
  assert.ok(wide.yaw < narrow.yaw && narrow.yaw < 0);
  assert.equal(look(90, true).pitch, -wide.pitch);
  const start = wide.yaw;
  for (let i = 0; i < 400; i++) {
    const before = wide.yaw;
    moveLook(wide, 120, 800, 1, 90, 2, 1, 1, false);
    assert.ok(wide.yaw !== before && Math.abs(wide.yaw) <= Math.PI);
  }
  assert.notEqual(start, wide.yaw);
  assert.equal(wide.pitch, -1.48);
  const frozen = { ...wide };
  moveLook(wide, NaN, 0, 1, 90, 2, 1, 1, true);
  assert.deepEqual(wide, frozen);
});

test('AWP cycles two magnifications and respects mouse hold vs touch toggle', () => {
  const awp = getWeapon('awp');
  assert.deepEqual(
    [0, 1, 2].map((level) => cycleScope(awp, level)),
    [1, 2, 0]
  );
  assert.equal(cycleScope(getWeapon('ak47'), 0), 0);
  assert.equal(holdScope(true, 'Mouse2'), true);
  assert.equal(holdScope(true, 'Virtual:altFire'), false);
  assert.equal(holdScope(true, 'drag-tap'), false);
  assert.equal(holdScope(false, 'Mouse2'), false);
});

test('Local first person equipment reads the active career without granting or writing anything', () => {
  const progress = createEmptyProgress('a');
  progress.grantedSkins = ['ak47-vulcan'];
  progress.grantedGloves = ['specialist-crimson-kimono'];
  const store = {
    'cs.progression.v1.a': progress,
    'dust2.skins.v1': { ak47: 'ak47-vulcan', p90: 'ak47-vulcan' },
    'dust2.gloves.v1': { equipped: 'specialist-crimson-kimono' },
  };
  const storage = { readJSON: (key, fallback) => store[key] ?? fallback };
  const initial = structuredClone(store);
  const a = readLocalEquipment('a', storage),
    b = readLocalEquipment('b', storage);
  assert.equal(a.skins.ak47, 'ak47-vulcan');
  assert.equal(a.skins.p90, STARTER_SKINS.p90);
  assert.equal(a.glove, 'specialist-crimson-kimono');
  assert.equal(b.skins.ak47, STARTER_SKINS.ak47);
  assert.equal(b.glove, STARTER_GLOVE_ID);
  assert.deepEqual(store, initial);
});

test('Seat recovery cannot cross maps or rooms, expires and clears on leave', () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const data = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (k) => data.get(k),
      setItem: (k, v) => data.set(k, v),
      removeItem: (k) => data.delete(k),
    },
  });
  try {
    const seat = ['de_pyramid', 'ABCDEF'];
    saveStoredResume(...seat, 'local', 12000);
    assert.equal(readStoredResume('de_ancient', seat[1]), null);
    assert.equal(readStoredResume(seat[0], 'ABCD99'), null);
    assert.equal(readStoredResume(...seat), 'local');
    saveStoredResume(...seat, 'local', -1000);
    assert.equal(readStoredResume(...seat), null);
    assert.equal(data.size, 0);
    saveStoredResume(...seat, 'local', 12000);
    saveStoredResume(...seat, null, 0);
    assert.equal(data.size, 0);
  } finally {
    if (before) Object.defineProperty(globalThis, 'sessionStorage', before);
    else delete globalThis.sessionStorage;
  }
});

test('Infection spectators follow living allies, late joiners may watch either side', () => {
  const view = new MatchView();
  const me = { id: 1, team: 'T', alive: false };
  const roster = {
    mode: 'infection',
    players: [
      me,
      { id: 2, team: 'CT', alive: true },
      { id: 3, team: 'T', alive: true },
      { id: 4, team: 'T', alive: true },
    ],
  };
  view.update(me, roster, 0);
  assert.equal(view.targetId, 3);
  view.cycle(me, roster, -1);
  assert.equal(view.targetId, 4);
  roster.players[3].alive = false;
  view.update(me, roster, 2000);
  assert.equal(view.targetId, 3);
  me.waiting = true;
  view.cycle(me, roster);
  assert.equal(view.targetId, 2);
  me.waiting = false;
  me.alive = true;
  view.update(me, roster, 3000);
  assert.equal(view.targetId, null);
});

test('AFK warnings and shop failures leave the match running, kicks and join errors remain terminal', async () => {
  const { handleInfectionNotice } = await import('../client/infection/presentation.js');
  const messages = [], purchases = [];
  const handle = (code) => handleInfectionNotice({ code, message: code },
    { result: (r) => purchases.push(r) }, (m) => messages.push(m));
  assert.equal(handle('AFK_WARNING'), true);
  assert.equal(purchases.length, 0);
  assert.equal(handle('BUY_RATE'), true);
  assert.deepEqual(purchases, [{ ok: false, message: 'BUY_RATE' }]);
  for (const code of ['AFK_KICK', 'ANTICHEAT_KICK', 'RESUME_EXPIRED']) assert.equal(handle(code), false);
  assert.deepEqual(messages, ['AFK_WARNING', 'BUY_RATE']);
});

test('infection HUD separates conversions, temporary downs and permanent eliminations', async () => {
  const { infectionConfirmation } = await import('../client/infection/presentation.js');
  const show = (kind, by = '1', id = '2') => infectionConfirmation({ kind, by, id, head: true }, '1');
  assert.deepEqual(show('infect'), { title: '感染成功', victim: '#2' });
  assert.deepEqual(show('down'), { title: '爆头击倒', victim: '#2', headshot: true });
  assert.deepEqual(show('eliminate'), { title: '永久淘汰', victim: '#2' });
  assert.equal(show('hit'), null);
  assert.equal(show('infect', '2', '1'), null);
  assert.equal(show('down', '1', '1'), null);
});

test('shared movement mixes keyboard and stick and suppresses menu input', async () => {
  const { movementInput } = await import('../client/controls.js');
  const keys = { down: k => ['forward', 'left', 'jump'].includes(k) };
  const touch = { axes: { forward: 0.6, right: 0.5 } };
  assert.deepEqual(movementInput(keys, touch, true), { forward: 1, right: -0.5, jump: true, crouch: false, walk: false });
  assert.deepEqual(movementInput(keys, touch, false), { forward: 0, right: 0, jump: false, crouch: false, walk: false });
});

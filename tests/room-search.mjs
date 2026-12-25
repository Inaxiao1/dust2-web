import assert from 'node:assert/strict';
import test from 'node:test';
import { SameMapSearch, isPasswordChallenge, promptRoomPassword, consumeStagedRoomPassword, clearStagedRoomPassword } from '../client/room-access.js';
import { createModeRegistry, modeDefinitions } from '../shared/match-modes.js';

const standard = { id: 'de_dust2' };
const arena = { id: 'de_pyramid', modes: ['infection'] };
const join = (fields) => ({
  action: 'join',
  room: { mapId: standard.id, mode: 'deathmatch', code: 'join01', ...fields },
});

test('same-map search can join compatible modes but only creates the requested mode', async () => {
  const recommendations = [join(), { action: 'create', mapId: standard.id, mode: 'deathmatch' }, null];
  const calls = [];
  const search = new SameMapSearch({
    map: standard,
    mode: 'defuse',
    createOnMiss: true,
    lookup: (mode, mapId, exclude) => {
      calls.push([mode, mapId, [...exclude]]);
      return recommendations.shift();
    },
  });
  assert.equal((await search.next(' miss00 ')).room.code, 'JOIN01');
  assert.equal(await search.next('JOIN01'), null);
  assert.deepEqual(calls[1], ['defuse', 'de_dust2', ['MISS00', 'JOIN01']]);
  assert.equal(search.originalRoom, 'MISS00');
  assert.deepEqual(await search.next('MISS00'), {
    action: 'create',
    mapId: 'de_dust2',
    mode: 'defuse',
    winTarget: 5,
  });
});

test('excluded, locked, full, ended, unsupported or mismatched destinations do not redirect a player', async () => {
  for (const rec of [
    join({ code: 'lost99' }),
    join({ code: 'bad url' }),
    join({ locked: true }),
    join({ full: true }),
    join({ capacity: 10, humans: 10 }),
    join({ phase: 'matchEnded' }),
    join({ joinable: false }),
    join({ mapId: arena.id }),
    join({ mode: 'infection' }),
    join({ mode: 'unknown' }),
    { action: 'create', mapId: arena.id, mode: 'infection' },
    { action: 'join' },
    { action: 'none' },
  ]) {
    const search = new SameMapSearch({ map: standard, mode: 'any', createOnMiss: true, lookup: () => rec });
    assert.equal(await search.next('LOST99'), null, JSON.stringify(rec));
  }
  const full = new SameMapSearch({
    map: standard,
    mode: 'defuse',
    createOnMiss: true,
    lookup: () => ({ clusterFull: true, message: '满员' }),
  });
  assert.deepEqual(await full.next('FRST'), { action: 'full', message: '满员' });
});

test('same-map search handles role-specific maps and newly registered modes without special cases', async () => {
  const registry = createModeRegistry([...modeDefinitions, { id: 'practice', label: '训练', capacity: 8 }]);
  for (const [map, mode] of [
    [arena, 'infection'],
    [{ id: 'de_test', modes: ['practice'] }, 'practice'],
  ]) {
    const search = new SameMapSearch({ map, mode, registry, createOnMiss: true, lookup: null });
    assert.deepEqual(await search.next('LOST99'), { action: 'create', mode, mapId: map.id, ...(mode === 'infection' ? {winTarget: 9} : {}) });
    const miss = new SameMapSearch({ map, mode, registry, lookup: null });
    assert.equal(await miss.next('LOST99'), null);
  }
});

test('a cancelled or repeated search cannot hand off to a late destination', async () => {
  const controller = new AbortController();
  let ready;
  const search = new SameMapSearch({
    map: standard,
    mode: 'defuse',
    createOnMiss: true,
    lookup: (_mode, _map, _skip, signal) => {
      assert.equal(signal, controller.signal);
      return new Promise((resolve) => {
        ready = resolve;
      });
    },
  });
  const late = search.next('AAAA', controller.signal);
  assert.equal(search.available, false);
  assert.equal(await search.next('BBBB'), null);
  controller.abort();
  ready(join());
  assert.equal(await late, null);
  assert.equal(await search.next('CCCC', controller.signal), null);
  assert.equal(search.attempts, 1);
  assert.deepEqual([...search.triedRooms], ['AAAA']);
});

test('retry budget counts attempts even when the same failed room code repeats', async () => {
  let calls = 0;
  const search = new SameMapSearch({
    map: arena,
    mode: 'infection',
    lookup: () => {
      calls++;
      return null;
    },
  });
  for (let i = 0; i < 12; i++) await search.next('NOPE45');
  assert.equal(search.available, false);
  assert.equal(search.attempts, 5);
  assert.equal(calls, 5);
});

test('password challenges only accept credentials for the intended room and cancel on exit', async (t) => {
  const initial = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const items = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: { getItem: (k) => items.get(k), removeItem: (k) => items.delete(k) },
  });
  t.after(() => {
    if (initial) Object.defineProperty(globalThis, 'sessionStorage', initial);
    else delete globalThis.sessionStorage;
  });
  for (const code of ['PASSWORD_REQUIRED', 'WRONG_PASSWORD']) assert.ok(isPasswordChallenge({ code }));
  for (const code of ['ROOM_GONE', 'RESUME_EXPIRED', undefined]) assert.ok(!isPasswordChallenge({ code }));
  for (const map of [arena, standard]) {
    items.set('cs.room.password.v1', JSON.stringify({ mapId: map.id, mode: 'join', room: 'FIRST', password: 'example' }));
    assert.equal(consumeStagedRoomPassword(map.id, 'FIRST', true), 'example');
    assert.equal(consumeStagedRoomPassword(map.id, 'OTHER', true), '');
    assert.equal(consumeStagedRoomPassword(map.id, '', false), '');
    assert.equal(consumeStagedRoomPassword('other', 'FIRST', true), '');
    clearStagedRoomPassword();
    assert.equal(consumeStagedRoomPassword(map.id, 'FIRST', true), '');
  }
  assert.equal(await promptRoomPassword({ signal: AbortSignal.abort() }), null);
});

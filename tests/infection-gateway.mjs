import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { protocol } from '../shared/infection.js';
import { rankQuickJoinCandidates } from '../shared/quick-join-rank.js';
import { directoryJoinPath, consumeDirectoryJoin } from '../scripts/maps/mode-ui/room-directory.js';

test('mode selection preserves tactical fallback and isolates infection', () => {
  const rooms = ['infection', 'deathmatch', 'defuse'].map((mode) => ({
    mode,
    capacity: 16,
    humans: 1,
    joinable: true,
  }));
  const modes = (mode) => rankQuickJoinCandidates(rooms, { mode }).map((r) => r.mode);
  assert.deepEqual(modes('defuse'), ['defuse', 'deathmatch']);
  assert.deepEqual(modes('deathmatch'), ['deathmatch', 'defuse']);
  assert.deepEqual(modes('infection'), ['infection']);
  assert.equal(modes('any').length, 3);
  const path = directoryJoinPath({ code: 'AA9876', mapId: 'de_pyramid', mode: 'infection' });
  assert.deepEqual(
    consumeDirectoryJoin(new URL(path, 'http://localhost'), () => {}),
    { code: 'AA9876', mode: 'infection' }
  );
});

const installed =
  existsSync('../地图评估/LostCities/Pyramid2/preview/Pyramid.glb') &&
  existsSync('../地图评估/LostCities/Pyramid2/preview/points.json') &&
  existsSync('artifacts/performance-maps/maps-v1/catalog.json');
test(
  'lobby starts a lazy map worker, creates, finds, locks and quick joins real infection rooms',
  { skip: !installed, timeout: 60000 },
  async (t) => {
    const gateway = spawn(process.execPath, ['server/performance-maps.js'], {
      env: {
        ...process.env,
        PORT: '0',
        PERF_INFECTION: '1',
        PERF_HOST: '127.0.0.1',
        PERF_ROOMS_CACHE_MS: '0',
        PERF_CONTROL_PLANE_URL: '',
      },
      stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    });
    const exited = once(gateway, 'exit'),
      sockets = [];
    t.after(async () => {
      for (const ws of sockets) ws.terminate();
      gateway.kill();
      await exited;
    });
    let base;
    while (!base)
      base = String((await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10000) }))[0]).match(
        /http:\/\/127\.0\.0\.1:\d+/
      )?.[0];
    const json = async (path) => (await fetch(base + '/perf/' + path)).json();
    const quick = (mode) => json('quick-join.json?mode=' + mode);
    const lobby = await (await fetch(base + '/perf/')).text();
    assert.match(lobby,/id="customModeChoices"/);
    assert.match(lobby,/data-quick-mode="any"/);
    const definitions=await fetch(base+'/shared/match-modes.js');
    assert.ok(definitions.ok);
    assert.match(definitions.headers.get('content-type'),/javascript/);
    const catalog=await json('catalog.json');
    assert.deepEqual(catalog.maps.find(m=>m.id==='de_pyramid').modes,['infection']);
    assert.doesNotMatch(lobby, /infection-entry/);
    const sameMap = (mode, map) => quick(mode + '&sameMap=1&preferredMap=' + map);
    const preferred = await sameMap('any','de_pyramid');
    assert.equal(preferred.mode,'infection');
    assert.equal(preferred.mapId,'de_pyramid');
    assert.match(preferred.joinUrl,/winTarget=9/);
    for (const [mode, map] of [['defuse','de_pyramid'],['infection','de_dust2'],['any','de_unknown']]) {
      const rejected = await sameMap(mode,map);
      assert.equal(rejected.unavailable,true);
      assert.equal(rejected.joinUrl,undefined);
    }
    const create = await quick('infection');
    assert.equal(create.action, 'create');
    assert.equal(create.mapId, 'de_pyramid');
    assert.match(create.joinUrl, /winTarget=9/);
    const routing = await json('play/de_pyramid/private-map.json?node=local&room=AB1234');
    assert.equal(routing.mapId, 'de_pyramid');
    assert.ok(Array.isArray(routing.wsOrigins));
    assert.equal((await json('health')).workers.length, 0);
    const shell = await (await fetch(base + create.joinUrl)).text();
    for (const id of [
      'loading-screen',
      'hud',
      'score-ct',
      'score-t',
      'hitmarker',
      'health',
      'ammo',
      'pause-menu',
      'scoreboard',
      'crosshair',
    ])
      assert.equal(shell.split('id="' + id + '"').length, 2, id);
    const standard = await (await fetch(base + '/perf/play/de_dust2/?matchMode=deathmatch&autostart=1')).text();
    assert.equal(shell, standard, 'all modes must serve the very same game document');
    assert.equal((await fetch(base + '/perf/play/de_pyramid/play.js')).status, 404);
    assert.equal((await fetch(base + '/perf/play/de_pyramid/play.css')).status, 404);
    const path = '/perf/play/de_pyramid/';
    assert.equal((await fetch(base + path + 'room-directory.json')).status, 404);
    const join = async (opts = {}) => {
      const ws = new WebSocket(base.replace('http:', 'ws:') + path + 'ws', { origin: base });
      sockets.push(ws);
      await once(ws, 'open');
      const first = once(ws, 'message', { signal: AbortSignal.timeout(5000) });
      ws.send(JSON.stringify({ type: 'join', mode: 'infection', version: protocol, ...opts }));
      return JSON.parse((await first)[0]);
    };
    const gone = await join({ room: 'GONE99', existing: true });
    assert.equal(gone.code, 'ROOM_GONE');
    assert.equal((await json('rooms.json')).totalRooms, 0);
    const password = 'local-test-239';
    const owner = await join({ password, winTarget: 5, playerUid: 'toy.gateway.test' });
    assert.equal(owner.type, 'welcome');
    assert.match(owner.room, /^[A-F0-9]{6}$/);
    const client = sockets.at(-1);
    client.send(JSON.stringify({ type: 'ping', time: 1000, rtt: 57 }));
    let network;
    for (let i = 0; i < 30; i++) {
      const status = await json('internal/telemetry.json');
      network = status.network;
      if (network?.rttWs?.p50 === 57) break;
      await pause(100);
    }
    assert.equal(network.rttWs.p50, 57);
    assert.equal(network.rttWs.p95, 57);
    assert.equal(network.byMap.de_pyramid.p50, 57);
    assert.ok(!JSON.stringify(network).includes('toy.gateway.test'));
    const locked = { room: owner.room, existing: true };
    assert.equal((await join(locked)).code, 'PASSWORD_REQUIRED');
    assert.equal((await join({ ...locked, password: 'bad' })).code, 'WRONG_PASSWORD');
    assert.equal((await join({ ...locked, password })).room, owner.room);
    await pause(350);
    const result = await json('find-room.json?code=' + owner.room);
    assert.equal(result.room.locked, true);
    assert.equal(result.room.humans, 2);
    assert.equal(result.room.capacity, 16);
    assert.equal(result.room.winTarget, 5);
    assert.ok(!JSON.stringify(result).includes(password));
    assert.ok(!JSON.stringify(result).includes(owner.resumeToken));
    assert.equal((await quick('infection')).action, 'create');
    const open = await join();
    await pause(350);
    const rec = await quick('infection');
    assert.equal(rec.action, 'join');
    assert.equal(rec.room.code, open.room);
    assert.equal((await quick('deathmatch')).mode, 'deathmatch');
    assert.equal((await quick('defuse')).mode, 'defuse');
    assert.equal((await join({ existing: true, room: rec.room.code })).room, open.room);
    assert.equal((await json('rooms.json')).totalRooms, 2);
  }
);

import { matchModes } from '../shared/match-modes.js';
test('lobby keeps bundled maps ahead of downloads and features Pyramid third', () => {
  const maps = ['dust2','mirage','inferno','nuke','train','pyramid'].map(name => ({ id:'de_'+name }));
  const order = (items,local) => matchModes.lobbyOrder(items,local).map(m => m.id.slice(3));
  assert.deepEqual(order(maps,['de_dust2','de_mirage','de_nuke']),['dust2','mirage','pyramid','nuke','inferno','train']);
  assert.deepEqual(order(maps.slice(0,-1),['de_nuke']),['nuke','dust2','mirage','inferno','train']);
  assert.deepEqual(order(maps),['dust2','mirage','pyramid','inferno','nuke','train']);
});

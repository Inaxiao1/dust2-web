import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket} from 'ws';
import {
  rankQuickJoinCandidates,
  parseExcludeRooms,
  isAutoSwitchableJoinError,
  wsUrlForOrigin,
} from '../shared/quick-join-rank.js';
import {consumeDirectoryJoin} from '../scripts/maps/mode-ui/room-directory.js';

const repo = fileURLToPath(new URL('../', import.meta.url));
const packs = process.env.PERF_MAP_ROOT || path.join(repo, 'artifacts/performance-maps/maps-v1');
const hasDust2Pack = existsSync(path.join(packs, 'de_dust2', 'compiled/map.json'));

test('rankQuickJoinCandidates prioritizes fewest-humans active rooms, avoids 9/10 last-slot rooms, and supports exclude/sameMap', () => {
  const rooms = [
    { id: 'de_dust2:FULL9', code: 'FULL9', mapId: 'de_dust2', mode: 'defuse', humans: 9, capacity: 10, joinable: true },
    { id: 'de_dust2:MID4', code: 'MID4', mapId: 'de_dust2', mode: 'defuse', humans: 4, capacity: 10, joinable: true },
    { id: 'de_mirage:LOW1', code: 'LOW1', mapId: 'de_mirage', mode: 'defuse', humans: 1, capacity: 10, joinable: true },
    { id: 'de_dust2:LOW2', code: 'LOW2', mapId: 'de_dust2', mode: 'defuse', humans: 2, capacity: 10, joinable: true },
    { id: 'de_mirage:LOW2', code: 'MLOW2', mapId: 'de_mirage', mode: 'defuse', humans: 2, capacity: 10, joinable: true },
    { id: 'de_dust2:LOCK1', code: 'LOCK1', mapId: 'de_dust2', mode: 'defuse', humans: 1, capacity: 10, joinable: true, locked: true },
    { id: 'de_dust2:EMPTY0', code: 'EMPTY0', mapId: 'de_dust2', mode: 'defuse', humans: 0, capacity: 10, joinable: true },
    { id: 'de_dust2:FULL10', code: 'FULL10', mapId: 'de_dust2', mode: 'defuse', humans: 10, capacity: 10, joinable: false },
  ];

  // Fewest humans first across all maps: 1 -> 2 (preferred map tiebreak) -> 2 -> 4 -> 9 (last slot) -> 0 (empty)
  const ranked = rankQuickJoinCandidates(rooms, { mode: 'defuse', preferredMap: 'de_dust2' });
  assert.deepEqual(ranked.map(r => r.code), ['LOW1', 'LOW2', 'MLOW2', 'MID4', 'FULL9', 'EMPTY0']);

  // Small capacity room with 1 seat left (4/5) ranks AFTER room with comfortable headroom (5/10).
  const headroom = rankQuickJoinCandidates([
    { id: 'de_dust2:S45', code: 'S45', mapId: 'de_dust2', mode: 'defuse', humans: 4, capacity: 5, joinable: true },
    { id: 'de_dust2:S510', code: 'S510', mapId: 'de_dust2', mode: 'defuse', humans: 5, capacity: 10, joinable: true },
  ], { mode: 'defuse' });
  assert.deepEqual(headroom.map(r => r.code), ['S510', 'S45']);

  // sameMap=true + exclude skips already-tried rooms while keeping the player on their loaded map.
  const sameMapRanked = rankQuickJoinCandidates(rooms, {
    mode: 'defuse',
    preferredMap: 'de_dust2',
    sameMap: true,
    exclude: parseExcludeRooms('low2,de_dust2:mid4'),
  });
  assert.deepEqual(sameMapRanked.map(r => r.code), ['FULL9', 'EMPTY0']);

  // Auto-switch error detection & WS origin rewriting.
  assert.equal(isAutoSwitchableJoinError('ROOM_UNAVAILABLE'), true);
  assert.equal(isAutoSwitchableJoinError('ROOM_GONE'), true);
  assert.equal(isAutoSwitchableJoinError('SERVER_FULL'), true);
  assert.equal(isAutoSwitchableJoinError('JOIN_FAILED', '房间已满，最多 10 名玩家。'), true);
  assert.equal(isAutoSwitchableJoinError('PASSWORD_REQUIRED', '请输入密码'), false);
  assert.equal(isAutoSwitchableJoinError('WRONG_PASSWORD', '密码错误'), false);
  assert.equal(
    wsUrlForOrigin('https://160.30.230.81:3246', 'wss://111.170.156.109:3245/perf/play/de_dust2/ws'),
    'wss://160.30.230.81:3246/perf/play/de_dust2/ws',
  );

  // consumeDirectoryJoin preserves quickJoin=1 flag cleanly.
  const qjUrl = new URL('/perf/play/de_dust2/?room=LOW1&join=1&matchMode=defuse&quickJoin=1', 'https://game.test');
  assert.deepEqual(consumeDirectoryJoin(qjUrl, () => {}), { code: 'LOW1', mode: 'defuse', quickJoin: true });
  assert.equal(qjUrl.search, '?room=LOW1');
});

test('gateway exposes quick-join, cross-map room lookup, summary counts and raised default maxWorkers', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'cs-quick-join-'));
  await writeFile(path.join(root, 'catalog.json'), JSON.stringify({
    maps: [
      { id: 'de_dust2', name: 'Dust II', nameZh: '炙热沙城 II' },
      { id: 'de_mirage', name: 'Mirage', nameZh: '荒漠迷城' },
    ],
  }));
  const child = spawn(process.execPath, ['server/performance-maps.js'], {
    env: { ...process.env, PORT: '0', PERF_MAP_ROOT: root, PERF_GAME_DIST: root },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  const closed = once(child, 'exit');
  t.after(async () => {
    if (child.connected) child.disconnect();
    else child.kill();
    await closed;
    await rm(root, { recursive: true, force: true });
  });
  const [output] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) });
  const base = output.toString().match(/http:\/\/127\.0\.0\.1:\d+\/perf\//)[0];

  const health = await fetch(base + 'health').then(r => r.json());
  assert.equal(health.ok, true);
  assert.equal(health.maxWorkers, 4);

  const rooms = await fetch(base + 'rooms.json').then(r => r.json());
  assert.deepEqual(rooms, { rooms: [], totalRooms: 0, totalHumans: 0, joinableRooms: 0 });

  const quick = await fetch(base + 'quick-join.json?mode=deathmatch&preferredMap=de_mirage').then(r => r.json());
  assert.equal(quick.action, 'create');
  assert.equal(quick.mapId, 'de_mirage');
  assert.equal(quick.mode, 'deathmatch');
  assert.equal(quick.winTarget, 40);
  assert.equal(quick.timeLimitSeconds, 600);
  assert.equal(quick.joinUrl, '/perf/play/de_mirage/?autostart=1&matchMode=deathmatch&winTarget=40');

  const quickDefault = await fetch(base + 'quick-join.json?mode=any&preferredMap=invalid_map').then(r => r.json());
  assert.equal(quickDefault.action, 'create');
  assert.equal(quickDefault.mapId, 'de_dust2');
  assert.equal(quickDefault.mode, 'defuse');
  assert.equal(quickDefault.winTarget, 5);
  assert.equal(quickDefault.timeLimitSeconds, 900);
  assert.equal(quickDefault.joinUrl, '/perf/play/de_dust2/?autostart=1&matchMode=defuse&winTarget=5');

  const badCode = await fetch(base + 'find-room.json?code=!!').then(r => r.json());
  assert.equal(badCode.found, false);
  assert.match(badCode.error, /房间码/);

  const missingCode = await fetch(base + 'find-room.json?code=ABCD12').then(r => r.json());
  assert.equal(missingCode.found, false);
  assert.match(missingCode.error, /未找到/);
});

test('live gateway quick-join picks fewest-humans room first and supports sameMap exclude failover to next room or create', { skip: !hasDust2Pack, timeout: 90000 }, async t => {
  const gateway = spawn(process.execPath, ['server/performance-maps.js'], {
    cwd: repo,
    env: { ...process.env, PORT: '0', PERF_MAP_ROOT: packs },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    windowsHide: true,
  });
  const exited = once(gateway, 'exit');
  const sockets = new Set();
  t.after(async () => {
    for (const s of sockets) s.terminate();
    if (gateway.connected) gateway.disconnect();
    await exited;
  });

  let log = '', origin;
  while (!origin) {
    const [chunk] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(20000) });
    log += chunk;
    origin = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  }

  const config = await fetch(origin + '/perf/play/de_dust2/private-map.json', { signal: AbortSignal.timeout(60000) }).then(r => r.json());
  async function joinRoom(code, name, existing = false) {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/perf/play/de_dust2/ws');
    sockets.add(ws);
    await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
    const next = once(ws, 'message', { signal: AbortSignal.timeout(5000) });
    ws.send(JSON.stringify({
      type: 'join',
      mapId: config.id,
      mapSignature: config.mapSignature,
      mode: 'deathmatch',
      bots: 0,
      room: code,
      name,
      existing,
    }));
    const [raw] = await next;
    const reply = JSON.parse(raw);
    assert.equal(reply.type, 'welcome', JSON.stringify(reply));
    return ws;
  }

  // Create ROOMHI (3 humans) and ROOMLO (1 human) on de_dust2.
  await joinRoom('ROOMHI', 'Hi1', false);
  await joinRoom('ROOMHI', 'Hi2', true);
  await joinRoom('ROOMHI', 'Hi3', true);
  await joinRoom('ROOMLO', 'Lo1', false);

  // Wait until room directory reflects both rooms.
  const deadline = Date.now() + 5000;
  let dir = null;
  while (Date.now() < deadline) {
    dir = await fetch(origin + '/perf/rooms.json').then(r => r.json());
    if (dir.rooms.length >= 2 && dir.rooms.some(r => r.code === 'ROOMHI' && r.humans === 3)) break;
    await delay(80);
  }
  assert.equal(dir.rooms.length, 2);

  // 1. Default quick-join MUST choose ROOMLO (1 human) instead of ROOMHI (3 humans)!
  const rec1 = await fetch(origin + '/perf/quick-join.json?mode=deathmatch&preferredMap=de_dust2').then(r => r.json());
  assert.equal(rec1.action, 'join');
  assert.equal(rec1.room.code, 'ROOMLO');
  assert.equal(rec1.room.humans, 1);
  assert.match(rec1.joinUrl, /quickJoin=1/);
  assert.deepEqual(rec1.candidates.map(c => c.code), ['ROOMLO', 'ROOMHI']);

  // 2. If ROOMLO is excluded (e.g. just filled up), sameMap=1 failover selects ROOMHI without changing map!
  const rec2 = await fetch(origin + '/perf/quick-join.json?mode=deathmatch&preferredMap=de_dust2&sameMap=1&exclude=ROOMLO').then(r => r.json());
  assert.equal(rec2.action, 'join');
  assert.equal(rec2.room.code, 'ROOMHI');
  assert.equal(rec2.room.mapId, 'de_dust2');

  // 3. If both rooms are excluded/full, sameMap=1 returns action='create' on de_dust2 (zero-reload in-place create).
  const rec3 = await fetch(origin + '/perf/quick-join.json?mode=deathmatch&preferredMap=de_dust2&sameMap=1&exclude=ROOMLO,ROOMHI').then(r => r.json());
  assert.equal(rec3.action, 'create');
  assert.equal(rec3.mapId, 'de_dust2');
  assert.equal(rec3.mode, 'deathmatch');
  assert.equal(rec3.winTarget, 40);
});


test('gateway validates external recommendations and obeys same-map, exclusion and capacity', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'cs-quick-preview-'));
  const maps = [{id:'de_dust2'}, {id:'de_mirage'}];
  await writeFile(path.join(root, 'catalog.json'), JSON.stringify({maps}));
  let response;
  const provider = createServer((_req, res) => {
    res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(response));
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  const child = spawn(process.execPath, ['server/performance-maps.js'], {
    env: {
      ...process.env, PORT:'0', PERF_HOST:'127.0.0.1', PERF_MAP_ROOT:root, PERF_GAME_DIST:root,
      PERF_CONTROL_PLANE_URL:'http://127.0.0.1:' + provider.address().port,
      PERF_CLUSTER_CONFIG:'', PERF_CLUSTER_PEERS:'', PERF_INFECTION:'1',
    },
    stdio:['ignore','pipe','inherit','ipc'],
  });
  const closed = once(child,'exit');
  t.after(async()=>{
    if (child.connected) child.disconnect();
    else child.kill();
    await closed;
    provider.close();
    await rm(root,{recursive:true,force:true});
  });
  const [output] = await once(child.stdout,'data',{signal:AbortSignal.timeout(15000)});
  const start = output.toString().indexOf('http://127.0.0.1:');
  assert.ok(start>=0);
  const base = new URL(output.toString().slice(start).trim()).origin + '/perf/';
  const quick = async (data, mode='defuse') => {
    response = data;
    const url = base + 'quick-join.json?preferredMap=de_dust2&sameMap=1&exclude=OLD123&mode=' + mode;
    return (await fetch(url)).json();
  };
  const room = {code:'OK1234',mapId:'de_dust2',mode:'deathmatch',joinable:true,humans:3,capacity:10};
  const good = await quick({action:'join',room});
  assert.equal(good.action,'join');
  assert.equal(good.room.mode,'deathmatch');
  for (const fields of [
    {code:'OLD123'}, {code:''}, {mapId:'de_mirage'}, {mode:'infection'}, {locked:true}, {humans:10}, {joinable:false},
  ]) {
    const rec = await quick({action:'join',room:{...room,...fields}});
    assert.equal(rec.action,'create');
    assert.equal(rec.mapId,'de_dust2');
    assert.equal(rec.mode,'defuse');
    assert.equal(rec.winTarget,5);
    assert.equal(rec.timeLimitSeconds,900);
  }
  assert.equal((await quick({action:'full',message:'容量已满'})).action,'full');
  assert.equal((await quick({action:'create',mode:'defuse',mapId:'de_mirage'},'infection')).unavailable,true);
});

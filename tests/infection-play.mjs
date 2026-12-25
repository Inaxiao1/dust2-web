import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { WebSocket } from 'ws';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { createPlayerState, stepPlayer, raycastWorld } from '../shared/physics.js';
import { RemotePlayers } from '../client/remote-players.js';
import { protocol, roleCatalog, arsenals, tickRate, snapshotTicks } from '../shared/infection.js';
import { applyDeltaSnapshot } from '../shared/snapshot-delta.js';
import { loadMap, maps, clearLine } from '../server/infection/maps.js';
import { InfectionMatch } from '../server/infection/match.js';
import { Room } from '../server/infection/rooms.js';
import { roomAdmissionError } from '../server/room-access.js';
import { navigation } from '../server/infection/bots.js';
import { launch } from '../server/infection/host.js';
import { createAntiCheat } from '../server/anti-cheat.js';
import { createPlayerTelemetry } from '../server/player-telemetry.js';

const root = fileURLToPath(new URL('../../地图评估/', import.meta.url));
const step = (m, n) => {
  for (let i = 0; i < n; i++) m.step();
};
let seq = 0;
const press = (m, a, fields) => m.input(a.id, { round: m.round, life: a.state.life, seq: ++seq, ...fields });
const put = (a, x, z, yaw = 0) => {
  a.body = createPlayerState({ x, z, y: 0.02, yaw });
};
async function simulation(params = {}) {
  const map = await loadMap('depot', root);
  const m = new InfectionMatch({ map, ...params });
  for (const a of m.actors.values()) m.link(a.id, true);
  step(m, 450);
  const list = [...m.actors.values()];
  const scouts = list.filter((a) => a.kit);
  const alpha = list.find((a) => a.spec.base === 'alpha'),
    carrier = list.find((a) => a.spec.base === 'carrier');
  put(alpha, 10, -2, Math.PI);
  put(scouts[0], 10, 4);
  put(carrier, -10, 0);
  return { m, alpha, carrier, scouts };
}

test('input authority: one-tick taps, life and sequence, no client damage, ammo, reload, knockback', async () => {
  const {
    m,
    scouts: [s],
    alpha,
  } = await simulation();
  const shot = { fire: true, damage: 100000, target: alpha.id, seq: 500 };
  assert.equal(press(m, s, shot), true);
  assert.equal(press(m, s, shot), false);
  assert.equal(press(m, s, { seq: 501, life: 999 }), false);
  assert.equal(press(m, s, { seq: 501, round: 42 }), false);
  press(m, s, { seq: 502 });
  m.step();
  const event = m.events.find((e) => e.kind === 'shot' && e.id === s.id);
  assert.equal(event.shotId, 500);
  assert.equal(event.weapon, 'ak47');
  assert.ok(event.origin.z > event.end.z && Number.isFinite(event.end.y));
  assert.equal(m.personal(s.id).seq, 502);
  assert.equal(s.kit.slots[0].ammo, 29);
  assert.ok(alpha.state.hp < 7000 && alpha.state.hp >= 6910);
  const feedback = m.events.find((e) => e.kind === 'hit' && e.by === s.id);
  assert.equal(feedback.damage, 7000 - alpha.state.hp);
  assert.equal(typeof feedback.head, 'boolean');
  assert.ok(alpha.body.vz < 0);
  const hp = alpha.state.hp;
  step(m, 10);
  assert.equal(alpha.state.hp, hp);
  press(m, s, { seq: 503, reload: true });
  m.step();
  assert.ok(s.kit.reload);
  step(m, 76);
  assert.equal(s.kit.slots[0].ammo, 30);
  assert.equal(s.kit.slots[0].reserve, 179);
  step(m, 135);
  assert.equal(alpha.state.hp, 7000);
});

test('melee resolves after windup with line of sight and lifecycle checks', async () => {
  const {
    m,
    scouts: [s],
    alpha,
  } = await simulation();
  press(m, alpha, { fire: true, yaw: Math.PI });
  step(m, 7);
  assert.ok(s.kit, 'out of reach');
  put(alpha, 10, 2.8, Math.PI);
  step(m, 13);
  press(m, alpha, { fire: true, yaw: Math.PI });
  m.step();
  assert.ok(s.kit);
  step(m, 5);
  assert.equal(s.state.role, 'carrier');
  assert.equal(s.kit, null);
  assert.equal(m.state.morale, 1);
  assert.equal(press(m, s, { life: 1, fire: true }), false);
});

test('line of sight blocks shots and pickups through geometry; shotgun impulse capped', async () => {
  const {
    m,
    scouts: [s],
    alpha,
  } = await simulation({ weapon: 'nova' });
  put(s, 5, 6);
  put(alpha, 5, -6);
  press(m, s, { fire: true });
  m.step();
  assert.equal(alpha.state.hp, 7000);
  const { pellets } = m.events.find((e) => e.kind === 'shot' && e.id === s.id);
  assert.equal(pellets.length, 9);
  assert.ok(pellets.every((p) => p.hitWorld && Object.values(p.end).every(Number.isFinite)));
  assert.ok(new Set(pellets.map((p) => p.end.x)).size > 1);
  put(s, 3, 0);
  m.drops.boxes = [{ id: 23, x: 4, y: 0, z: 0, type: 'grenade', expires: 60 }];
  for (let i = 0; i < 20; i++) {
    press(m, s, { use: true });
    m.step();
  }
  assert.equal(s.kit.grenades, 1);
  assert.equal(m.drops.boxes.length, 1);
  put(s, 10, 3);
  put(alpha, 10, 1);
  step(m, 40);
  press(m, s, { fire: true });
  m.step();
  assert.ok(alpha.state.hp < 7000);
  assert.ok(Math.abs(alpha.body.vz) <= 9);
});

test('shield precedes same-frame shot and survives disconnect without resetting cooldown', async () => {
  const {
    m,
    scouts: [s],
    alpha,
  } = await simulation();
  press(m, s, { fire: true });
  press(m, alpha, { skill: true });
  m.step();
  assert.ok(alpha.state.hp >= 6973 && alpha.state.hp < 7000);
  const cooldown = alpha.state.readyAt;
  m.link(alpha.id, false);
  step(m, 12);
  m.link(alpha.id, true);
  m.step();
  assert.equal(alpha.state.readyAt, cooldown);
});

test('one supply, two contenders, no duplicate pickup or reconnect grant', async () => {
  const {
    m,
    scouts: [a, b],
  } = await simulation();
  put(a, 11, 2);
  put(b, 12, 2);
  m.drops.boxes = [{ id: 98, x: 11.5, y: 0, z: 2, type: 'grenade', expires: 80 }];
  for (let i = 0; i < 24; i++) {
    for (const p of [a, b]) press(m, p, { use: true });
    m.step();
  }
  assert.equal(a.kit.grenades + b.kit.grenades, 3);
  assert.equal(m.events.filter((e) => e.kind === 'pickup').length, 1);
  m.link(a.id, false);
  m.step();
  m.link(a.id, true);
  step(m, 3);
  assert.equal(a.kit.grenades + b.kit.grenades, 3);
  press(m, b, { throw: true });
  m.step();
  assert.equal(m.grenades.length, 1);
  step(m, 45);
  assert.equal(m.grenades.length, 0);
  assert.equal(m.events.filter((e) => e.kind === 'blast').length, 1);
});

test('a role variant is supplied without editing round logic; invalid configs rejected', async () => {
  const catalog = roleCatalog({ runner: { name: '追击者', base: 'carrier', speed: 1.3, hp: 1900 } });
  const { carrier, m, scouts } = await simulation({ catalog, roster: { carrier: 'runner' } });
  assert.equal(carrier.state.hp, 1900);
  for (let i = 0; i < 4; i++) {
    const target = scouts[i];
    m.resolve(m.state.time, [
      {
        type: 'claw',
        id: carrier.id,
        life: carrier.state.life,
        target: target.id,
        targetLife: target.state.life,
        round: 1,
      },
    ]);
    assert.equal(target.state.role, 'runner');
  }
  assert.equal(carrier.state.level, 3);
  assert.equal(carrier.state.maxHp, 4500);
  assert.throws(() => roleCatalog({ runner: { base: 'carrier', speed: Infinity } }));
  assert.throws(() => roleCatalog({ runner: { base: 'carrier', evolution: [[1, 2000]] } }));
  assert.throws(() => roleCatalog({ runner: { base: 'carrier', claw: [] } }));
  assert.ok(Object.isFrozen(catalog.runner.claw));
  assert.throws(() => new InfectionMatch({ map: m.map, roster: { alpha: 'guardian' } }));
});

test(
  'map adapter validates GLB triangles, excludes roof and reaches both landings',
  { skip: !existsSync(root + 'LostCities/Pyramid2/preview/Pyramid.glb') },
  async () => {
    const map = await loadMap('pyramid', root);
    assert.equal(map.triangles, 22461 + map.walls.length * 2);
    assert.equal(map.spawns.length, 20);
    for (const rail of map.ladders) {
      const b = createPlayerState({ x: rail.bottom[0], z: 10.95 });
      for (let i = 0; i < 55; i++) stepPlayer(b, { forward: 1, yaw: Math.PI }, 1 / 30);
      assert.equal(b.ladderId, 0);
      assert.ok(b.y > 3.6 && b.z > 12);
    }
  }
);

test(
  'pyramid gallery walls stop jumping players and shots while leaving the route around the platform open',
  { skip: !existsSync(root + 'LostCities/Pyramid2/preview/Pyramid.glb') },
  async () => {
    await loadMap('pyramid', root);
    const walk = (x, z, yaw, frames = 65) => {
      const b = createPlayerState({ x, z, y: 0.03 });
      for (let i = 0; i < frames; i++) {
        stepPlayer(b, { forward: 1, yaw, jump: i === 20 }, 1 / 30);
        assert.ok(!b.outOfWorld && b.y > -0.1, 'walked off the floor');
      }
      return b;
    };
    const close = (actual, target) => assert.ok(Math.abs(actual - target) < 0.05, actual + ' vs ' + target);
    close(walk(22.3, 14.1, -Math.PI / 2).x, 26.375);
    close(walk(24, 45, Math.PI).z, 50.075);
    close(walk(24, 32, Math.PI / 2).x, 21.775);
    close(walk(-20, -39, 0).z, -46.825);
    assert.ok(walk(24, 16, Math.PI, 140).z > 43);
    assert.ok(walk(24, 48, Math.PI / 2, 85).x < 8);
    for (const y of [0.3, 1.63, 3.7, 4.5, 7]) {
      for (const z of [14.1, 25.8, 32, 45.5, 50]) {
        const origin = { x: 24, y, z };
        close(raycastWorld(origin, { x: 1, y: 0, z: 0 }, 10), 2.675);
        assert.equal(clearLine(origin, { ...origin, x: 28 }), false);
      }
    }
    const along = { x: 24, y: 1.63, z: 32 };
    assert.equal(clearLine(along, { ...along, x: 20 }), false);
    assert.equal(clearLine(along, { ...along, z: 49 }), true);
    // A defender on top of the platform can still shoot over its edge.
    assert.equal(clearLine({ ...along, y: 4.4 }, { x: 20, y: 4.4, z: 32 }), true);
  }
);

test('round rotation: participants and queued arrivals, baseline reset, reconnect and backpressure', async () => {
  const map = await loadMap('depot', root);
  const room = new Room('1', { map, nav: navigation(map) });
  const socket = () => ({
    readyState: 1,
    bufferedAmount: 0,
    send(packet) {
      this.last = JSON.parse(packet);
    },
  });
  const a = socket(),
    join = { version: protocol, weapon: 'bizon' };
  const p = room.connect(a, join);
  room.tick();
  room.tick();
  assert.equal(a.last.me.kit.slots[0].id, 'bizon');
  assert.throws(() => room.connect(socket(), { ...join, resumeToken: p.secret }));
  a.bufferedAmount = 200000;
  room.tick();
  room.tick();
  a.bufferedAmount = 0;
  room.tick();
  room.tick();
  assert.equal(a.last.state.type, 'snapshot');
  room.disconnect(p, a);
  const b = socket();
  assert.equal(room.connect(b, { ...join, resumeToken: p.secret }).id, p.id);
  while (room.match.state.phase === 'warmup') room.tick();
  const late = room.connect(socket(), join);
  assert.ok(late.waiting);
  while (room.round === 1 && room.frame < 6200) room.tick();
  assert.equal(room.round, 2);
  assert.equal(late.waiting, false);
  assert.equal(
    Object.values(room.wins).reduce((a, b) => a + b),
    1
  );
});

test(
  '16 real WebSockets: delta, full capacity rejection, recovery and separate room',
  { timeout: 20000 },
  async (t) => {
    const h = await launch({ port: 0, key: 'depot', root: '/no-local-models' });
    await assert.rejects(launch({ port: 0, key: 'pyramid' }), /separate process/);
    const sockets = [];
    t.after(() => {
      for (const ws of sockets) ws.terminate();
      h.close();
    });
    async function join(room = '', resumeToken = null) {
      const ws = new WebSocket('ws://127.0.0.1:' + h.port + '/ws');
      sockets.push(ws);
      ws.on('message', (buf) => {
        const m = JSON.parse(buf);
        if (m.type === 'welcome') ws.joined = m;
        if (m.type === 'frame') {
          ws.delta ||= m.state.type === 'snapshotDelta';
          ws.frame = applyDeltaSnapshot(m.state, ws.frame);
        }
      });
      await once(ws, 'open');
      const ready = once(ws, 'message').then(() => true);
      const closed = once(ws, 'close').then(() => false);
      ws.send(JSON.stringify({ type: 'join', version: protocol, mode: 'infection', room, resumeToken }));
      return (await Promise.race([ready, closed])) && ws.joined ? ws : null;
    }
    const owner = await join();
    const code = owner.joined.room;
    const health = await fetch('http://127.0.0.1:' + h.port + '/health').then((response) => response.json());
    assert.equal(health.antiCheat.activeSessions, 1);
    const clients = [owner, ...(await Promise.all(Array.from({ length: 15 }, () => join(code))))];
    assert.equal(new Set(clients.map((s) => s.joined.id)).size, 16);
    assert.equal(await join(code), null);
    const other = await join();
    assert.notEqual(other.joined.room, code);
    assert.equal(other.joined.id, '1');
    for (let i = 0; i < 60 && !clients.every((s) => s.delta); i++) await pause(50);
    for (const ws of clients) {
      assert.ok(ws.delta);
      assert.equal(ws.frame.players.length, 16);
    }
    const first = clients[0];
    first.close();
    await once(first, 'close');
    const back = await join(code, first.joined.resumeToken);
    assert.equal(back.joined.id, first.joined.id);
  }
);

test('infection welcome uses the shared room contract and rejects incompatible assets', { timeout: 10000 }, async (t) => {
  const h = await launch({ port: 0, key: 'depot', root: '/no-local-models' });
  const sockets = [];
  t.after(() => {
    for (const ws of sockets) ws.terminate();
    h.close();
  });
  const open = async (fields, headers) => {
    const ws = new WebSocket('ws://127.0.0.1:' + h.port + '/ws', { headers });
    sockets.push(ws);
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'join', version: protocol, mode: 'infection', ...fields }));
    const [message] = await once(ws, 'message');
    return JSON.parse(message);
  };
  const welcome = await open({
    playerUid: 'toy.test-user',
    touchMode: 1,
    clientBuild: '1.4.0-perf.6.2',
    rulesVersion: 2,
    assetVersion: '5a82c6eead18b7e0',
  });
  assert.equal(welcome.type, 'welcome');
  assert.equal(welcome.mode, 'infection');
  assert.equal(welcome.clientBuild, '1.4.0-perf.6.2');
  assert.equal(welcome.rulesVersion, 2);
  assert.equal(welcome.assetVersion, '5a82c6eead18b7e0');
  assert.equal(welcome.tickRate > 0, true);
  assert.equal(welcome.snapshotRate > 0, true);
  assert.equal(welcome.movementProtocol, 1);
  assert.equal(welcome.shotProtocol, 1);
  assert.equal(h.rooms.get(welcome.room).peers.get(welcome.resumeToken).playerUid, 'toy.test-user');
  assert.equal(h.rooms.get(welcome.room).peers.get(welcome.resumeToken).touchMode, true);

  const gatewayWelcome = await open({}, { 'x-cs2-verified-uid': 'gateway-user' });
  assert.equal(h.rooms.get(gatewayWelcome.room).peers.get(gatewayWelcome.resumeToken).playerUid, null,
    'standalone connections cannot supply verified gateway identity');
  const missing = await open({ room: welcome.room, resumeToken: welcome.resumeToken, resumeOnly: true });
  assert.equal(missing.code, 'RESUME_IDENTITY_MISMATCH');

  const mismatch = await open({ room: welcome.room, resumeToken: welcome.resumeToken, existing: true, playerUid: 'another-user' });
  assert.equal(mismatch.type, 'error');
  assert.equal(mismatch.code, 'RESUME_IDENTITY_MISMATCH');

  const ws = sockets[0];
  const pong = new Promise((resolve) => ws.on('message', (bytes) => {
    if (JSON.parse(bytes).type === 'pong') resolve();
  }));
  ws.send(JSON.stringify({ type: 'ping', time: 123, rtt: 74 }));
  await pong;
  const stats = await fetch('http://127.0.0.1:' + h.port + '/internal-rooms.json').then((r) => r.json());
  assert.deepEqual(stats.net.rtts, [{ tr: 'ws', ms: 74 }]);
  assert.ok(!JSON.stringify(stats).includes('toy.test-user'));

  const incompatible = await open({ rulesVersion: 999 });
  assert.equal(incompatible.type, 'error');
  assert.equal(incompatible.code, 'INCOMPATIBLE_CLIENT');
});

test('infection accepts snapshot acknowledgements and reports unknown commands without closing', { timeout: 10000 }, async (t) => {
  const h = await launch({ port: 0, key: 'depot', root: '/no-local-models' });
  const ws = new WebSocket('ws://127.0.0.1:' + h.port + '/ws');
  t.after(() => {
    ws.terminate();
    h.close();
  });
  await once(ws, 'open');
  ws.send(JSON.stringify({ type: 'join', version: protocol, mode: 'infection', snapshotDelta: 1, ackDelta: 1 }));
  const [welcomeBytes] = await once(ws, 'message');
  const welcome = JSON.parse(welcomeBytes);
  assert.equal(welcome.type, 'welcome');
  ws.send(JSON.stringify({ type: 'snapAck', ackSid: 0 }));
  await pause(50);
  assert.equal(ws.readyState, WebSocket.OPEN);
  ws.send(JSON.stringify({ type: 'futureCommand' }));
  const [errorBytes] = await once(ws, 'message');
  const error = JSON.parse(errorBytes);
  assert.equal(error.code, 'UNKNOWN_MESSAGE');
  assert.equal(ws.readyState, WebSocket.OPEN);
});

test('infection rooms feed the shared anti-cheat and player telemetry sessions', async () => {
  const map = await loadMap('depot', root);
  const nav = navigation(map);
  const records = [];
  const telemetry = createPlayerTelemetry({ mapId: 'de_depot', emitEvent: (event) => records.push(event) });
  const antiCheat = createAntiCheat({ mapId: 'de_depot', persistBans: false, enforceMode: 'soft', emitEvent: (event) => records.push(event) });
  const room = new Room('SEC123', { map, nav, antiCheat, telemetry });
  const ws = { readyState: 1, bufferedAmount: 0, send() {} };
  const peer = room.connect(
    ws,
    { version: protocol, weapon: 'ak47', snapshotDelta: 1, ackDelta: 1, playerUid: 'toy.security', touchMode: 1 },
    { ipHash: 'aabbccddeeff', banIpHash: '00112233445566778899', transport: 'ws' }
  );
  assert.equal(antiCheat.summary().activeSessions, 1);
  const actor = room.match.actors.get(peer.id);
  assert.equal(
    room.input(peer, { round: room.round, life: actor.state.life, seq: 1, yaw: 0, pitch: 0, forward: 0, right: 0 }),
    true
  );
  room.tick();
  room.publish();
  assert.equal(records.some((event) => event.k === 'sess'), false);
  room.disconnect(peer, ws, true);
  assert.equal(antiCheat.summary().activeSessions, 0);
  assert.equal(records.some((event) => event.k === 'sess' && event.md === 'infection'), true);
});

test('infection neutralizes an anomalous fire edge before the match consumes ammo', async () => {
  const map = await loadMap('depot', root);
  const antiCheat = createAntiCheat({ mapId: 'de_depot', persistBans: false, enforceMode: 'soft' });
  const room = new Room('AC123', { map, nav: navigation(map), antiCheat });
  const socket = () => ({ readyState: 1, bufferedAmount: 0, send() {} });
  const peers = Array.from({ length: 4 }, () => room.connect(socket(), { version: protocol, weapon: 'ak47' }));
  while (room.match.state.phase === 'warmup') room.tick();
  const peer = peers.find((candidate) => room.match.actors.get(candidate.id)?.kit);
  assert.ok(peer, 'at least one connected human should retain a firearm after infection starts');
  const actor = room.match.actors.get(peer.id);
  const ammo = actor.kit.slots[actor.kit.slot].ammo;
  assert.equal(
    room.input(peer, {
      round: room.round,
      life: actor.state.life,
      seq: 1,
      yaw: 0,
      pitch: 0,
      forward: 0,
      right: 0,
      fire: true,
      moves: [{ yaw: 1, pitch: 0 }],
    }),
    true
  );
  room.tick();
  assert.equal(actor.kit.slots[actor.kit.slot].ammo, ammo);
  assert.equal(room.match.events.some((event) => event.kind === 'shot' && event.id === peer.id), false);
});

test('infection AFK warning releases a kicked seat back to a bot', async () => {
  const map = await loadMap('depot', root);
  const room = new Room('AFK123', { map, nav: navigation(map), afkKickMs: 100, afkWarnMs: 50 });
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    messages: [],
    send(packet) { this.messages.push(JSON.parse(packet)); },
    close(_code, _reason) { this.readyState = 3; },
  };
  const peer = room.connect(ws, { version: protocol, weapon: 'ak47' });
  while (room.match.state.phase === 'warmup') room.match.step();
  const actor = room.match.actors.get(peer.id);
  peer.afkTickAt = 1000;
  room.afkLastCheck = 0;
  room.checkAfk(1051);
  assert.equal(ws.messages.at(-1).code, 'AFK_WARNING');
  assert.equal(room.input(peer, { round: room.round, life: actor.state.life, seq: 1, forward: 1 }), true);
  assert.equal(peer.afkWarned, false);
  const resumed = peer.afkTickAt;
  room.checkAfk(resumed + 49);
  assert.equal(peer.socket, ws);
  room.checkAfk(resumed + 52);
  assert.equal(ws.messages.filter((m) => m.code === 'AFK_WARNING').length, 2);
  room.checkAfk(resumed + 101);
  assert.equal(ws.messages.at(-1).code, 'AFK_KICK');
  assert.equal(room.peers.has(peer.secret), false);
  assert.equal(actor.bot, true);
});

test('mixed role slots, independent map registration and spawn constraints', async () => {
  const catalog = roleCatalog({ runner: { base: 'carrier', speed: 1.3, hp: 1900 } });
  const { m, scouts, alpha } = await simulation({ catalog, roster: { carrier: ['carrier', 'runner'] } });
  m.resolve(
    m.state.time,
    scouts.slice(0, 4).map((t) => ({
      type: 'claw',
      id: alpha.id,
      life: alpha.state.life,
      target: t.id,
      targetLife: t.state.life,
      round: 1,
    }))
  );
  assert.deepEqual(new Set(scouts.slice(0, 4).map((a) => a.state.role)), new Set(['carrier', 'runner']));
  assert.throws(() => new InfectionMatch({ map: m.map, catalog, roster: { carrier: [] } }));
  const registry = { hall: { ...maps.depot, name: '训练大厅', points: maps.depot.points.slice(0, 16) } };
  const hall = await loadMap('hall', root, registry);
  assert.equal(hall.spawns.length, 16);
  await assert.rejects(loadMap('unknown', root, registry), /Unknown map/);
  await assert.rejects(
    loadMap('bad', root, { bad: { ...registry.hall, points: Array(16).fill([0, 0, 0]) } }),
    /safe spawns/
  );
});

test('a held grenade button consumes one charge, every starting firearm resolves on the server', async () => {
  const {
    m,
    scouts: [s],
    alpha,
  } = await simulation();
  s.kit.grenades = 3;
  for (let n = 0; n < 38; n++) {
    press(m, s, { throw: true });
    m.step();
  }
  assert.equal(s.kit.grenades, 2);
  assert.equal(m.grenades.length, 1);
  for (const weapon of Object.keys(arsenals)) {
    if (weapon === 'deagle') continue;
    s.weapon = weapon;
    m.reset(s);
    put(s, 10, 4);
    put(alpha, 10, -2);
    const slot = s.kit.slots[0],
      original = slot.ammo,
      hp = alpha.state.hp;
    press(m, s, { fire: true });
    m.step();
    assert.equal(slot.ammo, original - 1, weapon);
    assert.ok(alpha.state.hp < hp, weapon);
  }
});

test('revival grace stops incoming hits and ends on attack, never restores a prior life', async () => {
  const {
    m,
    scouts: [s],
    alpha,
  } = await simulation();
  const shot = () => ({
    round: 1,
    type: 'shot',
    id: s.id,
    life: s.state.life,
    target: alpha.id,
    targetLife: alpha.state.life,
    damage: 1000,
  });
  m.resolve(m.state.time, Array.from({ length: 7 }, shot));
  assert.equal(alpha.state.status, 'down');
  const stale = shot();
  step(m, 150);
  assert.equal(alpha.state.status, 'alive');
  m.resolve(m.state.time, [shot()]);
  assert.equal(alpha.state.hp, 7000);
  press(m, alpha, { alt: true });
  m.step();
  assert.equal(alpha.state.immuneUntil, 0);
  m.resolve(m.state.time, [shot(), stale]);
  assert.equal(alpha.state.hp, 6000);
});

test('an abandoned slot is released for next round without allowing a mid-round respawn', async () => {
  const room = new Room('1', { map: await loadMap('depot', root) });
  const socket = () => ({ readyState: 1, bufferedAmount: 0, send() {} });
  const old = socket(),
    join = { version: protocol };
  const peer = room.connect(old, join);
  for (const a of room.match.actors.values()) a.bot = false;
  while (room.match.state.phase === 'warmup') room.tick();
  room.disconnect(peer, old);
  for (let i = 0; i < 370; i++) room.tick();
  assert.ok(!room.peers.has(peer.secret));
  const other = room.connect(socket(), { ...join, resumeToken: peer.secret });
  assert.notEqual(peer.secret, other.secret);
  assert.ok(other.waiting);
  assert.equal(room.match.actors.get(other.id).state.status, 'out');
});

test('held automatic fire acknowledges the press once, switching and semi-auto require a fresh trigger', async () => {
  const {
    m,
    scouts: [s],
  } = await simulation();
  press(m, s, { seq: 1, fire: true });
  step(m, 8);
  const events = () => m.events.filter((e) => e.kind === 'shot' && e.id === s.id);
  assert.deepEqual(
    events().map((e) => e.shotId),
    [1, 0, 0]
  );
  press(m, s, { seq: 2, slot: 1 });
  step(m, 7);
  press(m, s, { seq: 3, fire: true });
  step(m, 13);
  assert.equal(s.kit.slots[1].ammo, 6);
  press(m, s, { seq: 4 });
  press(m, s, { seq: 5, fire: true });
  m.step();
  assert.equal(s.kit.slots[1].ammo, 5);
  assert.deepEqual(
    events()
      .slice(-2)
      .map((e) => e.shotId),
    [3, 5]
  );
});

test('30 Hz simulation preserves sub-tick fire intervals during a held Negev burst', async () => {
  const {
    m,
    scouts: [s],
  } = await simulation({ weapon: 'negev' });
  for (let i = 0; i < 30; i++) {
    press(m, s, { fire: true });
    m.step();
  }
  assert.equal(s.shots, 13);
  assert.equal(s.kit.slots[0].ammo, 137);
});

test('explicit leave returns a warmup bot and preserves a disconnected teammate reservation', async () => {
  const room = new Room('1', { map: await loadMap('depot', root) });
  const socket = () => ({ readyState: 1, bufferedAmount: 0, send() {} });
  const a = socket(), b = socket(), join = { version: protocol };
  const one = room.connect(a, join), two = room.connect(b, join);
  room.disconnect(two, b);
  room.disconnect(one, a, true);
  room.tick();
  assert.equal(room.match.actors.get(one.id).bot, true);
  assert.ok(!room.peers.has(one.secret));
  assert.equal(room.peers.size, 1);
  const back = room.connect(socket(), { ...join, resumeToken: two.secret });
  assert.equal(back.id, two.id);
  while (room.match.state.phase === 'warmup') room.tick();
  room.disconnect(back,back.socket,true);
  assert.equal(room.peers.size,0);
  assert.ok(room.connect(socket(),join).waiting);
});

test('infection shot uses the acknowledged pose even when trigger release arrives in the same step', async () => {
  for (const rewind of [true, false]) {
    const {
      m,
      scouts: [s],
      alpha,
    } = await simulation();
    const when = m.recordPoses();
    put(alpha, 11.5, -2, Math.PI);
    step(m, 2);
    const before = alpha.state.hp;
    const packet = { round: m.round, life: s.state.life, seq: 1, fire: true, viewTime: when };
    m.input(s.id, packet, rewind ? when : null);
    m.input(s.id, { ...packet, seq: 2, fire: false });
    m.step();
    const event = m.events.find((e) => e.kind === 'shot' && e.id === s.id);
    assert.equal(event.rewindMs ?? 0, rewind ? 100 : 0);
    assert.equal(alpha.state.hp < before, rewind);
    assert.ok(alpha.body.x > 11, 'Shot history must not move the actor');
  }
});

test('seat acknowledges only sent frames for this life, and reconnect clears the window', async () => {
  const room = new Room('1', { map: await loadMap('depot', root) });
  const socket = () => ({ readyState: 1, bufferedAmount: 0, send() {} });
  const client = socket();
  const peer = room.connect(client, { version: protocol });
  const actor = room.match.actors.get(peer.id);
  for (let i = 0; i < 24; i++) room.tick();
  assert.equal(peer.views.size, 8);
  const input = (viewTick, seq) =>
    room.input(peer, { round: 1, life: actor.state.life, seq, viewTick, viewTime: 0 });
  assert.ok(input(24, 1));
  assert.equal(actor.input.viewTime, 800);
  let sequence = 1;
  for (const tick of [2, 23, 26]) {
    assert.ok(input(tick, ++sequence));
    assert.equal(actor.input.viewTime, null);
  }
  peer.views.get(24).life--;
  assert.ok(input(24, ++sequence));
  assert.equal(actor.input.viewTime, null);
  room.disconnect(peer, client);
  room.connect(socket(), { version: protocol, resumeToken: peer.secret });
  assert.equal(peer.views.size, 0);
  assert.ok(input(22, 1));
  assert.equal(actor.input.viewTime, null);
});

test('warmup accepts short weapon selections without firing, throwing or consuming ammunition', async () => {
  const m = new InfectionMatch({ map: await loadMap('depot', root) });
  const a = m.actors.values().next().value;
  m.link(a.id, true);
  m.step();
  const rounds = a.kit.slots.map((slot) => slot.ammo);
  const grenades = a.kit.grenades;
  for (const [slot, weapon] of [
    [2, 'knife'],
    [1, 'deagle'],
    [0, 'ak47'],
  ]) {
    press(m, a, { slot, fire: true, throw: true, skill: true, alt: true });
    press(m, a, {});
    m.step();
    assert.equal(m.state.phase, 'warmup');
    assert.equal(m.personal(a.id).kit.slot, slot);
    assert.equal(m.snapshot().players.find((player) => player.id === a.id).weapon, weapon);
    step(m, 8);
  }
  assert.deepEqual(
    a.kit.slots.map((slot) => slot.ammo),
    rounds
  );
  assert.equal(a.kit.grenades, grenades);
  assert.equal(
    m.events.some((e) => ['shot', 'swing', 'heavy', 'blast', 'throw'].includes(e.kind)),
    false
  );
  assert.equal(m.grenades.length, 0);
});

test('infection shop replaces primary and pistol only during warmup, with no mid-round refund', async () => {
  const m = new InfectionMatch({ map: await loadMap('depot', root) });
  const a = [...m.actors.values()].find((actor) => actor.kit);
  m.link(a.id, true);
  assert.equal(m.personal(a.id).buyAllowed, true);
  assert.equal(m.personal(a.id).money, 8000);
  const primary = m.buy(a.id, 'awp');
  assert.equal(primary.ok, true);
  assert.equal(primary.slot, 1);
  assert.equal(a.kit.slots[0].id, 'awp');
  assert.equal(a.kit.slot, 0);
  assert.equal(a.money, 3250);
  const pistol = m.buy(a.id, 'usp');
  assert.equal(pistol.ok, true);
  assert.equal(pistol.slot, 2);
  assert.equal(a.kit.slots[1].id, 'usp');
  assert.equal(a.kit.slot, 1);
  assert.equal(a.money, 3050);
  m.reset(a);
  assert.equal(a.kit.slots[1].id, 'usp', 'a purchased pistol survives a life reset');
  assert.equal(m.buy(a.id, 'ak47').ok, false, 'CT cannot buy the T-only AK-47');
  step(m, 450);
  assert.equal(m.personal(a.id).buyAllowed, false);
  assert.match(m.personal(a.id).buyReason, /开战后/);
  assert.equal(m.buy(a.id, 'm4a4').ok, false);
  assert.equal(m.refund(a.id, 'awp').ok, false);
  assert.equal(a.kit.slots[0].id, 'awp');
});


test('shots can hit a target crossing the reticle between two sent poses, without moving it', async () => {
  for (const crouch of [false, true]) for (const blend of [false, true]) {
    const { m, scouts: [s], alpha } = await simulation();
    const room = new Room('CROSS', { map: m.map });
    room.match = m;
    room.round = m.round;
    const peer = room.connect({ readyState: 1, bufferedAmount: 0, send() {} }, { version: protocol });
    peer.id = s.id;
    peer.waiting = false;
    const remote = new RemotePlayers({ tickRate, snapshotTicks });
    const show = (x, at) => {
      put(alpha, x, -2, Math.PI);
      alpha.body.crouch = crouch;
      alpha.body.height = crouch ? 1.1 : 1.8;
      room.publish();
      remote.push({ tick: m.frames, players: m.snapshot().players }, at);
    };
    show(9, 0);
    step(m, snapshotTicks);
    show(11, 67);
    const visible = remote.sample(114).find(p => p.id === alpha.id);
    assert.ok(Math.abs(visible.x - 10) < .03);
    const before = alpha.state.hp;
    const reference = blend ? remote.reference : { viewTick: m.frames };
    assert.ok(room.input(peer, {
      ...reference, round: m.round, life: s.state.life, seq: 1, fire: true, pitch: crouch ? -.13 : 0,
    }));
    m.step();
    assert.equal(alpha.state.hp < before, blend);
    assert.ok(alpha.body.x > 10.98);
  }
});

test('infection replay windows do not multiply telemetry, reassign bot kills or flag current poses', async () => {
  const records = [];
  const emitEvent = (e) => records.push(e);
  const telemetry = createPlayerTelemetry({ emitEvent });
  const antiCheat = createAntiCheat({ persistBans: false, enforceMode: 'soft', emitEvent });
  const room = new Room('STATS', { map: await loadMap('depot', root), telemetry, antiCheat });
  const socket = () => ({ readyState: 1, bufferedAmount: 0, send() {} });
  const a = room.connect(socket(), { version: protocol, playerUid: 'toy.a' });
  const b = room.connect(socket(), { version: protocol });
  for (let seq = 1; seq <= 8; seq++) {
    room.tick();
    room.tick();
    const input = { round: 1, life: 1, seq, viewTick: room.match.frames, yaw: 0, pitch: 0 };
    assert.equal(room.input(a, input), true);
    assert.equal(room.input(a, input), false);
  }
  assert.equal(antiCheat.summary().counters.checks, 8);
  assert.equal(records.some((e) => e.rule === 'BACKTRACK_SPOOF'), false);
  const burst = () => {
    room.match.signal('shot', a.id, { weapon: 'ak47' });
    room.match.signal('hit', b.id, { by: a.id, damage: 20 });
    room.match.signal('down', b.id, { by: a.id });
    for (let i = 0; i < 5; i++) room.publish();
  };
  burst();
  assert.equal(antiCheat.getSession(a.securityId).kills, 1);
  room.start();
  burst();
  assert.equal(antiCheat.getSession(a.securityId).kills, 2);
  room.disconnect(a, a.socket);
  const { cmb, mov } = records.find((e) => e.k === 'sess');
  assert.deepEqual([cmb.sh, cmb.hit, cmb.k, cmb.dmg, mov.bad], [2, 2, 2, 40, 8]);
  assert.throws(() => room.connect(socket(), { version: protocol, resumeToken: a.secret }), /账号/);
  assert.equal(room.connect(socket(), { version: protocol, resumeToken: a.secret, playerUid: 'toy.a' }), a);
  room.publish();
  assert.equal(antiCheat.getSession(a.securityId).kills, 0);
  while (room.match.state.phase === 'warmup') room.tick();
  const waiting = room.connect(socket(), { version: protocol });
  assert.equal(waiting.waiting, true);
  room.match.signal('infect', b.id, { by: waiting.id });
  room.publish();
  assert.equal(antiCheat.getSession(waiting.securityId).kills, 0);
});

test('lethal head hit carries its own weapon and head flag through the down event', async () => {
  const { m, scouts: [s], carrier } = await simulation();
  const shot = (head) => ({
    round: m.round, life: s.state.life, id: s.id, type: 'shot', target: carrier.id,
    targetLife: carrier.state.life, damage: 1000, head, weapon: 'awp',
  });
  m.resolve(m.state.time, [shot(false), shot(false), shot(true)]);
  const down = m.events.find((e) => e.kind === 'down' && e.id === carrier.id);
  assert.equal(down.head, true);
  assert.equal(down.weapon, 'awp');
});

test('private movement acknowledgments replay delayed role inputs without changing jump height', async () => {
  const { MovementPrediction } = await import('../client/movement-prediction.js');
  const { stepRole } = await import('../shared/infection-physics.js');
  const { unpackMovementState } = await import('../shared/movement-commands.js');
  const map = await loadMap('depot', root);
  const m = new InfectionMatch({ map });
  for (const a of m.actors.values()) m.link(a.id, true);
  step(m, 450);
  for (const role of ['scout', 'carrier', 'alpha']) {
    const a = [...m.actors.values()].find(a => a.spec.base === role);
    const pred = new MovementPrediction((body, input) => stepRole(body, input, a.spec.jump), 1 / tickRate);
    const local = { ...unpackMovementState(m.personal(a.id).move), lifeId: a.state.life };
    pred.reset(local);
    const delayed = [];
    for (let id = 1; id <= 12; id++) {
      const move = { yaw: 0, pitch: 0, jump: id === 2, forward: 1, right: 0, speedScale: a.spec.speed };
      pred.step(local, move, true, id);
      assert.ok(m.input(a.id, { ...move, seq: id, life: a.state.life, round: m.round }));
      m.step();
      const own = m.personal(a.id);
      delayed.push({ movementState: unpackMovementState(JSON.parse(JSON.stringify(own.move))), movementAck: own.seq });
      if (delayed.length > 4) pred.reconcile(local, delayed.shift());
      for (const k of ['x','y','z']) assert.ok(Math.abs(local[k] - a.body[k]) < 1e-5, role + ' ' + k);
    }
    assert.equal(pred.history.length, 4);
    assert.deepEqual(pred.packet(), []);
    assert.ok(Math.abs(pred.status().stepMs - 1000 / tickRate) < 1e-8);
    assert.ok(!m.snapshot().players.some(p => p.move));
  }
});

test('team radio follows conversion, enforces presets and rate limits, and hides seat credentials', async () => {
  const room = new Room('RAD123', { map: await loadMap('depot', root) });
  const connect = () => room.connect({
    readyState: 1, bufferedAmount: 0, messages: [],
    send(packet) { this.messages.push(JSON.parse(packet)); },
  }, { version: protocol });
  const a = connect(), b = connect();
  const request = { channel: 'team', text: '集合守高点' };
  const count = () => b.socket.messages.filter(m => m.type === 'chat').length;
  assert.equal(room.chat(a, { ...request, text: 'custom' }).ok, false);
  assert.ok(room.chat(a, request).ok);
  assert.equal(count(), 1);
  room.match.actors.get(b.id).spec = room.match.catalog.carrier;
  assert.ok(room.chat(a, request).ok);
  assert.equal(count(), 1);
  assert.ok(room.chat(a, { ...request, channel: 'all' }).ok);
  assert.equal(count(), 2);
  assert.equal(room.chat(a, request).ok, false);
  room.publish();
  const frame = JSON.stringify(b.socket.messages.at(-1));
  assert.ok(frame.includes(a.reportId));
  assert.ok(!frame.includes(a.secret));
});

test('fixed series count draws, never clinch early and never start an extra round', async () => {
  const map = await loadMap('depot', root);
  for (const winTarget of [5, 9, 13, undefined, 7]) {
    const room = new Room('SERIES', { map, winTarget });
    const total = [5,13].includes(winTarget) ? winTarget : 9;
    assert.equal(room.directoryEntry().winTarget, total);
    for (let i = 1; i <= total; i++) {
      assert.equal(room.round, i);
      assert.equal(room.joinable, true);
      if (i === total) {
        room.match.state = { ...room.match.state, phase: 'live' };
        assert.equal(room.joinable, false, 'final live round stops admitting new spectators');
      }
      room.match.state = { ...room.match.state, phase: 'ended', winner: i === total ? 'draw' : 'survivors' };
      room.advance();
      assert.equal(room.complete, i === total);
      assert.equal(room.joinable, i < total);
      assert.equal(room.directoryEntry().phase === 'matchEnded', i === total);
      room.frame = room.restart - 1;
      room.advance();
    }
    assert.equal(room.round, total);
    assert.deepEqual(room.wins, {survivors: total-1, infected: 0, draw: 1});
  }
});

test('host matchEnded releases seats cleanly without reserving reconnect grace', async (t) => {
  const prevLogicOnly = process.env.INFECTION_LOGIC_ONLY;
  process.env.INFECTION_LOGIC_ONLY = '1';
  const host = await launch({ port: 0, key: 'depot' });
  t.after(async () => {
    if (prevLogicOnly === undefined) delete process.env.INFECTION_LOGIC_ONLY;
    else process.env.INFECTION_LOGIC_ONLY = prevLogicOnly;
    await host.close();
  });
  const ws = new WebSocket(`ws://127.0.0.1:${host.port}/ws`);
  t.after(() => ws.terminate());
  const packets = [];
  ws.on('message', (buf) => packets.push(JSON.parse(buf)));
  await once(ws, 'open');
  ws.send(JSON.stringify({ type: 'join', mode: 'infection', version: protocol, winTarget: 5 }));
  while (!packets.some((p) => p.type === 'welcome')) await pause(15);
  const welcome = packets.find((p) => p.type === 'welcome');
  const room = host.rooms.get(welcome.room);
  room.round = 5;
  room.match.state = { ...room.match.state, round: 5, phase: 'ended', winner: 'survivors' };
  room.advance();
  room.restart = room.frame + 1;
  const closed = once(ws, 'close');
  await closed;
  assert.ok(packets.some((p) => p.type === 'matchEnded'));
  assert.equal(host.rooms.size, 0);
  assert.equal(room.peers.size, 0);
  assert.equal(room.lifetime.held.size, 0);
});

test('expired resumeToken is pruned before room admission checks password or finalRoundLive', async () => {
  const map = await loadMap('depot', root);
  const room = new Room('LOCK05', { map, password: 'secret', winTarget: 5 });
  const sock = () => ({ readyState: 1, bufferedAmount: 0, send() {} });
  const owner = room.connect(sock(), { version: protocol });
  assert.ok(owner);
  const s1 = sock();
  const guest1 = room.connect(s1, { version: protocol });
  const s2 = sock();
  const guest2 = room.connect(s2, { version: protocol });

  // Move room into final live round (!room.joinable) without background loop interference.
  room.round = 5;
  while (room.match.state.phase === 'warmup') room.match.step();
  assert.equal(room.joinable, false);

  // Abnormal disconnect puts both guests into reconnect grace.
  room.disconnect(guest1, s1, false);
  room.disconnect(guest2, s2, false);
  assert.equal(room.lifetime.held.size, 2);

  // 1) Unexpired resumeToken still bypasses password & finalRoundLive and reclaims the same seat.
  assert.equal(
    roomAdmissionError(room, { resumeToken: guest1.secret, existing: true, password: '' }),
    null
  );
  const resumed = room.connect(sock(), { version: protocol, resumeToken: guest1.secret });
  assert.equal(resumed.id, guest1.id);

  // 2) Expire guest2's reservation and check admission synchronously BEFORE room.advance() runs prune().
  const heldEntry = room.lifetime.held.get(guest2.secret);
  assert.ok(heldEntry);
  heldEntry.expiresAt = room.lifetime.clock() - 1;
  assert.equal(room.peers.has(guest2.secret), true, 'peer is still in map prior to admission check');

  // Even on a joinable locked room, expired token must require password and prune the stale peer.
  room.round = 4;
  assert.equal(room.joinable, true);
  const pwErr = roomAdmissionError(room, { resumeToken: guest2.secret, existing: true, password: '' });
  assert.equal(pwErr?.code, 'PASSWORD_REQUIRED');
  assert.equal(room.peers.has(guest2.secret), false, 'stale peer was pruned during admission check');

  // Re-reserve and expire on final live round: even with right password, expired token hits ROOM_UNAVAILABLE.
  const s3 = sock();
  const guest3 = room.connect(s3, { version: protocol });
  room.round = 5;
  assert.equal(room.joinable, false);
  room.disconnect(guest3, s3, false);
  room.lifetime.held.get(guest3.secret).expiresAt = room.lifetime.clock() - 1;
  const fullErr = roomAdmissionError(room, { resumeToken: guest3.secret, existing: true, password: 'secret' });
  assert.equal(fullErr?.code, 'ROOM_UNAVAILABLE');
  assert.equal(room.peers.has(guest3.secret), false);
});

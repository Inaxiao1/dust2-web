import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRoomLoop } from '../server/room-loop.js';
import { SnapshotSender } from '../server/snapshot-stream.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';
import { resolveGunfire } from '../server/gunfire.js';
import { bulletDamage } from '../server/firearm.js';
import { getWeapon } from '../shared/weapons.js';
import { Room } from '../server/infection/rooms.js';
import { loadMap } from '../server/infection/maps.js';
import { protocol } from '../shared/infection.js';

test('room clock isolates failures, skips removed rooms and bounds catch-up', () => {
  let now = 0;
  const rooms = new Map(['error', 'ok', 'inactive', 'removed'].map((id) => [id, id]));
  const steps = [],
    sent = [],
    errors = [];
  const config = {
    rooms,
    tickRate: 30,
    snapshotRate: 15,
    clock: () => now,
    active: (room) => room !== 'inactive',
    advance(room, dt, frame) {
      if (room === 'error') throw Error('test');
      if (room === 'removed' && frame === 2) rooms.delete(room);
      if (room === 'ok') steps.push(dt);
    },
    publish: (room) => sent.push(room),
    onError(err, room) {
      errors.push(room);
      rooms.delete(room);
    },
  };
  assert.throws(() => createRoomLoop({ ...config, snapshotRate: 13 }), RangeError);
  const loop = createRoomLoop(config);
  for (let i = 0; i < 30; i++) {
    now += 100;
    loop.poll();
  }
  assert.deepEqual(errors, ['error']);
  assert.deepEqual(sent, Array(15).fill('ok'));
  assert.deepEqual(steps, Array(30).fill(1 / 30));
  const worker = createRoomLoop({ ...config, maxSteps: 3 });
  now += 1000;
  worker.poll();
  worker.poll();
  assert.equal(steps.length, 33);
  now += 34;
  worker.poll();
  assert.equal(steps.length, 34);
});

const snapshot = (time) => ({ type: 'snapshot', time, room: 'a', players: [{ id: 1, x: time }], events: [] });

test('named baselines tolerate dropped, stale and duplicate deltas and recover without reconnecting', () => {
  const server = new SnapshotSender(),
    acks = [];
  const client = new SnapshotReceiver((id) => {
    acks.push(id);
    server.acknowledge(id);
  });
  const first = server.encode(snapshot(0), 0);
  assert.equal(server.encode(snapshot(1), 1), null);
  assert.equal(server.acknowledge(first.sid + 1), undefined);
  client.accept(first, 0);
  const lost = server.encode(snapshot(2), 50);
  const next = server.encode(snapshot(3), 100);
  assert.equal(next.baseSid, first.sid);
  assert.equal(client.accept(next, 100).players[0].x, 3);
  assert.equal(client.accept(lost, 101), null);
  assert.equal(client.accept(next, 102), null);
  assert.deepEqual(acks, [first.sid]);
  server.acknowledge(client.attach({}, 103).ackSid);
  const packet = server.encode(snapshot(4), 120);
  assert.equal(packet.baseSid, next.sid);
  client.history.clear();
  assert.equal(client.accept(packet, 120), null);
  assert.equal(client.accept(packet, 121), null);
  assert.deepEqual(acks, [first.sid, 0]);
  assert.deepEqual(client.attach({}, 122), {});
  assert.equal(server.encode(snapshot(5), 399), null);
  const full = server.encode(snapshot(6), 400);
  assert.equal(full.type, 'snapshot');
  assert.equal(client.accept(full, 400).players[0].x, 6);
  assert.equal(server.ack, full.sid);
  assert.equal(client.accept(packet, 410), null);
});

test('an idle connection keeps a bounded history and the confirmed baseline without replaying events', () => {
  const server = new SnapshotSender();
  const first = server.encode({ ...snapshot(0), events: [{ id: 'private' }] }, 0);
  assert.deepEqual(first.events, []);
  server.acknowledge(first.sid);
  for (let i = 1; i <= 100; i++) {
    const delta = server.encode(snapshot(i), i * 70);
    assert.equal(delta.baseSid, first.sid);
    assert.equal(delta.events, undefined);
    assert.ok(server.sent.size <= 30);
  }
  assert.equal(server.acknowledge(2), undefined);
  assert.equal(server.ack, first.sid);
});

test('a congested seat catches up independently, including resync and new rounds with legacy seats', async () => {
  const map = await loadMap('depot', fileURLToPath(new URL('../../地图评估/', import.meta.url)));
  const room = new Room('room', { map });
  function join(weapon, legacy = false) {
    const socket = {
      readyState: 1,
      bufferedAmount: 0,
      send(data) {
        this.last = JSON.parse(data);
      },
    };
    return room.connect(socket, {
      version: protocol,
      weapon,
      ...(legacy ? {} : { snapshotDelta: 1, ackDelta: 1 }),
    });
  }
  const fast = join('p90'),
    slow = join('ak47'),
    legacy = join('ak47', true);
  const oldClient = new SnapshotReceiver();
  const events = (p) => (p.socket.last.state.events || []).map((e) => e.kind);
  room.publish(0);
  const initial = slow.socket.last;
  assert.notDeepEqual(fast.socket.last.me.kit, initial.me.kit);
  assert.equal(initial.state.me, undefined);
  oldClient.accept(legacy.socket.last.state);
  for (const p of [fast, slow]) room.acknowledge(p, p.socket.last.state.sid);
  slow.socket.bufferedAmount = 200000;
  room.match.signal('shot', fast.id);
  room.publish(67);
  assert.equal(slow.socket.last, initial);
  assert.deepEqual(events(fast), ['shot']);
  assert.equal(oldClient.accept(legacy.socket.last.state).events[0].kind, 'shot');
  slow.socket.bufferedAmount = 0;
  room.match.signal('infect', fast.id);
  room.publish(134);
  assert.deepEqual(events(fast), ['infect']);
  assert.deepEqual(events(slow), ['shot', 'infect']);
  assert.equal(slow.socket.last.state.type, 'snapshot');
  assert.equal(oldClient.accept(legacy.socket.last.state).events.length, 1);
  room.acknowledge(slow, 0);
  room.publish(560);
  assert.deepEqual(events(slow), ['shot', 'infect']);
  assert.deepEqual(events(fast), []);
  const last = slow.socket.last.state.sid;
  room.start();
  room.publish(600);
  room.acknowledge(slow, last);
  assert.equal(slow.stream.ack, 0);
  assert.ok(slow.socket.last.state.sid > last);
  assert.deepEqual(events(slow), []);
});

test('one valid hit per pellet, with immunity, team, range and mode damage rules', () => {
  const weapon = getWeapon('nova');
  const shooter = { id: 1, team: 'A', alive: true, x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  const target = { id: 2, team: 'B', alive: true };
  const players = [
    shooter,
    target,
    { ...target, id: 3, protectionUntil: 11 },
    { ...shooter, id: 4 },
    { ...target, id: 5, alive: false },
  ];
  const hits = [];
  const { pellets } = resolveGunfire({
    shooter,
    weapon,
    players,
    now: 10,
    random: () => 0,
    headMultiplier: 2.5,
    traceBullet: () => ({
      hits: [
        { playerId: 2, distance: NaN },
        { playerId: 2, distance: weapon.range + 1 },
        ...[1, 2, 2, 3, 4, 5].map((playerId) => ({
          playerId,
          distance: 5,
          headshot: true,
          damageScale: 0.5,
        })),
      ],
    }),
    onHit: (player, damage) => hits.push([player.id, damage]),
  });
  assert.ok(weapon.pellets > 1);
  assert.deepEqual(
    pellets.map((p) => p.hitId),
    Array(weapon.pellets).fill(2)
  );
  assert.deepEqual(hits, Array(weapon.pellets).fill([2, bulletDamage(weapon, 5, true, 0.5, 2.5)]));
});

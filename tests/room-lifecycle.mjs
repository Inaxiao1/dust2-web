import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { RoomLifetime, retireVacantRoom, leftMatch } from '../server/room-lifecycle.js';
import { Room } from '../server/infection/rooms.js';
import { loadMap } from '../server/infection/maps.js';
import { infectionRules, tickRate, protocol } from '../shared/infection.js';

test('room cleanup preserves the latest original deadline and never deletes a replacement room', () => {
  let now = 0;
  const released = [];
  const lifetime = new RoomLifetime({ clock: () => now, onExpire: (id) => released.push(id) });
  const old = { lifetime };
  const rooms = new Map([['a', old]]);
  lifetime.reserve('1', 1, 30000);
  now = 8000;
  lifetime.reserve('2', 2, 12000);
  lifetime.reserve('legacy', 3, 90000, { keepRoom: false });
  assert.equal(lifetime.get('legacy'), 3);
  now = 9000;
  lifetime.vacant(100000);
  lifetime.vacant(102000);
  assert.equal(lifetime.emptyUntil, 121000);
  assert.equal(retireVacantRoom(rooms, 'a', old, 120999), false);
  now = 20000;
  assert.equal(lifetime.get('2'), undefined);
  lifetime.prune();
  assert.deepEqual(released, [2]);
  assert.equal(lifetime.get('1'), 1);
  lifetime.joined('1');
  assert.equal(lifetime.get('1'), undefined);
  assert.equal(retireVacantRoom(rooms, 'a', old, 130000), false);
  lifetime.vacant(130000);
  const current = { lifetime: new RoomLifetime() };
  rooms.set('a', current);
  assert.equal(retireVacantRoom(rooms, 'a', old, 130000), false);
  assert.equal(rooms.get('a'), current);
  current.lifetime.vacant(130000);
  assert.equal(retireVacantRoom(rooms, 'a', current, 130000), true);
  assert.equal(leftMatch(1000, Buffer.from('leave')), true);
  assert.equal(leftMatch(1000, Buffer.from('cancel')), true);
  assert.equal(leftMatch(1006, 'leave'), false);
  assert.equal(leftMatch(1000, ''), false);
});

const join = { version: protocol, ackDelta: 1, snapshotDelta: 1 };
const client = () => ({
  readyState: 1,
  bufferedAmount: 0,
  send(s) {
    this.last = JSON.parse(s);
  },
});
const makeRoom = async () =>
  new Room('ABCDEF', {
    map: await loadMap('depot', fileURLToPath(new URL('../../地图评估/', import.meta.url))),
  });

test('an expired warmup seat returns its living bot before the infection draw', async () => {
  const room = await makeRoom();
  const socket = client();
  const peer = room.connect(socket, join);
  const actor = room.match.actors.get(peer.id);
  assert.equal(socket.last.reconnectGraceMs, infectionRules.grace * 1000);
  room.disconnect(peer, socket);
  for (let i = 1; i < infectionRules.grace * tickRate; i++) room.advance();
  assert.equal(room.peers.get(peer.secret), peer);
  room.advance();
  assert.equal(room.peers.size, 0);
  assert.equal(actor.bot, true);
  assert.throws(
    () => room.connect(client(), { ...join, resumeOnly: true, resumeToken: peer.secret }),
    /席位已释放/
  );
  assert.equal(actor.state.disconnectedAt, null);
  while (room.match.state.phase === 'warmup') room.advance();
  assert.equal(actor.state.status, 'alive');
  assert.equal(room.match.state.players.filter((p) => p.status === 'alive').length, 16);
});

test('queued players survive an outage across rounds, and a late socket close cannot evict them', async () => {
  const room = await makeRoom();
  while (room.match.state.phase === 'warmup') room.advance();
  const ws = client();
  const peer = room.connect(ws, join);
  assert.ok(peer.waiting);
  room.disconnect(peer, ws);
  room.start();
  const replacement = client();
  const back = room.connect(replacement, { ...join, resumeToken: peer.secret });
  assert.equal(back.id, peer.id);
  assert.equal(replacement.last.resumed, true);
  assert.ok(!back.waiting);
  room.disconnect(peer, ws, true);
  assert.equal(back.socket, replacement);
  assert.equal(room.lifetime.empty, false);
  room.disconnect(back, replacement, true);
  assert.equal(room.peers.size, 0);
  assert.equal(room.lifetime.empty, true);
  assert.equal(room.match.actors.get(back.id).bot, true);
});

import { roomAdmissionError } from '../server/room-access.js';

test('shared admission distinguishes a live retained actor from a saved loadout', () => {
  const seat = { existing: true, resumeOnly: true, resumeToken: 'reserved', playerUid: 'player' };
  const room = { joinable: false, password: 'private',
    hasValidResumeToken: (token, uid) => token === 'reserved' && uid === 'player' };
  assert.equal(roomAdmissionError(undefined, seat).code, 'ROOM_GONE');
  assert.equal(roomAdmissionError(undefined, { resumeOnly: true }).code, 'RESUME_EXPIRED');
  assert.equal(roomAdmissionError(room, seat).code, 'ROOM_UNAVAILABLE');
  room.holdsSeat = token => token === 'reserved';
  assert.equal(roomAdmissionError(room, seat), null);
  assert.equal(roomAdmissionError(room, { ...seat, playerUid: 'other' }).code, 'RESUME_IDENTITY_MISMATCH');
  assert.equal(roomAdmissionError(room, { ...seat, resumeToken: 'expired' }).code, 'RESUME_EXPIRED');
  room.joinable = true;
  assert.equal(roomAdmissionError(room, { existing: true }).code, 'PASSWORD_REQUIRED');
  assert.equal(roomAdmissionError(room, { existing: true, password: 'private' }), null);
});

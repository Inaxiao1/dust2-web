import test from 'node:test';
import assert from 'node:assert/strict';
import { RemotePlayers } from '../client/remote-players.js';
import { tickRate, snapshotTicks } from '../shared/infection.js';
import { sampledView, sentViewTime, tickTime } from '../shared/snapshot-view.js';
import { PlayerTimeline, INTERPOLATION_DELAY_MS } from '../shared/player-timeline.js';
import { rewindShotTargets } from '../server/shot-targets.js';

const timing = { tickRate, snapshotTicks };
const context = { round: 3, life: 2 };
const player = {
  id: 4,
  role: 'runner',
  team: 'T',
  lifeId: 7,
  alive: true,
  hp: 100,
  x: 0,
  y: 0,
  z: 0,
  yaw: Math.PI - 0.2,
  pitch: 0.3,
  height: 1.8,
  crouch: false,
};
const record = (tick) => ({ ...context, time: tickTime(tick, tickRate) });
const send = (views, remote, tick, players, now) => {
  views.set(tick, record(tick));
  remote.push({ tick, players }, now);
};
test('a rendered position uses the same known frames, stance and time as server rewind', () => {
  const remote = new RemotePlayers(timing);
  const history = new PlayerTimeline(),
    views = new Map();
  const before = { ...player, x: -1 };
  const after = { ...player, x: 1, y: 0.4, yaw: -Math.PI + 0.2, pitch: -0.3, height: 1.1, crouch: true };
  for (const [tick, p, arrival] of [
    [101, before, 0],
    [103, after, 67],
  ]) {
    send(views, remote, tick, [p], arrival);
    history.push(record(tick).time, [p]);
  }
  for (let now = 67; now <= 156; now++) {
    const [pose] = remote.samplePoses(now, [{ ...after, hp: 27, weapon: 'deagle' }]);
    const stamp = sentViewTime(views, { ...context, ...remote.reference }, snapshotTicks);
    assert.equal(stamp, remote.viewTime);
    const [server] = rewindShotTargets(history, [after], stamp, record(103).time + 50).players;
    assert.equal(pose.x, server.x);
    assert.equal(pose.y, server.y);
    assert.equal(pose.crouch, server.crouch);
    assert.equal(pose.height, pose.crouch ? 1.1 : 1.8);
    assert.equal(pose.hp, 27);
    assert.equal(pose.weapon, 'deagle');
    assert.ok(Math.abs(pose.yaw) > 2.9);
  }
});

test('no rewind through an unsent frame, another seat life or an invalid blend', () => {
  const views = new Map([
    [22, record(22)],
    [24, record(24)],
  ]);
  const read = (fields = {}) => sentViewTime(views, { ...context, viewTick: 24, ...fields }, snapshotTicks);
  assert.equal(read({ viewTime: 1 }), 800);
  for (const viewMix of [0, -1, 255, 256, NaN, 1.5, '1', null, true]) assert.equal(read({ viewMix }), null);
  for (const viewTick of [23, 25, '24', null, {}, 21.2]) assert.equal(read({ viewTick, viewMix: 32 }), null);
  for (const args of [{ round: 2 }, { life: 3 }]) assert.equal(read(args), null);
  assert.ok(read({ viewMix: 127 }) > record(22).time);
  for (const edge of [{ life: 1 }, { round: 2 }]) {
    views.set(22, { ...record(22), ...edge });
    assert.equal(read({ viewMix: 127 }), null);
  }
  views.delete(22);
  assert.equal(read({ viewMix: 127 }), null);
  assert.equal(read(), 800);
});

test('tick quantization is bounded across nonzero round offsets and arbitrary tick rates', () => {
  for (const [rate, stride] of [
    [30, 2],
    [60, 4],
    [64, 2],
    [100, 5],
  ]) {
    const views = new Map();
    for (let i = 0; i < 8; i++) {
      const tick = 1 + i * stride;
      views.set(tick, { ...context, time: tickTime(tick, rate) });
      for (let j = 0; j <= 500; j++) {
        const time = tickTime(1 + ((tick - 1) * j) / 500, rate);
        const view = sampledView(tick, rate, stride, time);
        assert.ok(Math.abs(view.time - time) <= (1000 * stride) / rate / 510 + 1e-6);
        assert.equal(sentViewTime(views, { ...view.reference, ...context }, stride), view.time);
      }
    }
  }
});

test('jitter never reverses motion, reconnect and lost baselines start at a known full pose', () => {
  const remote = new RemotePlayers(timing),
    views = new Map();
  const mark = (tick, now) => send(views, remote, tick, [{ ...player, x: tick / 2 }], now);
  mark(2, 0);
  mark(4, 67);
  assert.equal(remote.sample(200)[0].x, 2);
  mark(6, 201);
  assert.equal(remote.sample(201)[0].x, 2);
  mark(10, 202);
  assert.equal(remote.sample(202)[0].x, 5);
  assert.deepEqual(remote.reference, { viewTick: 10 });
  assert.equal(remote.timeline.frames.length, 1);
  for (let i = 12; i < 90; i += 2) mark(i, 203 + i * 30);
  assert.equal(remote.timeline.frames.length, 8);
  remote.clear();
  assert.equal(remote.reference, null);
  assert.deepEqual(remote.sample(1), []);
  mark(1, 100);
  assert.equal(remote.sample(100)[0].x, 0.5);
  assert.deepEqual(remote.reference, { viewTick: 1 });
});

test('a fresh life, faction, visibility or role immediately supersedes delayed poses', () => {
  const remote = new RemotePlayers(timing);
  remote.push({ tick: 2, players: [player] }, 0);
  remote.push({ tick: 4, players: [{ ...player, x: 0.5 }] }, 60);
  for (const diff of [
    { lifeId: 8 },
    { team: 'CT' },
    { role: 'leader' },
    { alive: false },
    { visible: false },
    { id: 6 },
  ]) {
    const current = { ...player, x: 2, ...diff };
    assert.deepEqual(remote.samplePoses(60, [current]), [current]);
  }
});

test('standard rooms still sample millisecond timestamps without tick references', () => {
  const remote = new RemotePlayers();
  remote.push({ time: 7000, tick: 123, players: [player] }, 0);
  remote.push({ time: 7100, tick: 125, players: [{ ...player, x: 1 }] }, 100);
  assert.equal(remote.sample(50 + INTERPOLATION_DELAY_MS)[0].x, 0.5);
  assert.equal(remote.viewTime, 7050);
  assert.equal(remote.reference, null);
});

test('ticked views require a full cadence and skip invalid incoming ticks', () => {
  assert.throws(() => new RemotePlayers({ tickRate }), RangeError);
  assert.throws(() => new RemotePlayers({ tickRate, snapshotTicks: 0 }), RangeError);
  const remote = new RemotePlayers(timing);
  remote.push({ tick: '2', players: [player] }, 0);
  assert.deepEqual(remote.sample(3), []);
  const latest = [{ ...player, hp: 1, x: 1 }];
  remote.push({ tick: 2, players: [player] }, 0);
  remote.push({ tick: 4, players: latest }, 67);
  const posed = remote.samplePoses(110, latest)[0];
  assert.equal(posed.hp, 1);
  assert.ok(posed.x > 0 && posed.x < 1);
});

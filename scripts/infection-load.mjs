// Run only against the loopback host created below. Measure frame spacing, not RTT.
import { performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { launch } from '../server/infection/host.js';
import { protocol, tickRate, snapshotTicks, infectionRules } from '../shared/infection.js';
import { SnapshotReceiver } from '../shared/snapshot-delta.js';
// Optional synchronized burst. Keep the original sustained-fire workload by default.
const volley = process.argv.includes('--volley');
const volleyAt = infectionRules.warmup + 2;
const h = await launch({ port: 0 });
const all = [],
  intervals = [];
let timer;
let errors = 0,
  bytes = 0,
  frames = 0,
  deltas = 0,
  active = 0,
  shots = 0,
  changed = 0,
  blended = 0;
async function join(room, idx) {
  const ws = new WebSocket('ws://127.0.0.1:' + h.port + '/ws');
  ws.on('error', () => errors++);
  if (volley) ws.utility = { owners: [], explosions: [], flights: new Set(), sent: false };
  const stream = (ws.stream = new SnapshotReceiver((ackSid) =>
    ws.send(JSON.stringify({ type: 'snapAck', ackSid }))
  ));
  let last;
  ws.on('message', (buf) => {
    bytes += buf.length;
    const d = JSON.parse(buf);
    if (d.type === 'welcome') {
      if (d.ackDelta !== 1) errors++;
      room = d.room;
      ws.seat = d.id;
      return;
    }
    const now = performance.now();
    if (last) intervals.push(now - last);
    last = now;
    frames++;
    const state = stream.accept(d.state);
    if (!state) {
      errors++;
      return;
    }
    if (Number.isSafeInteger(d.state.baseSid)) deltas++;
    if (state.round !== ws.snap?.round) ws.eventSeq = 0;
    for (const event of state.events) {
      if (event.seq <= ws.eventSeq) errors++;
      ws.eventSeq = event.seq;
      if (volley && event.kind === 'throw') ws.utility.owners.push(event.id);
      if (volley && event.kind === 'blast') ws.utility.explosions.push(event.id);
    }
    if (volley) {
      for (const g of state.grenades) ws.utility.flights.add(g[3]);
      const inventory = d.me?.kit?.grenades;
      if (!ws.utility.sent) ws.utility.eligible = inventory > 0;
      else if (inventory === 0) ws.utility.consumed = true;
    }
    // Mix single-frame and interpolated clients in each room. Never mix lives.
    const previous = ws.snap;
    ws.canBlend =
      ws.index % 2 === 1 &&
      state.round === previous?.round &&
      state.tick - previous.tick === snapshotTicks &&
      state.players.find((p) => p.id === ws.seat).life ===
        previous.players.find((p) => p.id === ws.seat).life;
    ws.snap = state;
    if (ws.snap.phase !== 'warmup') active++;
    shots += ws.snap.events.filter((e) => e.kind === 'shot').length;
    changed += ws.snap.events.filter((e) => e.kind === 'infect').length;
    if (ws.snap.players.length !== 16 || ws.snap.room !== room) errors++;
  });
  await once(ws, 'open');
  const ready = once(ws, 'message');
  ws.send(
    JSON.stringify({
      type: 'join',
      mode: 'infection',
      version: protocol,
      room,
      weapon: 'p90',
      snapshotDelta: 1,
      ackDelta: 1,
    })
  );
  ws.index = idx;
  all.push(ws);
  await ready;
  return room;
}
try {
  await Promise.all(
    Array.from({ length: 4 }, async (_, group) => {
      const room = await join('', group * 16);
      await Promise.all(Array.from({ length: 15 }, (_, i) => join(room, group * 16 + i + 1)));
    })
  );
  const start = performance.now();
  let seq = 0;
  timer = setInterval(() => {
    seq++;
    for (const ws of all) {
      const s = ws.snap;
      if (!s || ws.readyState !== 1) continue;
      const me = s.players.find((p) => p.id === ws.seat);
      if (ws.canBlend) blended++;
      const throwNow = volley && !ws.utility.sent && s.phase === 'active' && s.time >= volleyAt;
      if (throwNow) ws.utility.sent = true;
      ws.send(
        JSON.stringify({
          type: 'input',
          round: s.round,
          viewTick: s.tick,
          ...(ws.canBlend ? { viewMix: 1 + (seq % 254) } : {}),
          ackSid: ws.stream.sid,
          life: me.life,
          seq,
          forward: 1,
          right: 0.3 * Math.sin(seq / 75),
          yaw: ws.index + seq / 100 - Math.round((ws.index + seq / 100) / 6.28) * 6.28,
          fire: !volley || s.time >= volleyAt + infectionRules.throwRecovery,
          ...(throwNow ? { throw: true } : {}),
          jump: seq % 38 === 1,
          skill: seq % 179 === 0,
        })
      );
    }
  }, 1000 / tickRate);
  await wait(31000);
  clearInterval(timer);
  intervals.sort((a, b) => a - b);
  const at = (q) => +intervals[Math.floor(intervals.length * q)].toFixed(2);
  assert.ok(intervals.length > 0);
  // Compare each receiver independently. Averaging the 16 peers can hide one
  // missing explosion when a different peer receives a duplicate.
  const volleys = new Map();
  if (volley) {
    for (const ws of all) {
      const { owners, explosions, flights } = ws.utility;
      const room = ws.snap.room;
      const expected = new Set(owners);
      assert.ok(ws.utility.sent && expected.size > 0, 'no throws in ' + room);
      assert.equal(expected.has(ws.seat), ws.utility.eligible, 'unexpected thrower in ' + room);
      assert.equal(!!ws.utility.consumed, ws.utility.eligible, 'inventory discrepancy in ' + room);
      assert.equal(expected.size, owners.length, 'duplicate throw in ' + room);
      assert.equal(flights.size, owners.length, 'missing projectile in ' + room);
      assert.equal(explosions.length, owners.length, 'explosion count in ' + room);
      assert.deepEqual(new Set(explosions), expected, 'explosion owners in ' + room);
      const seen = { owners: expected, flights };
      if (!volleys.has(room)) volleys.set(room, seen);
      else assert.deepEqual(seen, volleys.get(room), 'inconsistent events in ' + room);
    }
    assert.equal(volleys.size, 4);
  }
  const report = {
    map: h.map.key,
    rooms: h.rooms.size,
    alive: all.filter((s) => s.readyState === 1).length,
    frames,
    deltas,
    blended,
    active,
    errors,
    ...(volley ? { confirmedThrows: [...volleys.values()].map((v) => v.owners.size) } : {}),
    shots: shots / 16,
    infections: changed / 16,
    averagePayloadMbps: ((bytes * 8) / (performance.now() - start)) * 0.001,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: intervals.at(-1),
    states: [...h.rooms.values()].map((r) => r.match.state.phase),
  };
  console.log(JSON.stringify(report));
  assert.equal(report.alive, 64);
  assert.equal(report.rooms, 4);
  assert.equal(errors, 0);
  assert.ok(deltas > 0 && blended > 0);
  assert.ok(active > 0 && shots > 0);
} finally {
  clearInterval(timer);
  for (const ws of all) ws.terminate();
  h.close();
}

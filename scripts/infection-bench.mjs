// An accelerated, local CPU budget check. No live endpoints or player data.
import { fileURLToPath } from 'node:url';
import { loadMap } from '../server/infection/maps.js';
import { navigation } from '../server/infection/bots.js';
import { InfectionMatch } from '../server/infection/match.js';
import { encodeDeltaSnapshot } from '../shared/snapshot-delta.js';
import { tickRate } from '../shared/infection.js';

const map = await loadMap(
  process.argv[2] || 'depot',
  fileURLToPath(new URL('../../地图评估', import.meta.url))
);
const nav = navigation(map);
for (const count of [10, 16]) {
  const samples = [],
    wins = {},
    rounds = [];
  let total = 0,
    active = 0,
    bytes = 0,
    netFrames = 0;
  for (let round = 1; round <= 10; round++) {
    const m = new InfectionMatch({ map, nav, count, seed: round * 197807, round });
    let base,
      seq = 0;
    for (let i = 0; i < tickRate * 200 && m.state.phase !== 'ended'; i++) {
      const start = performance.now();
      m.step();
      if (i % 2 === 1) {
        const snap = { ...m.snapshot(), type: 'snapshot', room: 1 };
        snap.events = snap.events.filter((e) => e.seq > seq);
        snap.drops = snap.drops.slice();
        seq = m.serial;
        const state = encodeDeltaSnapshot(snap, i % 90 === 89 ? null : base);
        base = snap;
        let sent = 0;
        for (const a of m.actors.values())
          sent += Buffer.byteLength(
            JSON.stringify({
              type: 'frame',
              state,
              me: m.personal(a.id),
              wins: { survivors: 0, infected: 0, draw: 0 },
              waiting: false,
            })
          );
        if (m.state.phase !== 'warmup') {
          bytes += sent;
          netFrames++;
        }
      }
      const elapsed = performance.now() - start;
      if (m.state.phase !== 'warmup') {
        samples.push(elapsed);
        total += elapsed;
        active++;
      }
    }
    if (!m.state.winner) throw Error('unterminated round ' + round);
    wins[m.state.winner] = (wins[m.state.winner] || 0) + 1;
    rounds.push(Math.round(m.state.time - 15));
  }
  samples.sort((a, b) => a - b);
  const p = (q) => Number(samples[Math.floor(samples.length * q)].toFixed(3));
  console.log(
    JSON.stringify({
      map: map.key,
      count,
      wins,
      rounds,
      steps: active,
      avgMs: +(total / active).toFixed(3),
      p50: p(0.5),
      p95: p(0.95),
      p99: p(0.99),
      fullRoomPayloadMbps: +(((bytes / netFrames) * 15 * 8) / 1e6).toFixed(2),
    })
  );
}

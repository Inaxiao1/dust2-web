import { MAX_REWIND_MS } from '../shared/player-timeline.js';

// Times are milliseconds in the caller's server clock. Only the geometry is
// historical. Damage, immunity, life and team always use authoritative state.
export function rewindShotTargets(history, current, viewTime, receivedAt, limit = MAX_REWIND_MS) {
  if (!Number.isFinite(viewTime) || !Number.isFinite(receivedAt)) return { players: current, rewindMs: 0 };
  const budget = Math.min(MAX_REWIND_MS, Math.max(0, limit));
  const time = Math.max(receivedAt - budget, Math.min(receivedAt, viewTime));
  const past = new Map(history.sample(time).map((p) => [p.id, p]));
  return {
    rewindMs: Math.round(receivedAt - time),
    players: current.map((p) => {
      const old = past.get(p.id);
      if (!old?.alive || !p.alive || old.lifeId !== p.lifeId || old.team !== p.team) return p;
      return { ...p, x: old.x, y: old.y, z: old.z, crouch: old.crouch };
    }),
  };
}

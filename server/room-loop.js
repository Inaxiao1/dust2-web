// A room advances at a fixed step. Hosting policy (empty rooms, heartbeats,
// telemetry, late ticks) belongs to the worker, not the mode's combat rules.
export function createRoomLoop({
  rooms,
  tickRate,
  snapshotRate,
  active,
  advance,
  publish,
  onError,
  measure,
  beforePoll,
  maxSteps = 1,
  clock = () => performance.now(),
  wallClock = Date.now,
}) {
  const stride = tickRate / snapshotRate;
  if (
    !Number.isInteger(stride) ||
    stride < 1 ||
    !(tickRate > 0) ||
    !Number.isInteger(maxSteps) ||
    maxSteps < 1
  )
    throw new RangeError('Invalid room clock');
  const dt = 1 / tickRate,
    period = 1000 / tickRate;
  let tick = 0,
    next = clock(),
    last = next;
  function poll() {
    const now = clock();
    beforePoll?.(now);
    for (let n = 0; n < maxSteps && (maxSteps === 1 || now >= next); n++, next += period) {
      const start = n === 0 ? now : clock();
      const delay = Math.max(0, start - last - period);
      last = start;
      const wall = wallClock(),
        frame = ++tick;
      for (const [key, room] of rooms) {
        try {
          if (active && !active(room, key, wall, now)) continue;
          advance(room, dt, frame, wall);
          if (frame % stride === 0 && rooms.get(key) === room) publish(room, wall);
        } catch (error) {
          onError(error, room, key);
        }
      }
      measure?.(clock() - start, delay);
    }
    // Bound recovery work after a long stall. Single-step workers use wall
    // time for their round and movement clocks and must never double-step.
    if (maxSteps > 1 && now - next > period * maxSteps) next = now + period;
  }
  return {
    poll,
    start: () => setInterval(poll, maxSteps === 1 ? period : Math.max(1, Math.floor(period / 4))),
  };
}

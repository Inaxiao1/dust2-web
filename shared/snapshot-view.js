// A tick reference identifies a frame in a particular seat's history.
// viewMix is the fraction back toward the preceding frame, in 255ths.
// Both sides use the same quantized time for interpolation.
const steps = 255;
export const tickTime = (tick, rate) => (tick * 1000) / rate;
const blend = (from, to, mix) => to + (from - to) * (mix / steps);

export function sampledView(tick, tickRate, stride, targetTime) {
  const back = Math.max(
    0,
    Math.round(((tickTime(tick, tickRate) - targetTime) * tickRate * steps) / (1000 * stride))
  );
  const viewTick = tick - Math.floor(back / steps) * stride;
  const viewMix = back % steps;
  const time = tickTime(viewTick, tickRate);
  if (!viewMix) return { time, reference: { viewTick } };
  return {
    time: blend(tickTime(viewTick - stride, tickRate), time, viewMix),
    reference: { viewTick, viewMix },
  };
}

export function sentViewTime(views, { viewTick, viewMix, round, life }, stride) {
  const valid = (view) => view && view.round === round && view.life === life;
  if (!Number.isSafeInteger(viewTick)) return null;
  const frame = views.get(viewTick);
  if (!valid(frame)) return null;
  // Accept legacy clients that display a single published pose.
  if (viewMix === undefined) return frame.time;
  if (!Number.isInteger(viewMix) || viewMix <= 0 || viewMix >= steps) return null;
  const previous = views.get(viewTick - stride);
  return valid(previous) ? blend(previous.time, frame.time, viewMix) : null;
}

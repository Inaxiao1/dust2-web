import { PlayerTimeline, INTERPOLATION_DELAY_MS } from '../shared/player-timeline.js';
import { sampledView, tickTime } from '../shared/snapshot-view.js';

export class RemotePlayers {
  constructor({ tickRate, snapshotTicks } = {}) {
    if (
      (tickRate != null || snapshotTicks != null) &&
      !(Number.isFinite(tickRate) && tickRate > 0 && Number.isSafeInteger(snapshotTicks) && snapshotTicks > 0)
    )
      throw new RangeError('Expected a positive tick rate and snapshot stride');
    this.timeline = new PlayerTimeline(8);
    this.tickRate = tickRate;
    this.stride = snapshotTicks;
    this.clear();
  }
  clear() {
    this.timeline.clear();
    this.time = this.receivedAt = this.viewTime = 0;
    this.tick = this.reference = this.latest = null;
  }
  push(snapshot, now) {
    const { tick, players } = snapshot;
    if (this.tickRate) {
      if (!Number.isSafeInteger(tick) || tick < 0 || this.tick === tick) return;
      // Do not invent a path through a lost baseline or an unsent pose.
      if (this.tick !== null && tick !== this.tick + this.stride) this.clear();
      this.tick = tick;
      this.latest = players;
    }
    this.time = this.tickRate ? tickTime(tick, this.tickRate) : snapshot.time;
    this.timeline.push(this.time, players);
    this.receivedAt = now;
  }
  sample(now) {
    const target = Math.min(
      this.time,
      this.time + Math.max(0, now - this.receivedAt) - INTERPOLATION_DELAY_MS
    );
    if (this.tick === null) {
      this.viewTime = target;
    } else {
      // Never play the same motion backwards after a gap in arrival times.
      const time = Math.max(this.timeline.frames[0].time, this.viewTime, target);
      const view = sampledView(this.tick, this.tickRate, this.stride, time);
      this.viewTime = view.time;
      this.reference = view.reference;
    }
    return this.timeline.sample(this.viewTime);
  }
  // Only interpolate geometry. Current health, equipment and role changes
  // must not wait for an older pose to catch up, especially on a new life.
  samplePoses(now, current) {
    const samples = this.sample(now);
    if (!samples.length) return current;
    // The common timeline already retains the later frame's non-pose fields
    // between two frames. Only need a merge when rendering an older pair.
    const previous = this.timeline.frames.at(-2);
    if (current === this.latest && (!previous || this.viewTime > previous.time)) return samples;
    const poses = new Map(samples.map((p) => [p.id, p]));
    return current.map((p) => {
      const pose = poses.get(p.id);
      if (
        !p.alive ||
        p.visible === false ||
        !pose?.alive ||
        pose.visible === false ||
        p.lifeId !== pose.lifeId ||
        p.team !== pose.team ||
        p.role !== pose.role
      )
        return p;
      const { x, y, z, yaw, pitch, crouch, height } = pose;
      return { ...p, x, y, z, yaw, pitch, crouch, height };
    });
  }
}

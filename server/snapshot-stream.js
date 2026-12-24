import { encodeDeltaSnapshot } from '../shared/snapshot-delta.js';

// One window per connection. The caller supplies a visibility-filtered snapshot.
// Events travel separately and are never part of a future baseline.
export class SnapshotSender {
  constructor() {
    this.sent = new Map();
    this.sid = 0;
    this.reset();
  }
  reset() {
    this.sent.clear();
    this.ack = 0;
    this.lastFull = -Infinity;
    // Preserve the sequence across rounds so old ACKs cannot select new state.
  }
  acknowledge(id) {
    if (id === 0) {
      // Forget old baselines once. Repeated requests cannot bypass the full-frame limit.
      if (this.ack) {
        this.sent.clear();
        this.ack = 0;
      }
      return;
    }
    const record = this.sent.get(id);
    if (!record || id <= this.ack) return;
    this.ack = id;
    for (const sid of this.sent.keys()) {
      if (sid >= id) break;
      this.sent.delete(sid);
    }
    return record;
  }
  encode(snapshot, now, { full = false, cache, marker } = {}) {
    const base = this.sent.get(this.ack)?.state;
    const delta = !full && base && base.room === snapshot.room;
    if (!delta && !full && now - this.lastFull < 400) return null;
    const state = snapshot.events?.length ? { ...snapshot, events: [] } : snapshot;
    const sid = ++this.sid;
    let packet;
    if (delta) {
      // Only share a cache among peers with an identical public view in this tick.
      let patch = cache?.get(base);
      if (!patch) {
        patch = encodeDeltaSnapshot(state, base);
        cache?.set(base, patch);
      }
      // The gateway inspects this prefix to select the unreliable channel.
      packet = { type: 'snapshotDelta', sid, baseSid: this.ack, ...patch };
    } else {
      this.lastFull = now;
      packet = { ...state, sid };
    }
    this.sent.set(sid, { state, sentAt: now, marker });
    if (this.sent.size > 30) {
      const it = this.sent.keys();
      let oldest = it.next().value;
      if (oldest === this.ack) oldest = it.next().value;
      this.sent.delete(oldest);
    }
    return packet;
  }
}

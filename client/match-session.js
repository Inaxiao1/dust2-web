import { readStoredResume, saveStoredResume } from './room-history.js';

// A match can span several transports, password prompts and failed handshakes.
// Only a playable state update completes recovery. Opening a socket must never
// reset the retry budget. All timers and pending joins belong to one entry.
export class MatchSession {
  constructor({
    mapId,
    graceMs = 30000,
    delays = [1000, 2000, 4000, 6000],
    clock = Date.now,
    timers = globalThis,
  }) {
    this.mapId = mapId;
    this.defaultGrace = graceMs;
    this.delays = delays;
    this.clock = clock;
    this.timers = timers;
    this.controller = null;
    this.timer = null;
    this.seat = null;
    this.attempt = 0;
    this.deadline = null;
  }
  begin() {
    this.end();
    this.controller = new AbortController();
    return this.controller.signal;
  }
  get active() {
    return !!this.controller && !this.controller.signal.aborted;
  }
  get signal() {
    return this.controller?.signal;
  }
  get recovering() {
    return this.attempt > 0;
  }
  get remainingMs() {
    return this.deadline === null ? Infinity : Math.max(0, this.deadline - this.clock());
  }
  ticket(room) {
    if (!this.active || !room || !this.remainingMs) return null;
    return this.seat?.room === room ? this.seat.resumeToken : readStoredResume(this.mapId, room);
  }
  welcome({ room, resumeToken, reconnectGraceMs }) {
    if (!this.active) return;
    const graceMs = Number.isFinite(reconnectGraceMs) ? reconnectGraceMs : this.defaultGrace;
    this.seat = room && resumeToken && graceMs > 0 ? { room, resumeToken, graceMs } : null;
    if (this.seat) this.remember();
    else if (room) saveStoredResume(this.mapId, room, null, 0);
  }
  remember() {
    if (!this.active || !this.seat) return;
    const { room, resumeToken, graceMs } = this.seat;
    const ttl = Math.min(graceMs, this.remainingMs);
    saveStoredResume(this.mapId, room, ttl > 0 ? resumeToken : null, ttl);
  }
  synchronized() {
    if (!this.active || !this.recovering) return;
    this.clearRetry();
    this.remember();
  }
  clearRetry() {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.attempt = 0;
    this.deadline = null;
  }
  retry({ connect, expired, allowInitial = false, code }) {
    // A normal shutdown or protocol rejection is terminal. Keep 4001
    // (local watchdog) and 4010 (old socket still releasing) recoverable.
    if (code === 1000 || code === 4000) return null;
    if (!this.active || this.timer !== null || (!this.seat && !allowInitial)) return null;
    if (this.deadline === null) {
      this.deadline = this.clock() + (this.seat?.graceMs ?? this.defaultGrace);
      this.remember();
    }
    const delayMs = this.delays[this.attempt];
    if (delayMs === undefined || delayMs >= this.remainingMs) return null;
    const signal = this.signal;
    const attempt = ++this.attempt;
    this.timer = this.timers.setTimeout(() => {
      if (signal.aborted) return;
      this.timer = null;
      // Suspended WebViews can run a timer much later than requested.
      if (!this.remainingMs) expired();
      else connect(this.seat);
    }, delayMs);
    return { attempt, limit: this.delays.length, delayMs };
  }
  end({ preserve = false } = {}) {
    if (!this.active) return;
    if (preserve) this.remember();
    else if (this.seat) saveStoredResume(this.mapId, this.seat.room, null, 0);
    this.controller.abort();
    this.clearRetry();
    this.seat = null;
  }
}

// A cached page keeps its renderer and active match. A hard navigation closes
// this page's work but keeps a refresh ticket unless the player already left.
export function bindMatchPage(session, { onHide, onDispose }, page = window, doc = document) {
  const visibility = () => {
    if (doc.hidden) session.remember();
  };
  function hide(event) {
    onHide?.(event);
    if (event.persisted) {
      session.remember();
      return;
    }
    unbind();
    session.end({ preserve: true });
    onDispose();
  }
  function unbind() {
    doc.removeEventListener('visibilitychange', visibility);
    page.removeEventListener('pagehide', hide);
  }
  doc.addEventListener('visibilitychange', visibility);
  page.addEventListener('pagehide', hide);
  return unbind;
}

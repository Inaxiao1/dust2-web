// Seats are mode-specific (saved loadout vs. live actor). Their deadlines,
// ownership and empty-room retention use one clock per room. No game timers
// or network sockets are needed to expire a reservation.
export class RoomLifetime {
  constructor({ clock = Date.now, onExpire, paddingMs = 0 } = {}) {
    this.clock = clock;
    this.onExpire = onExpire;
    this.paddingMs = paddingMs;
    this.held = new Map();
    this.emptyUntil = null;
  }
  reserve(token, value, graceMs, { keepRoom = true } = {}) {
    if (!token || !Number.isFinite(graceMs) || graceMs <= 0) return;
    this.held.set(token, { value, keepRoom, expiresAt: this.clock() + graceMs });
  }
  get(token, now = this.clock()) {
    const entry = this.held.get(token);
    if (!entry) return;
    if (now < entry.expiresAt) return entry.value;
    this.held.delete(token);
    this.onExpire?.(entry.value);
  }
  prune(now = this.clock()) {
    for (const token of this.held.keys()) this.get(token, now);
  }
  // Consume only after admission succeeds. Rejected joins must not clear a seat.
  joined(token) {
    if (token) this.held.delete(token);
    this.emptyUntil = null;
  }
  // A teammate leaving last must not shorten an earlier player's grace period.
  // Convert simulation-time reservations to a wall deadline for sleeping rooms.
  vacant(wallNow = Date.now()) {
    if (this.emptyUntil !== null) return;
    const now = this.clock();
    this.prune(now);
    let until = now;
    // Legacy seats can restore state while someone else is still playing.
    // Only clients that negotiated recovery keep the last empty room alive.
    for (const { expiresAt, keepRoom } of this.held.values())
      if (keepRoom) until = Math.max(until, expiresAt);
    this.emptyUntil = wallNow + (until - now) + (until > now ? this.paddingMs : 0);
  }
  get empty() {
    return this.emptyUntil !== null;
  }
}
export function leftMatch(code, reason) {
  return code === 1000 && ['leave', 'cancel'].includes(reason?.toString());
}
export function retireVacantRoom(rooms, key, room, wallNow = Date.now()) {
  const { emptyUntil } = room.lifetime;
  if (emptyUntil === null || wallNow < emptyUntil || rooms.get(key) !== room) return false;
  return rooms.delete(key);
}

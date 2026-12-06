/**
 * Zero-latency, zero-allocation Pointer Lock mouse-delta spike filter.
 *
 * Chromium / WebKit cursor-warp Pointer Lock (used on macOS, Linux, high-DPI
 * Windows without `unadjustedMovement`, and some embedded iframes) can emit
 * sporadic single-event synthetic `movementX/Y` jumps (often ±300..1920 px,
 * sometimes followed immediately by an opposite-sign mirror jump) when the OS
 * recenters the hidden cursor or right as pointer lock engages.
 *
 * Normal `mousemove` / `pointerrawupdate` events pass through synchronously
 * with zero smoothing, zero added latency, and zero heap allocations in the
 * hot loop when a reusable `out` object is supplied (safe for 1000–8000 Hz mice).
 */

const LOCK_GRACE_MS = 85;
const LOCK_GRACE_MAX_PX = 120;
const RECENT_WINDOW_MS = 110;
const RING_SIZE = 32;
const MIRROR_WINDOW_MS = 65;
const MAX_CONSECUTIVE_DROPS = 2;
const STALL_DT_MS = 120;

export class PointerLockLookFilter {
  constructor() {
    this._sampleTimes = new Float64Array(RING_SIZE);
    this._sampleMags = new Float64Array(RING_SIZE);
    this._ringHead = 0;
    this._ringCount = 0;
    this.lastEventAt = -Infinity;
    this.lockGraceUntil = -Infinity;
    this.sawSmallAfterLock = false;
    this._hasDropped = false;
    this._dropDx = 0;
    this._dropDy = 0;
    this._dropMag = 0;
    this._dropAt = -Infinity;
    this._dropReason = null;
    this.consecutiveDrops = 0;
    this.droppedCount = 0;
    this.byReason = Object.create(null);
  }

  reset() {
    this._ringHead = 0;
    this._ringCount = 0;
    this.lastEventAt = -Infinity;
    this._hasDropped = false;
    this._dropDx = 0;
    this._dropDy = 0;
    this._dropMag = 0;
    this._dropAt = -Infinity;
    this._dropReason = null;
    this.consecutiveDrops = 0;
  }

  onLockChange(locked, now = 0) {
    this.reset();
    if (locked) {
      this.lockGraceUntil = now + LOCK_GRACE_MS;
      this.sawSmallAfterLock = false;
    } else {
      this.lockGraceUntil = -Infinity;
      this.sawSmallAfterLock = false;
    }
  }

  _result(out, dx, dy, dropped, reason) {
    if (out) {
      out.dx = dx;
      out.dy = dy;
      out.dropped = dropped;
      out.reason = reason;
      return out;
    }
    return { dx, dy, dropped, reason };
  }

  _drop(reason, dx, dy, mag, now, countConsecutive, out) {
    this.droppedCount++;
    this.byReason[reason] = (this.byReason[reason] || 0) + 1;
    this._hasDropped = true;
    this._dropDx = dx;
    this._dropDy = dy;
    this._dropMag = mag;
    this._dropAt = now;
    this._dropReason = reason;
    if (countConsecutive) this.consecutiveDrops++;
    return this._result(out, 0, 0, true, reason);
  }

  _accept(dx, dy, mag, now, out) {
    if (mag > 0) {
      const writeIdx = (this._ringHead + this._ringCount) % RING_SIZE;
      if (this._ringCount === RING_SIZE) {
        this._sampleTimes[this._ringHead] = now;
        this._sampleMags[this._ringHead] = mag;
        this._ringHead = (this._ringHead + 1) % RING_SIZE;
      } else {
        this._sampleTimes[writeIdx] = now;
        this._sampleMags[writeIdx] = mag;
        this._ringCount++;
      }
    }
    this.lastEventAt = now;
    this.consecutiveDrops = 0;
    if (now <= this.lockGraceUntil && mag <= LOCK_GRACE_MAX_PX) {
      this.sawSmallAfterLock = true;
    }
    if (this._hasDropped && now - this._dropAt > MIRROR_WINDOW_MS) {
      this._hasDropped = false;
    }
    return this._result(out, dx, dy, false, null);
  }

  filter(rawDx, rawDy, now = 0, opts = null, out = null) {
    if (!Number.isFinite(rawDx) || !Number.isFinite(rawDy)) {
      return this._result(out, 0, 0, true, 'non_finite');
    }
    const dx = rawDx;
    const dy = rawDy;
    const absX = dx < 0 ? -dx : dx;
    const absY = dy < 0 ? -dy : dy;
    const mag = Math.hypot(dx, dy);
    if (mag === 0) return this._result(out, 0, 0, false, null);

    const viewportWidth = opts ? opts.viewportWidth : 1280;
    const viewportHeight = opts ? opts.viewportHeight : 720;
    const degPerCount = opts ? opts.degPerCount : 0.044;
    const safeDegPerCount = Number.isFinite(degPerCount) && degPerCount > 0 ? degPerCount : 0.044;
    const angleDeg = mag * safeDegPerCount;
    const dt = Number.isFinite(this.lastEventAt) ? (now > this.lastEventAt ? now - this.lastEventAt : 0) : 16;

    // 1. Discard stale cursor-to-center delta emitted immediately after pointer lock engages.
    if (now <= this.lockGraceUntil && mag > LOCK_GRACE_MAX_PX && (!this.sawSmallAfterLock || angleDeg >= 10)) {
      return this._drop('lock_init_warp', dx, dy, mag, now, false, out);
    }

    // 2. Discard paired opposite-sign mirror jump right after a dropped warp spike (+700 then -700).
    if (this._hasDropped && this._dropReason !== 'lock_init_warp' && now - this._dropAt <= MIRROR_WINDOW_MS) {
      const prevMag = this._dropMag;
      const dot = dx * this._dropDx + dy * this._dropDy;
      if (dot < -0.5 * mag * prevMag && mag >= prevMag * 0.5 && mag <= prevMag * 1.5) {
        this.droppedCount++;
        this.byReason.mirror_warp_back = (this.byReason.mirror_warp_back || 0) + 1;
        this._hasDropped = false;
        this.consecutiveDrops = 0;
        return this._result(out, 0, 0, true, 'mirror_warp_back');
      }
    }

    // Prune stale velocity samples from circular buffer without allocations.
    while (this._ringCount > 0 && now - this._sampleTimes[this._ringHead] > RECENT_WINDOW_MS) {
      this._ringHead = (this._ringHead + 1) % RING_SIZE;
      this._ringCount--;
    }

    // 3. Protect ultra-high-DPI / ultra-low-sensitivity players where large raw counts equal tiny angle turns.
    if (angleDeg < 8 && mag < 1600) {
      return this._accept(dx, dy, mag, now, out);
    }

    // 4. Never freeze intentional sustained extreme spinning across consecutive same-direction events.
    if (this._hasDropped && now - this._dropAt > 80) {
      this.consecutiveDrops = 0;
    }
    if (this.consecutiveDrops >= MAX_CONSECUTIVE_DROPS) {
      return this._accept(dx, dy, mag, now, out);
    }

    let recentMax = 0;
    const count = this._ringCount;
    for (let i = 0; i < count; i++) {
      const m = this._sampleMags[(this._ringHead + i) % RING_SIZE];
      if (m > recentMax) recentMax = m;
    }
    const vw = viewportWidth > 320 ? viewportWidth : 1280;
    const vh = viewportHeight > 240 ? viewportHeight : 720;

    // 5. Hard warp spike after a main-thread stall / GC pause / tab hiccup.
    if (Number.isFinite(this.lastEventAt) && dt > STALL_DT_MS && mag >= 280 && angleDeg >= 20) {
      return this._drop('stall_warp', dx, dy, mag, now, true, out);
    }

    // 6. Hard absolute single-event cursor-warp ceiling (unless smoothly ramping near that speed already).
    if ((absX >= 480 || absY >= 480) && angleDeg >= 18 && recentMax < mag * 0.45) {
      return this._drop('hard_warp', dx, dy, mag, now, true, out);
    }

    // 7. Viewport half-width / edge-recenter warp signature (~28%+ of viewport in one isolated event).
    const recenterX = vw * 0.28 > 220 ? vw * 0.28 : 220;
    const recenterY = vh * 0.28 > 170 ? vh * 0.28 : 170;
    if ((absX >= recenterX || absY >= recenterY) && angleDeg >= 12 && recentMax < mag / 4.2) {
      return this._drop('viewport_recenter', dx, dy, mag, now, true, out);
    }

    // 8. General isolated single-event velocity spike during steady mouse movement (macOS / 1000Hz poll bug).
    const isoFloor = recentMax * 5.0 > 180 ? recentMax * 5.0 : 180;
    if (mag >= 180 && angleDeg >= 15 && count >= 2 && dt <= 60 && mag > isoFloor) {
      return this._drop('isolated_spike', dx, dy, mag, now, true, out);
    }

    return this._accept(dx, dy, mag, now, out);
  }
}

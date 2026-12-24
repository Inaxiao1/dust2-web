// Shared timing and activity rules. The room decides when a seat can play.
export function afkLimits(afkKickMs, afkWarnMs) {
  const effectiveAfkKickMs = Number.isFinite(afkKickMs) && afkKickMs > 0 ? Math.floor(afkKickMs) : 0;
  const rawAfkWarnMs =
    afkWarnMs !== null && afkWarnMs !== undefined
      ? Number(afkWarnMs)
      : process.env.DUST2_AFK_WARN_MS !== undefined
        ? Number(process.env.DUST2_AFK_WARN_MS)
        : Math.round(effectiveAfkKickMs * 0.75);
  const effectiveAfkWarnMs =
    effectiveAfkKickMs > 0 &&
    Number.isFinite(rawAfkWarnMs) &&
    rawAfkWarnMs > 0 &&
    rawAfkWarnMs < effectiveAfkKickMs
      ? Math.floor(rawAfkWarnMs)
      : 0;
  return { kickMs: effectiveAfkKickMs, warnMs: effectiveAfkWarnMs };
}

const AFK_AIM_RAD = 0.015; // ~0.86 deg threshold ignores sub-pixel noise while detecting active aiming
export const resetAfkState = (sock, ts) => {
  sock.afkMs = 0;
  sock.afkTickAt = ts;
  sock.afkWarned = false;
};
export const isActiveInputMessage = (sock, msg) => {
  if (!msg || typeof msg !== 'object') return false;
  let active = false;
  if (Math.abs(Number(msg.forward) || 0) > 0.05 || Math.abs(Number(msg.right) || 0) > 0.05) active = true;
  if (
    msg.jump === true ||
    msg.crouch === true ||
    msg.fire === true ||
    msg.fire2 === true ||
    msg.reload === true ||
    msg.interact === true ||
    msg.toggleBurst === true ||
    msg.cancelGrenade === true
  ) {
    active = true;
  }
  if (!active && Array.isArray(msg.moves)) {
    for (let i = 0; i < msg.moves.length; i++) {
      const m = msg.moves[i];
      if (!m) continue;
      if (
        Math.abs(Number(m.forward) || 0) > 0.05 ||
        Math.abs(Number(m.right) || 0) > 0.05 ||
        m.jump === true ||
        m.crouch === true
      ) {
        active = true;
        break;
      }
    }
  }
  const shotId = Number(msg.shotId) || 0;
  if (shotId > 0) {
    if (shotId !== sock.afkLastShotId) active = true;
    sock.afkLastShotId = shotId;
  }
  const jumpId = Number(msg.jumpId) || 0;
  if (jumpId > 0) {
    if (sock.afkLastJumpId !== null && jumpId !== sock.afkLastJumpId) active = true;
    sock.afkLastJumpId = jumpId;
  }
  const reloadId = Number(msg.reloadId) || 0;
  if (reloadId > 0) {
    if (sock.afkLastReloadId !== null && reloadId !== sock.afkLastReloadId) active = true;
    sock.afkLastReloadId = reloadId;
  }
  const slot = Number(msg.slot) || 0;
  if (slot > 0) {
    if (sock.afkLastSlot > 0 && slot !== sock.afkLastSlot) active = true;
    sock.afkLastSlot = slot;
  }
  if (Number.isInteger(msg.zoomLevel)) {
    if (sock.afkLastZoom !== null && msg.zoomLevel !== sock.afkLastZoom) active = true;
    sock.afkLastZoom = msg.zoomLevel;
  }
  const yaw = Number(msg.yaw),
    pitch = Number(msg.pitch);
  if (Number.isFinite(yaw) && Number.isFinite(pitch)) {
    if (sock.afkLastAim) {
      const diff = yaw - sock.afkLastAim.yaw;
      const dy = Math.atan2(Math.sin(diff), Math.cos(diff));
      const dp = pitch - sock.afkLastAim.pitch;
      if (Math.hypot(dy, dp) >= AFK_AIM_RAD) {
        active = true;
        sock.afkLastAim = { yaw, pitch };
      }
    } else {
      sock.afkLastAim = { yaw, pitch };
    }
  }
  return active;
};

export function initAfkState(sock, now) {
  resetAfkState(sock, now);
  sock.afkKicked = false;
  sock.afkLastAim = null;
  sock.afkLastSlot = 0;
  sock.afkLastZoom = null;
  sock.afkLastShotId = 0;
  sock.afkLastJumpId = null;
  sock.afkLastReloadId = null;
}

export function advanceAfk(sock, now, { kickMs, warnMs }, shouldCount, notify) {
  const elapsed = Math.min(5000, Math.max(0, now - (sock.afkTickAt ?? now)));
  sock.afkTickAt = now;
  if (!kickMs || !shouldCount || sock.afkKicked) return false;
  sock.afkMs = (sock.afkMs || 0) + elapsed;
  if (sock.afkMs >= kickMs) {
    sock.afkKicked = true;
    const minutes = Math.max(1, Math.round(kickMs / 60000));
    notify(
      'AFK_KICK',
      kickMs >= 60000 ? `您因挂机超过 ${minutes} 分钟已被移出房间。` : '您因长时间挂机已被移出房间。'
    );
    return true;
  }
  if (!sock.afkWarned && warnMs > 0 && sock.afkMs >= warnMs) {
    sock.afkWarned = true;
    const seconds = Math.max(1, Math.ceil((kickMs - sock.afkMs) / 1000));
    notify('AFK_WARNING', `检测到您已挂机，${seconds} 秒后若无操作将自动移出房间。`);
  }
  return false;
}

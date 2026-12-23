const AUTO_SWITCH_CODES = new Set([
  'ROOM_UNAVAILABLE',
  'ROOM_FULL',
  'ROOM_GONE',
  'SERVER_FULL',
  'SERVER_DRAINING',
  'NODE_DRAINING',
  'NODE_DISABLED',
  'SERVER_BUSY',
]);

const AUTO_SWITCH_MESSAGE_RE = /房间已满|房间已经关闭|对局已结束|已有\s*5\s*名玩家|满载|已达上限|下线维护|节点维护|暂不创建新房间/;

export function parseExcludeRooms(raw) {
  const excluded = new Set();
  if (!raw) return excluded;
  const items = Array.isArray(raw) ? raw : String(raw).split(',');
  for (const item of items) {
    const clean = String(item || '').trim().toUpperCase();
    if (!clean) continue;
    if (/^[A-Z0-9]{4,12}$/.test(clean) || /^DE_[A-Z0-9_]+:[A-Z0-9]{4,12}$/.test(clean)) {
      excluded.add(clean);
    }
  }
  return excluded;
}

/**
 * Rank joinable public rooms for quick-join:
 * 1. Requested mode match first (when mode !== 'any').
 * 2. Active rooms with >=1 human before 0-human lingering rooms.
 * 3. Rooms with comfortable headroom (>=2 free slots) before last-slot (1 free slot) rooms.
 * 4. Fewest humans first (1/10 -> 2/10 -> 3/10 -> ... -> 8/10 -> 9/10) to avoid racing on near-full rooms.
 * 5. Preferred map match, then more free seats, then deterministic id/code.
 */
export function rankQuickJoinCandidates(rooms, {
  mode = 'any',
  preferredMap = '',
  sameMap = false,
  exclude = null,
} = {}) {
  const wantedMode = mode === 'defuse' || mode === 'deathmatch' || mode === 'infection' ? mode : 'any';
  const excludeSet = exclude instanceof Set ? exclude : parseExcludeRooms(exclude);
  const candidates = (Array.isArray(rooms) ? rooms : []).filter((r) => {
    if (!r || r.joinable !== true || r.locked === true || r.phase === 'matchEnded') return false;
    // The tactical modes can substitute for one another. Never cross into a different ruleset.
    if (wantedMode !== 'any' && (wantedMode === 'infection') !== (r.mode === 'infection')) return false;
    const humans = Math.max(0, Number(r.humans) || 0);
    const capacity = Math.max(1, Number(r.capacity) || 10);
    if (humans >= capacity) return false;
    if (sameMap && preferredMap && r.mapId !== preferredMap) return false;
    const code = String(r.code || '').toUpperCase();
    const id = String(r.id || (r.mapId && code ? `${r.mapId}:${code}` : '')).toUpperCase();
    if (excludeSet.size && ((code && excludeSet.has(code)) || (id && excludeSet.has(id)))) return false;
    return true;
  });

  candidates.sort((a, b) => {
    const modeDiff =
      Number(wantedMode !== 'any' && b.mode === wantedMode) -
      Number(wantedMode !== 'any' && a.mode === wantedMode);
    if (modeDiff) return modeDiff;

    const aHumans = Math.max(0, Number(a.humans) || 0);
    const bHumans = Math.max(0, Number(b.humans) || 0);
    const aCap = Math.max(1, Number(a.capacity) || 10);
    const bCap = Math.max(1, Number(b.capacity) || 10);

    // Prefer active rooms with at least 1 human over empty lingering rooms.
    const activeDiff = Number(bHumans > 0) - Number(aHumans > 0);
    if (activeDiff) return activeDiff;

    // Avoid last-slot rooms (e.g. 9/10 or 4/5) whenever rooms with >=2 free slots exist.
    const aSeats = aCap - aHumans;
    const bSeats = bCap - bHumans;
    const lastSlotDiff = Number(aSeats <= 1) - Number(bSeats <= 1);
    if (lastSlotDiff) return lastSlotDiff;

    // Primary policy: join rooms with fewer humans first so concurrent quick-joiners never collide on near-full rooms.
    const humanDiff = aHumans - bHumans;
    if (humanDiff) return humanDiff;

    const prefDiff =
      Number(Boolean(preferredMap) && b.mapId === preferredMap) -
      Number(Boolean(preferredMap) && a.mapId === preferredMap);
    if (prefDiff) return prefDiff;

    const seatsDiff = bSeats - aSeats;
    if (seatsDiff) return seatsDiff;

    return String(a.id || a.code || '').localeCompare(String(b.id || b.code || ''));
  });

  return candidates;
}

export function isAutoSwitchableJoinError(code, message = '') {
  const cleanCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (AUTO_SWITCH_CODES.has(cleanCode)) return true;
  if ((!cleanCode || cleanCode === 'JOIN_FAILED') && AUTO_SWITCH_MESSAGE_RE.test(String(message || ''))) {
    return true;
  }
  return false;
}

export function wsUrlForOrigin(rawOrigin, fallbackSocketUrl) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim() || typeof fallbackSocketUrl !== 'string' || !fallbackSocketUrl) {
    return null;
  }
  try {
    const base = new URL(fallbackSocketUrl);
    const parsed = new URL(rawOrigin.trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    const next = new URL(base.pathname, parsed.origin);
    next.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return next.href;
  } catch {
    return null;
  }
}

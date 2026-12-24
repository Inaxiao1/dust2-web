import { matchModes } from './match-modes.js';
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

// The directory and the client that receives a recommendation must agree
// on which rooms are eligible. The directory additionally requires explicit
// joinable=true, while older recommendations can omit that field.
export function canJoinQuickRoom(room, { mode, registry = matchModes, preferredMap, sameMap, exclude }) {
  if (!room || room.joinable === false || room.full || room.locked || room.phase === 'matchEnded') return false;
  if (!registry.compatible(mode, room.mode)) return false;
  const capacity = Math.max(1, Number(room.capacity) || registry.modes[room.mode]?.capacity || 10);
  if (Number(room.humans) >= capacity) return false;
  if (sameMap && room.mapId !== preferredMap) return false;
  if (!exclude?.size) return true;
  const code = String(room.code || '').trim().toUpperCase();
  const id = String(room.id || (room.mapId && code ? room.mapId + ':' + code : '')).toUpperCase();
  return !exclude.has(code) && !exclude.has(id);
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
  registry = matchModes,
  preferredMap = '',
  sameMap = false,
  exclude = null,
} = {}) {
  const wantedMode = registry.modes[mode] ? mode : 'any';
  const excludeSet = exclude instanceof Set ? exclude : parseExcludeRooms(exclude);
  const criteria = { mode: wantedMode, registry, preferredMap, sameMap, exclude: excludeSet };
  const candidates = (Array.isArray(rooms) ? rooms : []).filter(
    (r) => r?.joinable === true && canJoinQuickRoom(r, criteria)
  );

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

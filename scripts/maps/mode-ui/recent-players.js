/**
 * Recent online match encounter tracker & report metadata (zero-DOM pure ES module).
 * Shared by:
 *   - client/main.js (records human players encountered during online matches)
 *   - scripts/maps/mode-ui/screen.js (renders the homepage "举报最近遇到的玩家" modal)
 *   - server/report-store.js (shares canonical reason codes and note constraints)
 */

export const RECENT_PLAYERS_STORAGE_KEY = 'cs.recent.players.v1';
export const REPORTED_TARGETS_STORAGE_KEY = 'cs.reported.targets.v1';
export const MAX_RECENT_PLAYERS = 40;
export const RECENT_PLAYER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const REPORTED_BADGE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_REPORT_NOTE_LEN = 120;
export const MAX_REPORT_REASONS = 4;

export const REPORT_REASONS = Object.freeze([
  { id: 'aimbot', label: '锁头 / 自瞄', desc: '异常瞬间锁头、准星吸附' },
  { id: 'wallhack', label: '透视 / 穿墙信息', desc: '无视野隔墙预瞄、精准穿烟' },
  { id: 'silent_aim', label: '静默自瞄 / 扭头锁', desc: '视角未对准却命中或瞬间甩头' },
  { id: 'speed_hack', label: '加速 / 异常移动', desc: '移速异常、瞬移或非法操作' },
  { id: 'griefing', label: '恶意挂机 / 消极', desc: '故意挂机、送人头或干扰对局' },
  { id: 'abusive_name', label: '违规昵称 / 骚扰', desc: '恶意广告、辱骂或不雅昵称' },
]);

export const REPORT_REASON_IDS = new Set(REPORT_REASONS.map((r) => r.id));

export function cleanText(raw, maxLen = 64) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function cleanRoomCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

export function cleanMapId(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return /^de_[a-z0-9_]{1,32}$/.test(s) ? s : 'de_dust2';
}

export function cleanHttpOrigin(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'wss:') return 'https://' + u.host;
    if (u.protocol === 'ws:') return 'http://' + u.host;
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
  } catch {}
  return '';
}

export function encounterKey(room, playerId, name = '') {
  const r = cleanRoomCode(room);
  const pid = cleanText(String(playerId || ''), 48);
  if (r && pid) return `${r}|${pid}`;
  const nm = cleanText(String(name || ''), 24);
  return r && nm ? `${r}|nm:${nm}` : '';
}

function getStorage(storageOverride) {
  if (storageOverride) return storageOverride;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function normalizeEncounter(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const room = cleanRoomCode(raw.room);
  const playerId = cleanText(String(raw.playerId || ''), 48);
  const name = cleanText(String(raw.name || ''), 24);
  if (!room || !name) return null;
  const key = encounterKey(room, playerId, name);
  if (!key) return null;
  const lastSeenAt = Number.isFinite(Number(raw.lastSeenAt)) && Number(raw.lastSeenAt) > 0
    ? Math.floor(Number(raw.lastSeenAt))
    : now;
  if (now - lastSeenAt > RECENT_PLAYER_TTL_MS) return null;
  const firstSeenAt = Number.isFinite(Number(raw.firstSeenAt)) && Number(raw.firstSeenAt) > 0
    ? Math.min(lastSeenAt, Math.floor(Number(raw.firstSeenAt)))
    : lastSeenAt;
  const kills = Math.max(0, Math.min(999, Math.floor(Number(raw.kills) || 0)));
  const deaths = Math.max(0, Math.min(999, Math.floor(Number(raw.deaths) || 0)));
  const assists = Math.max(0, Math.min(999, Math.floor(Number(raw.assists) || 0)));
  const headshots = Math.max(0, Math.min(kills, Math.floor(Number(raw.headshots) || 0)));
  const team = raw.team === 'CT' || raw.team === 'T' ? raw.team : '';
  const myTeam = raw.myTeam === 'CT' || raw.myTeam === 'T' ? raw.myTeam : '';
  const mode = ['infection', 'deathmatch'].includes(raw.mode) ? raw.mode : 'defuse';
  return {
    key,
    playerId,
    name,
    room,
    mapId: cleanMapId(raw.mapId),
    mode,
    team,
    myTeam,
    kills,
    deaths,
    assists,
    headshots,
    nodeOrigin: cleanHttpOrigin(raw.nodeOrigin || ''),
    firstSeenAt,
    lastSeenAt,
  };
}

export function readRecentPlayers({ storage = null, now = Date.now() } = {}) {
  const store = getStorage(storage);
  if (!store) return [];
  try {
    const raw = JSON.parse(store.getItem(RECENT_PLAYERS_STORAGE_KEY) || 'null');
    const arr = Array.isArray(raw?.players) ? raw.players : (Array.isArray(raw) ? raw : []);
    const byKey = new Map();
    for (const item of arr) {
      const norm = normalizeEncounter(item, now);
      if (!norm) continue;
      const prev = byKey.get(norm.key);
      if (!prev || norm.lastSeenAt >= prev.lastSeenAt) {
        byKey.set(norm.key, norm);
      }
    }
    return [...byKey.values()]
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .slice(0, MAX_RECENT_PLAYERS);
  } catch {
    return [];
  }
}

function writeRecentPlayers(list, { storage = null, now = Date.now() } = {}) {
  const store = getStorage(storage);
  if (!store) return list;
  try {
    store.setItem(RECENT_PLAYERS_STORAGE_KEY, JSON.stringify({
      version: 1,
      updatedAt: now,
      players: list.slice(0, MAX_RECENT_PLAYERS),
    }));
  } catch {}
  return list;
}

/**
 * Record all human players (excluding bots and self) seen in an online room snapshot.
 */
export function recordRecentMatchPlayers({
  players = [],
  selfId = '',
  room = '',
  mapId = 'de_dust2',
  mode = 'defuse',
  nodeOrigin = '',
  now = Date.now(),
  storage = null,
} = {}) {
  const cleanRoom = cleanRoomCode(room);
  if (!cleanRoom || !Array.isArray(players) || players.length === 0) return [];
  const cleanOrigin = cleanHttpOrigin(nodeOrigin);
  const cleanMap = cleanMapId(mapId);
  const cleanMode = ['infection', 'deathmatch'].includes(mode) ? mode : 'defuse';

  const me = players.find((p) => p && p.id === selfId);
  const myTeam = me && (me.team === 'CT' || me.team === 'T') ? me.team : '';

  const existing = readRecentPlayers({ storage, now });
  const byKey = new Map(existing.map((e) => [e.key, e]));
  let dirty = false;

  for (const p of players) {
    if (!p || p.bot === true || !p.id || p.id === selfId) continue;
    const name = cleanText(String(p.name || ''), 24);
    if (!name) continue;
    const key = encounterKey(cleanRoom, p.id, name);
    if (!key) continue;
    const kills = Math.max(0, Math.min(999, Math.floor(Number(p.kills) || 0)));
    const deaths = Math.max(0, Math.min(999, Math.floor(Number(p.deaths) || 0)));
    const assists = Math.max(0, Math.min(999, Math.floor(Number(p.assists) || 0)));
    const headshots = Math.max(0, Math.min(kills, Math.floor(Number(p.headshots) || 0)));
    const team = p.team === 'CT' || p.team === 'T' ? p.team : '';
    const prev = byKey.get(key);
    const next = {
      key,
      playerId: cleanText(String(p.id), 48),
      name,
      room: cleanRoom,
      mapId: cleanMap,
      mode: cleanMode,
      team: team || prev?.team || '',
      myTeam: myTeam || prev?.myTeam || '',
      kills: Math.max(kills, prev?.kills || 0),
      deaths: Math.max(deaths, prev?.deaths || 0),
      assists: Math.max(assists, prev?.assists || 0),
      headshots: Math.max(headshots, prev?.headshots || 0),
      nodeOrigin: cleanOrigin || prev?.nodeOrigin || '',
      firstSeenAt: prev ? Math.min(prev.firstSeenAt, now) : now,
      lastSeenAt: Math.max(prev?.lastSeenAt || 0, now),
    };
    byKey.set(key, next);
    dirty = true;
  }

  if (!dirty) return existing;
  const sorted = [...byKey.values()]
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .slice(0, MAX_RECENT_PLAYERS);
  return writeRecentPlayers(sorted, { storage, now });
}

export function readReportedTargets({ storage = null, now = Date.now() } = {}) {
  const store = getStorage(storage);
  if (!store) return {};
  try {
    const raw = JSON.parse(store.getItem(REPORTED_TARGETS_STORAGE_KEY) || '{}');
    if (!raw || typeof raw !== 'object') return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      const at = Number(v?.at || v);
      if (!Number.isFinite(at) || now - at > REPORTED_BADGE_TTL_MS) continue;
      out[k] = typeof v === 'object' && v ? { at, reportId: String(v.reportId || '') } : { at, reportId: '' };
    }
    return out;
  } catch {
    return {};
  }
}

export function markTargetReported(key, reportId = '', { storage = null, now = Date.now() } = {}) {
  if (!key) return {};
  const map = readReportedTargets({ storage, now });
  map[key] = { at: now, reportId: String(reportId || '').slice(0, 32) };
  const store = getStorage(storage);
  if (store) {
    try { store.setItem(REPORTED_TARGETS_STORAGE_KEY, JSON.stringify(map)); } catch {}
  }
  return map;
}

export function formatRelativeEncounterTime(ts, now = Date.now()) {
  const diffSec = Math.max(0, Math.floor((now - Number(ts || 0)) / 1000));
  if (diffSec < 60) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function formatCombatSummary(entry) {
  const kills = Math.max(0, Number(entry?.kills) || 0);
  const deaths = Math.max(0, Number(entry?.deaths) || 0);
  const assists = Math.max(0, Number(entry?.assists) || 0);
  const headshots = Math.max(0, Math.min(kills, Number(entry?.headshots) || 0));
  const kd = deaths > 0 ? Math.round((kills / deaths) * 10) / 10 : kills;
  const hsPct = kills > 0 ? Math.round((headshots / kills) * 100) : 0;
  return { kills, deaths, assists, headshots, kd, hsPct };
}

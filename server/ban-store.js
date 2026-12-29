/**
 * Persistent, cluster-mergeable anti-cheat ban store (pure Node, server-only).
 *
 * Design invariants:
 * - Minimum default ban duration is 7 days (escalates 7d -> 30d -> 90d on repeat offenses).
 * - All bans (both authenticated `toid_*` and anonymous `GUEST-*`) ban BOTH UID and deterministic
 *   cluster IP hash by default (unless `banIp: false` is explicitly passed) so switching accounts or
 *   clearing localStorage cannot evade a ban across maps or nodes.
 * - Protected loopback / RFC1918 / cluster-relay IPs are NEVER hashable or bannable.
 * - CRDT-style `mergeSnapshot` with revocation tombstones lets all 6 gateways & workers stay
 *   convergent via existing 2.5s peer heartbeats with zero extra hot-path cost.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_BAN_DAYS = 7;
export const DEFAULT_BAN_MS = DEFAULT_BAN_DAYS * DAY_MS;
const SECOND_OFFENSE_BAN_MS = 30 * DAY_MS;
const THIRD_OFFENSE_BAN_MS = 90 * DAY_MS;
const REVOCATION_TTL_MS = 14 * DAY_MS;
const OFFENSE_HISTORY_TTL_MS = 180 * DAY_MS;
// Default fallback salt preserves cross-node compatibility; override via PERF_CLUSTER_BAN_SALT in production.
const DEFAULT_CLUSTER_BAN_SALT = 'cs2-web-cluster-ban-salt-v1';

// Built-in loopback / unspecified addresses that must NEVER be IP-banned.
// Cluster node and relay public IPs are injected at runtime via PERF_PROTECTED_IPS
// or cluster-config.json (`protectedInfraIps` and IP-based node origins) via setProtectedInfraIps().
const BUILTIN_PROTECTED_IPS = new Set([
  '127.0.0.1',
  '::1',
  '0.0.0.0',
]);

let runtimeProtectedInfraIps = new Set();
let cachedEnvProtectedRaw = null;
let cachedEnvProtectedSet = new Set();

export function normalizeRawIp(raw) {
  if (typeof raw !== 'string') return '';
  const first = raw.split(',')[0].trim().replace(/^::ffff:/i, '');
  if (!first || first.length > 64) return '';
  return first;
}

export function parseProtectedIps(raw) {
  const items = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/[\s,;]+/) : []);
  const out = new Set();
  for (const item of items) {
    const ip = normalizeRawIp(String(item || '').replace(/^\[|\]$/g, ''));
    if (ip && (ip.includes('.') || ip.includes(':'))) out.add(ip);
  }
  return out;
}

function getEnvProtectedIps() {
  const raw = typeof process.env.PERF_PROTECTED_IPS === 'string' ? process.env.PERF_PROTECTED_IPS : '';
  if (raw !== cachedEnvProtectedRaw) {
    cachedEnvProtectedRaw = raw;
    cachedEnvProtectedSet = parseProtectedIps(raw);
  }
  return cachedEnvProtectedSet;
}

export function setProtectedInfraIps(ips) {
  runtimeProtectedInfraIps = parseProtectedIps(ips);
  return [...runtimeProtectedInfraIps];
}

export function getProtectedInfraIps() {
  return [...new Set([...runtimeProtectedInfraIps, ...getEnvProtectedIps()])];
}

export function isProtectedIp(ip, extraProtectedIps = null) {
  if (!ip) return true;
  if (BUILTIN_PROTECTED_IPS.has(ip)) return true;
  if (runtimeProtectedInfraIps.has(ip) || getEnvProtectedIps().has(ip)) return true;
  if (extraProtectedIps) {
    const extraSet = extraProtectedIps instanceof Set ? extraProtectedIps : parseProtectedIps(extraProtectedIps);
    if (extraSet.has(ip)) return true;
  }
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('127.') || ip.startsWith('169.254.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (ip === 'localhost' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
  return false;
}

export function isGuestUid(uid) {
  if (typeof uid !== 'string') return true;
  const clean = uid.trim();
  if (!clean || clean === 'anon') return true;
  return /^GUEST-/i.test(clean);
}

export function cleanUid(uid) {
  if (typeof uid !== 'string') return '';
  const s = uid.trim().slice(0, 128);
  if (!s || s === 'anon') return '';
  return s;
}

export function resolveClusterBanSalt(overrideSalt = '') {
  return String(overrideSalt || process.env.PERF_CLUSTER_BAN_SALT || DEFAULT_CLUSTER_BAN_SALT);
}

export function computeClusterSyncToken(salt = '') {
  return createHash('sha256').update('cs2-ban-sync-token:' + resolveClusterBanSalt(salt)).digest('hex').slice(0, 32);
}

export function clusterIpHash(rawIp, salt = '', extraProtectedIps = null) {
  if (typeof rawIp === 'string' && /^[a-f0-9]{20}$/.test(rawIp.trim())) {
    return rawIp.trim();
  }
  const ip = normalizeRawIp(rawIp);
  if (!ip || isProtectedIp(ip, extraProtectedIps)) return '';
  // Reject non-IP tokens (e.g. 12-char telemetry IP hashes) so protected relay/node IPs
  // that hashed to '' at the gateway can never be re-hashed into a bannable IP key.
  if (!ip.includes('.') && !ip.includes(':')) return '';
  return createHash('sha256').update(resolveClusterBanSalt(salt) + ':' + ip).digest('hex').slice(0, 20);
}

export function formatBanRemaining(remainingSec) {
  const sec = Math.max(60, Math.ceil(Number(remainingSec) || 60));
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.max(1, Math.ceil((sec % 3600) / 60));
  if (days >= 1) return hours > 0 ? `约 ${days} 天 ${hours} 小时` : `约 ${days} 天`;
  if (hours >= 1) return mins > 0 && mins < 60 ? `约 ${hours} 小时 ${mins} 分钟` : `约 ${hours} 小时`;
  return `约 ${mins} 分钟`;
}

function durationForOffense(offenses, baseBanMs) {
  if (offenses >= 3) return Math.max(baseBanMs * 12, THIRD_OFFENSE_BAN_MS);
  if (offenses === 2) return Math.max(baseBanMs * 4, SECOND_OFFENSE_BAN_MS);
  return baseBanMs;
}

function normalizeRecord(raw, now) {
  if (!raw || typeof raw !== 'object') return null;
  const until = Number(raw.until);
  if (!Number.isFinite(until) || until <= now) return null;
  const issuedAt = Number.isFinite(Number(raw.issuedAt)) && Number(raw.issuedAt) > 0
    ? Math.floor(Number(raw.issuedAt))
    : now;
  const offenses = Math.max(1, Math.min(99, Math.floor(Number(raw.offenses) || 1)));
  return {
    until: Math.floor(until),
    issuedAt,
    reason: String(raw.reason || 'ANTICHEAT').slice(0, 48),
    node: String(raw.node || '').slice(0, 32),
    offenses,
    ...(typeof raw.nm === 'string' && raw.nm ? { nm: raw.nm.slice(0, 24) } : {}),
    ...(typeof raw.uid === 'string' && raw.uid ? { uid: raw.uid.slice(0, 128) } : {}),
  };
}

export function createBanStore({
  filePath = process.env.PERF_AC_BAN_FILE || '',
  persist = true,
  nodeId = process.env.PERF_NODE_ID || 'local',
  salt = '',
  protectedIps = null,
  banDurationMs = Number(process.env.PERF_AC_BAN_MS) || (Number(process.env.PERF_AC_BAN_DAYS) > 0 ? Number(process.env.PERF_AC_BAN_DAYS) * DAY_MS : DEFAULT_BAN_MS),
  pollMs = 0,
  onChange = null,
} = {}) {
  const resolvedPath = typeof filePath === 'string' && filePath.trim() ? path.resolve(filePath.trim()) : '';
  const canPersist = Boolean(resolvedPath && persist);
  const resolvedSalt = resolveClusterBanSalt(salt);
  const extraProtectedSet = protectedIps ? parseProtectedIps(protectedIps) : null;
  const syncToken = computeClusterSyncToken(resolvedSalt);
  const baseBanMs = Math.max(60_000, Number(banDurationMs) || DEFAULT_BAN_MS);

  const uids = new Map();        // uid -> record
  const ips = new Map();         // clusterIpHash -> record
  const revocations = new Map(); // 'uid:...' | 'ip:...' -> revokedAt ms
  const offenseHistory = new Map(); // 'uid:...' | 'ip:...' -> { count, lastAt }

  let version = 0;
  let updatedAt = 0;
  let mtimeMs = 0;
  let digest = '0';
  let persistTimer = null;

  function recomputeDigest() {
    const h = createHash('sha1');
    for (const k of [...uids.keys()].sort()) {
      const r = uids.get(k);
      h.update(`u:${k}:${r.until}:${r.issuedAt};`);
    }
    for (const k of [...ips.keys()].sort()) {
      const r = ips.get(k);
      h.update(`i:${k}:${r.until}:${r.issuedAt};`);
    }
    for (const k of [...revocations.keys()].sort()) {
      h.update(`r:${k}:${revocations.get(k)};`);
    }
    digest = h.digest('hex').slice(0, 16);
  }

  function prune(now = Date.now()) {
    let changed = false;
    for (const [k, rec] of uids) {
      if (rec.until <= now) { uids.delete(k); changed = true; }
    }
    for (const [k, rec] of ips) {
      if (rec.until <= now) { ips.delete(k); changed = true; }
    }
    for (const [k, at] of revocations) {
      if (now - at > REVOCATION_TTL_MS) { revocations.delete(k); changed = true; }
    }
    for (const [k, hist] of offenseHistory) {
      if (now - hist.lastAt > OFFENSE_HISTORY_TTL_MS) offenseHistory.delete(k);
    }
    if (changed) recomputeDigest();
    return changed;
  }

  function serializeForDisk() {
    return {
      schemaVersion: 1,
      version,
      updatedAt,
      uids: Object.fromEntries(uids),
      ips: Object.fromEntries(ips),
      revocations: Object.fromEntries(revocations),
      offenseHistory: Object.fromEntries(offenseHistory),
    };
  }

  function persistNow() {
    if (!canPersist) return false;
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    try {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
      const tmp = `${resolvedPath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(serializeForDisk(), null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, resolvedPath);
      try { mtimeMs = fs.statSync(resolvedPath).mtimeMs; } catch {}
      return true;
    } catch {
      return false;
    }
  }

  function schedulePersist() {
    if (!canPersist || persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistNow();
    }, 250);
    persistTimer.unref?.();
  }

  function mergeSnapshot(raw, now = Date.now(), { fromDisk = false } = {}) {
    if (!raw || typeof raw !== 'object') return false;
    let changed = false;

    // 1. Merge revocations (max timestamp wins).
    const rawRev = raw.revocations && typeof raw.revocations === 'object' ? raw.revocations : {};
    for (const [k, ts] of Object.entries(rawRev)) {
      const t = Number(ts);
      if (!Number.isFinite(t) || now - t > REVOCATION_TTL_MS) continue;
      if (t > (revocations.get(k) || 0)) {
        revocations.set(k, Math.floor(t));
        changed = true;
      }
    }

    // 2. Apply any newer revocations to local entries.
    for (const [u, rec] of uids) {
      const revAt = revocations.get('uid:' + u) || 0;
      if (revAt >= rec.issuedAt) { uids.delete(u); changed = true; }
    }
    for (const [ip, rec] of ips) {
      const revAt = revocations.get('ip:' + ip) || 0;
      if (revAt >= rec.issuedAt) { ips.delete(ip); changed = true; }
    }

    // 3. Merge offense history (max count/lastAt).
    const rawHist = raw.offenseHistory && typeof raw.offenseHistory === 'object' ? raw.offenseHistory : {};
    for (const [k, h] of Object.entries(rawHist)) {
      if (!h || typeof h !== 'object') continue;
      const count = Math.max(1, Math.min(99, Math.floor(Number(h.count) || 1)));
      const lastAt = Math.floor(Number(h.lastAt) || now);
      if (now - lastAt > OFFENSE_HISTORY_TTL_MS) continue;
      const cur = offenseHistory.get(k);
      if (!cur || count > cur.count || lastAt > cur.lastAt) {
        offenseHistory.set(k, { count: Math.max(cur?.count || 0, count), lastAt: Math.max(cur?.lastAt || 0, lastAt) });
      }
    }

    // 4. Merge UID & IP bans (keep later `until` / higher `offenses` unless revoked).
    const mergeMap = (srcObj, targetMap, prefix) => {
      if (!srcObj || typeof srcObj !== 'object') return;
      for (const [key, val] of Object.entries(srcObj)) {
        const cleanKey = prefix === 'uid:' ? cleanUid(key) : (/^[a-f0-9]{20}$/.test(key) ? key : '');
        if (!cleanKey) continue;
        const rec = normalizeRecord(val, now);
        if (!rec) continue;
        const revAt = revocations.get(prefix + cleanKey) || 0;
        if (revAt >= rec.issuedAt) continue;
        const cur = targetMap.get(cleanKey);
        if (!cur || rec.until > cur.until || rec.offenses > cur.offenses || rec.issuedAt > cur.issuedAt) {
          targetMap.set(cleanKey, {
            ...rec,
            until: Math.max(cur?.until || 0, rec.until),
            offenses: Math.max(cur?.offenses || 0, rec.offenses),
            issuedAt: Math.max(cur?.issuedAt || 0, rec.issuedAt),
          });
          changed = true;
        }
      }
    };

    mergeMap(raw.uids, uids, 'uid:');
    mergeMap(raw.ips, ips, 'ip:');
    prune(now);

    if (changed) {
      version = Math.max(version + 1, Number(raw.version) || 0);
      updatedAt = now;
      recomputeDigest();
      if (!fromDisk) schedulePersist();
      try { onChange?.(exportForPeer(now)); } catch {}
    }
    return changed;
  }

  function loadFromDisk(force = false) {
    if (!resolvedPath) return false;
    let stat;
    try { stat = fs.statSync(resolvedPath); } catch { return false; }
    if (!force && stat.mtimeMs === mtimeMs) return false;
    try {
      const parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
      mtimeMs = stat.mtimeMs;
      return mergeSnapshot(parsed, Date.now(), { fromDisk: true });
    } catch {
      return false;
    }
  }

  function hashIp(rawIp) {
    return clusterIpHash(rawIp, resolvedSalt, extraProtectedSet);
  }

  function checkBan({ uid = null, ipHash = null, rawIp = null, now = Date.now() } = {}) {
    prune(now);
    const u = cleanUid(uid);
    if (u) {
      const rec = uids.get(u);
      if (rec && rec.until > now) {
        return { banned: true, by: 'uid', key: u, reason: rec.reason, offenses: rec.offenses, until: rec.until, remainingSec: Math.ceil((rec.until - now) / 1000) };
      }
    }
    const ih = (typeof ipHash === 'string' && /^[a-f0-9]{20}$/.test(ipHash.trim()))
      ? ipHash.trim()
      : (rawIp ? hashIp(rawIp) : '');
    if (ih) {
      const rec = ips.get(ih);
      if (rec && rec.until > now) {
        return { banned: true, by: 'ip', key: ih, reason: rec.reason, offenses: rec.offenses, until: rec.until, remainingSec: Math.ceil((rec.until - now) / 1000) };
      }
    }
    return { banned: false };
  }

  function recordBan({
    uid = null,
    ipHash = null,
    rawIp = null,
    reason = 'ANTICHEAT',
    durationMs = null,
    days = null,
    node = nodeId,
    nm = '',
    banIp = null,
    now = Date.now(),
    immediatePersist = false,
  } = {}) {
    prune(now);
    const u = cleanUid(uid);
    const ih = (typeof ipHash === 'string' && /^[a-f0-9]{20}$/.test(ipHash.trim()))
      ? ipHash.trim()
      : (rawIp ? hashIp(rawIp) : '');
    const shouldBanIp = banIp !== false;

    if (!u && (!shouldBanIp || !ih)) {
      return { changed: false, version, uidRecord: null, ipRecord: null };
    }

    const explicitMs = Number.isFinite(Number(days)) && Number(days) > 0
      ? Math.floor(Number(days) * DAY_MS)
      : (Number.isFinite(Number(durationMs)) && Number(durationMs) > 0 ? Math.floor(Number(durationMs)) : null);

    // Track repeat offenses cleanly (only increment if previous ban wasn't issued within last 5 minutes).
    const nextOffensesFor = (histKey) => {
      const prev = offenseHistory.get(histKey);
      if (!prev) {
        offenseHistory.set(histKey, { count: 1, lastAt: now });
        return 1;
      }
      const nextCount = (now - prev.lastAt > 5 * 60_000) ? Math.min(99, prev.count + 1) : prev.count;
      offenseHistory.set(histKey, { count: nextCount, lastAt: now });
      return nextCount;
    };

    let uidRecord = null;
    let ipRecord = null;

    if (u) {
      const offenses = nextOffensesFor('uid:' + u);
      const effMs = explicitMs ?? durationForOffense(offenses, baseBanMs);
      const cur = uids.get(u);
      uidRecord = {
        until: Math.max(cur?.until || 0, now + effMs),
        issuedAt: now,
        reason: String(reason || 'ANTICHEAT').slice(0, 48),
        node: String(node || nodeId).slice(0, 32),
        offenses: Math.max(cur?.offenses || 0, offenses),
        ...(nm ? { nm: String(nm).slice(0, 24) } : {}),
      };
      uids.set(u, uidRecord);
      revocations.delete('uid:' + u);
    }

    if (shouldBanIp && ih) {
      const offenses = nextOffensesFor('ip:' + ih);
      const effMs = explicitMs ?? durationForOffense(offenses, baseBanMs);
      const cur = ips.get(ih);
      ipRecord = {
        until: Math.max(cur?.until || 0, now + effMs),
        issuedAt: now,
        reason: String(reason || 'ANTICHEAT').slice(0, 48),
        node: String(node || nodeId).slice(0, 32),
        offenses: Math.max(cur?.offenses || 0, offenses),
        ...(u ? { uid: u } : {}),
      };
      ips.set(ih, ipRecord);
      revocations.delete('ip:' + ih);
    }

    version++;
    updatedAt = now;
    recomputeDigest();
    if (immediatePersist) persistNow();
    else schedulePersist();
    try { onChange?.(exportForPeer(now)); } catch {}
    return { changed: true, version, uidRecord, ipRecord };
  }

  function revoke({ uid = null, ipHash = null, rawIp = null, now = Date.now(), immediatePersist = true } = {}) {
    prune(now);
    let removed = false;
    const u = cleanUid(uid);
    if (u) {
      if (uids.delete(u)) removed = true;
      revocations.set('uid:' + u, now);
    }
    const ih = (typeof ipHash === 'string' && /^[a-f0-9]{20}$/.test(ipHash.trim()))
      ? ipHash.trim()
      : (rawIp ? hashIp(rawIp) : '');
    if (ih) {
      if (ips.delete(ih)) removed = true;
      revocations.set('ip:' + ih, now);
    }
    if (u || ih) {
      version++;
      updatedAt = now;
      recomputeDigest();
      if (immediatePersist) persistNow();
      else schedulePersist();
      try { onChange?.(exportForPeer(now)); } catch {}
    }
    return { removed, version };
  }

  function exportForPeer(now = Date.now()) {
    prune(now);
    const compactUids = {};
    for (const [k, r] of uids) {
      compactUids[k] = { until: r.until, issuedAt: r.issuedAt, reason: r.reason, node: r.node, offenses: r.offenses };
    }
    const compactIps = {};
    for (const [k, r] of ips) {
      compactIps[k] = { until: r.until, issuedAt: r.issuedAt, reason: r.reason, node: r.node, offenses: r.offenses };
    }
    return {
      schemaVersion: 1,
      version,
      updatedAt,
      digest,
      uids: compactUids,
      ips: compactIps,
      revocations: Object.fromEntries(revocations),
    };
  }

  function inspect(now = Date.now()) {
    prune(now);
    return {
      meta: meta(now),
      uids: Object.fromEntries(uids),
      ips: Object.fromEntries(ips),
      revocations: Object.fromEntries(revocations),
    };
  }

  function meta(now = Date.now()) {
    prune(now);
    return {
      filePath: resolvedPath || null,
      version,
      updatedAt,
      digest,
      activeUidBans: uids.size,
      activeIpBans: ips.size,
      totalActive: uids.size + ips.size,
      defaultBanDays: Math.round(baseBanMs / DAY_MS * 10) / 10,
    };
  }

  if (resolvedPath) loadFromDisk(true);
  const pollTimer = resolvedPath && pollMs > 0 ? setInterval(() => { loadFromDisk(false); }, pollMs) : null;
  pollTimer?.unref?.();

  return {
    syncToken,
    baseBanMs,
    hashIp,
    checkBan,
    recordBan,
    revoke,
    mergeSnapshot,
    exportForPeer,
    inspect,
    meta,
    loadFromDisk,
    persistNow,
    close: () => {
      if (pollTimer) clearInterval(pollTimer);
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; persistNow(); }
    },
  };
}

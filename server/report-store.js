/**
 * Persistent, anti-abuse player report store with server-side private identity resolution.
 *
 * Security & privacy invariants:
 * - Clients never see other players' private UIDs or IP hashes; they report by `(room, playerId, name)`.
 * - Server resolves `(room, playerId)` / `(room, name)` against its in-memory encounter index
 *   populated from worker join/session/anti-cheat telemetry, attaching real `targetUid`,
 *   `targetIpHash`, `targetBanIpHash`, and server-observed anti-cheat rules privately for ops review.
 * - Reports NEVER trigger blind auto-bans (prevents squad mass-report griefing).
 * - Deduplicated (1 report per reporter->target per 24h) and rate-limited (6 per 10min per reporter).
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  REPORT_REASON_IDS,
  MAX_REPORT_NOTE_LEN,
  MAX_REPORT_REASONS,
  cleanText,
  cleanRoomCode,
  cleanMapId,
} from '../scripts/maps/mode-ui/recent-players.js';

const MAX_STORED_REPORTS = 2000;
const REPORT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const ENCOUNTER_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENCOUNTERS = 4000;
const DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const CHEAT_REPORT_REASONS = new Set(['aimbot', 'wallhack', 'silent_aim', 'speed_hack']);
const MAX_REPORTS_PER_WINDOW = 6;

function cleanUid(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim().slice(0, 128);
  return s && s !== 'anon' ? s : '';
}

function cleanHash(raw, len = 24) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim().toLowerCase();
  return /^[a-f0-9]{12,24}$/.test(s) ? s.slice(0, len) : '';
}

function sanitizeReasons(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const code = String(item || '').trim().toLowerCase();
    if (REPORT_REASON_IDS.has(code) && !out.includes(code)) {
      out.push(code);
      if (out.length >= MAX_REPORT_REASONS) break;
    }
  }
  return out;
}

function sanitizeStats(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kills = Math.max(0, Math.min(999, Math.floor(Number(raw.kills) || 0)));
  const deaths = Math.max(0, Math.min(999, Math.floor(Number(raw.deaths) || 0)));
  const assists = Math.max(0, Math.min(999, Math.floor(Number(raw.assists) || 0)));
  const headshots = Math.max(0, Math.min(kills, Math.floor(Number(raw.headshots) || 0)));
  return {
    kills,
    deaths,
    assists,
    headshots,
    kd: deaths > 0 ? Math.round((kills / deaths) * 10) / 10 : kills,
    hsPct: kills > 0 ? Math.round((headshots / kills) * 100) : 0,
  };
}

export function reportsForModeration(reports, now = Date.now()) {
  return reports.filter((r) => r?.status === 'open' && Number(r.createdAt) >= now - REPORT_RETENTION_MS
    && r.reasons?.some((reason) => CHEAT_REPORT_REASONS.has(reason))).map((r) => ({
      id: r.id,
      at: r.createdAt,
      room: r.room,
      map: r.mapId,
      reasons: r.reasons || [],
      note: r.note || '',
      uid: r.target?.uid || '',
      name: r.target?.name || '',
      clientStats: r.target?.clientStats || null,
      serverStats: r.target?.serverStats || null,
      rules: r.target?.acRules || [],
    }));
}

export function createReportStore({
  filePath = process.env.PERF_REPORT_FILE || '',
  persist = true,
  nodeId = process.env.PERF_NODE_ID || 'local',
  onReport = null,
} = {}) {
  const resolvedPath = typeof filePath === 'string' && filePath.trim() ? path.resolve(filePath.trim()) : '';
  const canPersist = Boolean(resolvedPath && persist);

  let reports = [];
  let persistTimer = null;

  // Encounter index:
  //   byRoomPid:  `${room}|${playerId}` -> encounter record
  //   byRoomName: `${room}|${nameLower}` -> encounter record
  const byRoomPid = new Map();
  const byRoomName = new Map();
  // Anti-abuse rate tracking: reporterKey -> array of timestamps in RATE_WINDOW_MS
  const rateBuckets = new Map();

  function pruneEncounters(now = Date.now()) {
    for (const [k, rec] of byRoomPid) {
      if (now - rec.seenAt > ENCOUNTER_TTL_MS) byRoomPid.delete(k);
    }
    for (const [k, rec] of byRoomName) {
      if (now - rec.seenAt > ENCOUNTER_TTL_MS) byRoomName.delete(k);
    }
    if (byRoomPid.size > MAX_ENCOUNTERS) {
      const overflow = byRoomPid.size - MAX_ENCOUNTERS;
      let i = 0;
      for (const k of byRoomPid.keys()) {
        byRoomPid.delete(k);
        if (++i >= overflow) break;
      }
    }
    if (byRoomName.size > MAX_ENCOUNTERS) {
      const overflow = byRoomName.size - MAX_ENCOUNTERS;
      let i = 0;
      for (const k of byRoomName.keys()) {
        byRoomName.delete(k);
        if (++i >= overflow) break;
      }
    }
  }

  function pruneReports(now = Date.now()) {
    const cutoff = now - REPORT_RETENTION_MS;
    if (reports.length > 0) {
      reports = reports.filter((r) => r && Number(r.createdAt) >= cutoff);
      if (reports.length > MAX_STORED_REPORTS) {
        reports = reports.slice(-MAX_STORED_REPORTS);
      }
    }
    for (const [k, times] of rateBuckets) {
      const fresh = times.filter((t) => now - t <= RATE_WINDOW_MS);
      if (fresh.length) rateBuckets.set(k, fresh);
      else rateBuckets.delete(k);
    }
  }

  function persistNow() {
    if (!canPersist) return false;
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    try {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
      const tmp = `${resolvedPath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify({
        schemaVersion: 1,
        updatedAt: Date.now(),
        reports,
      }, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, resolvedPath);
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
    }, 300);
    persistTimer.unref?.();
  }

  function loadFromDisk() {
    if (!canPersist) return false;
    try {
      const parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
      const list = Array.isArray(parsed?.reports) ? parsed.reports : [];
      reports = list.filter((r) => r && typeof r === 'object' && typeof r.id === 'string').slice(-MAX_STORED_REPORTS);
      pruneReports(Date.now());
      return true;
    } catch {
      return false;
    }
  }

  function indexSession({
    room = '',
    playerId = '',
    uid = '',
    ipHash = '',
    banIpHash = '',
    name = '',
    mapId = '',
    mode = '',
    kills = null,
    deaths = null,
    headshots = null,
    acRule = '',
    now = Date.now(),
  } = {}) {
    const r = cleanRoomCode(room);
    if (!r) return;
    const pid = cleanText(String(playerId || ''), 48);
    const nm = cleanText(String(name || ''), 24);
    const u = cleanUid(uid);
    const iph = cleanHash(ipHash, 16);
    const biph = cleanHash(banIpHash, 24);
    if (!pid && !nm) return;

    const pidKey = pid ? `${r}|${pid}` : '';
    const nameKey = nm ? `${r}|${nm.toLowerCase()}` : '';
    const byPid = pidKey ? byRoomPid.get(pidKey) : null;
    const byName = nameKey ? byRoomName.get(nameKey) : null;
    const sameNamePlayer = byName
      && (!pid || !byName.playerId || pid === byName.playerId)
      && (!u || !byName.uid || u === byName.uid);
    let matchedByUid = null;
    if (!byPid && !sameNamePlayer && u) {
      for (const entry of byRoomPid.values()) {
        if (entry.room === r && entry.uid === u && (!matchedByUid || entry.seenAt > matchedByUid.seenAt)) {
          matchedByUid = entry;
        }
      }
    }
    const existing = byPid || (sameNamePlayer ? byName : matchedByUid);
    const acRules = new Set(Array.isArray(existing?.acRules) ? existing.acRules : []);
    if (acRule) acRules.add(String(acRule).slice(0, 48));

    const rec = {
      room: r,
      playerId: pid || existing?.playerId || '',
      uid: u || existing?.uid || '',
      ipHash: iph || existing?.ipHash || '',
      banIpHash: biph || existing?.banIpHash || '',
      name: nm || existing?.name || '',
      mapId: mapId ? cleanMapId(mapId) : (existing?.mapId || 'de_dust2'),
      mode: ['infection', 'deathmatch', 'defuse'].includes(mode) ? mode : (existing?.mode || 'defuse'),
      kills: kills != null && Number.isFinite(Number(kills)) ? Math.max(Number(kills), existing?.kills || 0) : (existing?.kills ?? null),
      deaths: deaths != null && Number.isFinite(Number(deaths)) ? Math.max(Number(deaths), existing?.deaths || 0) : (existing?.deaths ?? null),
      headshots: headshots != null && Number.isFinite(Number(headshots)) ? Math.max(Number(headshots), existing?.headshots || 0) : (existing?.headshots ?? null),
      acRules: [...acRules].slice(0, 12),
      seenAt: now,
    };

    const resolvedPidKey = rec.playerId ? `${r}|${rec.playerId}` : '';
    if (resolvedPidKey) {
      byRoomPid.delete(resolvedPidKey);
      byRoomPid.set(resolvedPidKey, rec);
    }
    if (nameKey) {
      byRoomName.delete(nameKey);
      byRoomName.set(nameKey, rec);
    }
    if (byRoomPid.size > MAX_ENCOUNTERS + 200 || byRoomName.size > MAX_ENCOUNTERS + 200) {
      pruneEncounters(now);
    }
  }

  function indexTelemetryEvent(ev, now = Date.now()) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.k === 'enc') {
      indexSession({
        room: ev.r,
        playerId: ev.pid,
        uid: ev.uid,
        ipHash: ev.iph,
        banIpHash: ev.biph,
        name: ev.nm,
        mapId: ev.m,
        mode: ev.md,
        now,
      });
    } else if (ev.k === 'sess') {
      indexSession({
        room: ev.r,
        playerId: ev.pid || '',
        uid: ev.uid,
        ipHash: ev.iph,
        banIpHash: ev.biph || '',
        name: ev.nm,
        mapId: ev.m,
        mode: ev.md,
        kills: ev.cmb?.k ?? ev.kills,
        deaths: ev.cmb?.d ?? ev.deaths,
        headshots: ev.cmb?.hs ?? ev.hs,
        now,
      });
    } else if (ev.k === 'ac') {
      indexSession({
        room: ev.r,
        playerId: ev.pid || '',
        uid: ev.uid,
        ipHash: ev.iph,
        banIpHash: ev.biph || '',
        name: ev.nm,
        mapId: ev.m,
        mode: ev.md,
        acRule: ev.rule || '',
        now,
      });
    }
  }

  function resolveTarget(room, playerId, name, now = Date.now()) {
    pruneEncounters(now);
    const r = cleanRoomCode(room);
    if (!r) return null;
    const pid = cleanText(String(playerId || ''), 48);
    if (pid) {
      const byPid = byRoomPid.get(`${r}|${pid}`);
      if (byPid) return byPid;
    }
    const nm = cleanText(String(name || ''), 24);
    if (nm) {
      const byNm = byRoomName.get(`${r}|${nm.toLowerCase()}`);
      if (byNm && (!pid || !byNm.playerId || byNm.playerId === pid)) return byNm;
    }
    return null;
  }

  function submitReport({
    reporterUid = '',
    reporterName = '',
    reporterIpHash = '',
    reporterBanIpHash = '',
    reporterVerified = false,
    targetPlayerId = '',
    targetName = '',
    room = '',
    mapId = 'de_dust2',
    mode = 'defuse',
    reasons = [],
    note = '',
    clientStats = null,
    now = Date.now(),
  } = {}) {
    pruneReports(now);

    const cleanRoom = cleanRoomCode(room);
    const cleanTargetName = cleanText(String(targetName || ''), 24);
    const cleanTargetPid = cleanText(String(targetPlayerId || ''), 48);
    const validReasons = sanitizeReasons(reasons);
    const cleanNote = cleanText(String(note || ''), MAX_REPORT_NOTE_LEN);

    if (!cleanRoom || !cleanTargetName) {
      return { ok: false, status: 400, code: 'INVALID_TARGET', message: '请选择最近对局中遇到的玩家后再提交举报。' };
    }
    if (validReasons.length === 0) {
      return { ok: false, status: 400, code: 'MISSING_REASON', message: '请至少选择一项举报原因。' };
    }

    const rUid = cleanUid(reporterUid);
    const rName = cleanText(String(reporterName || ''), 24);
    const rIpHash = cleanHash(reporterIpHash, 16);
    const rBanIpHash = cleanHash(reporterBanIpHash, 24);
    // Only trust reporterUid as rate-limit/dedup identity when cryptographically verified
    // (or when no IP hash exists in isolated unit tests), preventing forged-UID flood bypass.
    const reporterKey = (reporterVerified && rUid)
      ? `uid:${rUid}`
      : (rBanIpHash ? `bip:${rBanIpHash}` : (rIpHash ? `ip:${rIpHash}` : (rUid ? `uid:${rUid}` : 'anon')));
    const ipBucketKey = rBanIpHash ? `iprate:bip:${rBanIpHash}` : (rIpHash ? `iprate:ip:${rIpHash}` : '');

    const resolved = resolveTarget(cleanRoom, cleanTargetPid, cleanTargetName, now);
    const targetUid = resolved?.uid || '';
    const targetIpHash = resolved?.ipHash || '';
    const targetBanIpHash = resolved?.banIpHash || '';

    if (rUid && targetUid && rUid === targetUid) {
      return { ok: false, status: 400, code: 'SELF_REPORT', message: '不能举报自己。' };
    }

    // Rate limit per reporter (and secondary IP ceiling) within rolling 10-minute window
    const bucket = (rateBuckets.get(reporterKey) || []).filter((t) => now - t <= RATE_WINDOW_MS);
    if (bucket.length >= MAX_REPORTS_PER_WINDOW) {
      return { ok: false, status: 429, code: 'RATE_LIMITED', message: '举报提交过于频繁，请稍后再试。' };
    }
    const ipBucket = ipBucketKey
      ? (rateBuckets.get(ipBucketKey) || []).filter((t) => now - t <= RATE_WINDOW_MS)
      : null;
    if (ipBucket && ipBucket.length >= MAX_REPORTS_PER_WINDOW * 2) {
      return { ok: false, status: 429, code: 'RATE_LIMITED', message: '举报提交过于频繁，请稍后再试。' };
    }

    // Deduplicate same reporter -> same target within 24h
    const targetDedupKey = targetUid
      ? `uid:${targetUid}`
      : `room:${cleanRoom}|${cleanTargetPid || cleanTargetName.toLowerCase()}`;
    const already = reports.find((r) => (
      now - r.createdAt <= DEDUP_WINDOW_MS
      && (r.reporterKey === reporterKey || (rUid && r.reporter?.uid === rUid))
      && r.targetDedupKey === targetDedupKey
    ));
    if (already) {
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_REPORTED',
        reportId: already.id,
        message: '你近期已经举报过该玩家，系统已受理无需重复提交。',
      };
    }

    bucket.push(now);
    rateBuckets.set(reporterKey, bucket);
    if (ipBucket && ipBucketKey) {
      ipBucket.push(now);
      rateBuckets.set(ipBucketKey, ipBucket);
    }

    const id = 'RPT-' + randomBytes(4).toString('hex').toUpperCase();
    const record = {
      id,
      status: 'open',
      createdAt: now,
      node: String(nodeId || 'local').slice(0, 32),
      room: cleanRoom,
      mapId: resolved?.mapId || cleanMapId(mapId),
      mode: resolved?.mode || (['infection', 'deathmatch'].includes(mode) ? mode : 'defuse'),
      reasons: validReasons,
      ...(cleanNote ? { note: cleanNote } : {}),
      target: {
        playerId: cleanTargetPid || resolved?.playerId || '',
        name: cleanTargetName,
        uid: targetUid,
        ipHash: targetIpHash,
        banIpHash: targetBanIpHash,
        resolved: Boolean(targetUid || targetBanIpHash),
        clientStats: sanitizeStats(clientStats),
        serverStats: resolved && resolved.kills !== null ? sanitizeStats({
          kills: resolved.kills,
          deaths: resolved.deaths,
          headshots: resolved.headshots,
        }) : null,
        acRules: resolved?.acRules || [],
      },
      reporter: {
        uid: rUid,
        name: rName,
        ipHash: rIpHash,
        banIpHash: rBanIpHash,
        verified: Boolean(reporterVerified),
      },
      reporterKey,
      targetDedupKey,
    };

    reports.push(record);
    if (reports.length > MAX_STORED_REPORTS) {
      reports = reports.slice(-MAX_STORED_REPORTS);
    }
    schedulePersist();

    try {
      onReport?.({
        t: Math.floor(now / 1000),
        k: 'report',
        id,
        m: record.mapId,
        r: record.room,
        md: record.mode,
        reasons: record.reasons,
        tuid: targetUid || 'unresolved',
        tiph: targetIpHash || '',
        tnm: cleanTargetName,
        ruid: rUid || 'anon',
        riph: rIpHash || '',
        rnm: rName,
      });
    } catch {}

    return {
      ok: true,
      status: 201,
      reportId: id,
      resolved: record.target.resolved,
      message: '已收到举报，系统将结合服务端战绩与反作弊数据进行核查。',
    };
  }

  function resolveReports({ uid = '', reportId = '', status = 'reviewed', resolutionNote = '', now = Date.now() } = {}) {
    const cleanStatus = ['open', 'reviewed', 'banned', 'dismissed'].includes(status) ? status : 'reviewed';
    const targetUid = cleanUid(uid);
    const targetId = cleanText(String(reportId || ''), 32);
    const cleanResNote = cleanText(String(resolutionNote || ''), 120);
    if (!targetUid && !targetId) return { updated: 0 };
    let updated = 0;
    for (const r of reports) {
      if ((targetId && r.id === targetId) || (targetUid && r.target?.uid === targetUid)) {
        r.status = cleanStatus;
        r.resolvedAt = now;
        if (cleanResNote) r.resolutionNote = cleanResNote;
        updated++;
      }
    }
    if (updated > 0) persistNow();
    return { updated };
  }

  function inspect({ limit = 50, status = '', uid = '', banStore = null, now = Date.now() } = {}) {
    pruneReports(now);
    const cleanFilterStatus = ['open', 'reviewed', 'banned', 'dismissed'].includes(status) ? status : '';
    const cleanFilterUid = cleanUid(uid);
    const maxItems = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));

    // Build suspect leaderboard across matching reports
    const bySuspect = new Map();
    for (const r of reports) {
      if (cleanFilterStatus && r.status !== cleanFilterStatus) continue;
      if (cleanFilterUid && r.target?.uid !== cleanFilterUid) continue;
      const key = r.target?.uid
        ? `uid:${r.target.uid}`
        : `name:${(r.target?.name || '').toLowerCase()}`;
      let s = bySuspect.get(key);
      if (!s) {
        s = {
          key,
          targetUid: r.target?.uid || '',
          targetBanIpHash: r.target?.banIpHash || '',
          targetIpHash: r.target?.ipHash || '',
          names: new Set(),
          rooms: new Set(),
          reporters: new Set(),
          reasons: Object.create(null),
          acRules: new Set(),
          totalReports: 0,
          openReports: 0,
          maxKd: 0,
          maxHsPct: 0,
          latestAt: 0,
        };
        bySuspect.set(key, s);
      }
      if (!s.targetBanIpHash && r.target?.banIpHash) s.targetBanIpHash = r.target.banIpHash;
      if (!s.targetIpHash && r.target?.ipHash) s.targetIpHash = r.target.ipHash;
      if (r.target?.name) s.names.add(r.target.name);
      if (r.room) s.rooms.add(r.room);
      s.reporters.add(r.reporterKey);
      for (const reason of r.reasons || []) s.reasons[reason] = (s.reasons[reason] || 0) + 1;
      for (const rule of r.target?.acRules || []) s.acRules.add(rule);
      s.totalReports++;
      if (r.status === 'open') s.openReports++;
      const stats = r.target?.serverStats || r.target?.clientStats;
      if (stats) {
        if (stats.kd > s.maxKd) s.maxKd = stats.kd;
        if (stats.hsPct > s.maxHsPct) s.maxHsPct = stats.hsPct;
      }
      if (r.createdAt > s.latestAt) s.latestAt = r.createdAt;
    }

    const suspects = [...bySuspect.values()]
      .map((s) => {
        const banCheck = banStore && (s.targetUid || s.targetBanIpHash)
          ? banStore.checkBan({ uid: s.targetUid || null, ipHash: s.targetBanIpHash || null, now })
          : { banned: false };
        return {
          targetUid: s.targetUid || null,
          targetBanIpHash: s.targetBanIpHash || null,
          targetIpHash: s.targetIpHash || null,
          names: [...s.names],
          uniqueReporters: s.reporters.size,
          totalReports: s.totalReports,
          openReports: s.openReports,
          reasons: s.reasons,
          acRules: [...s.acRules],
          rooms: [...s.rooms].slice(-10),
          maxKd: s.maxKd,
          maxHsPct: s.maxHsPct,
          latestAt: s.latestAt,
          alreadyBanned: Boolean(banCheck?.banned),
        };
      })
      .sort((a, b) => b.uniqueReporters - a.uniqueReporters || b.openReports - a.openReports || b.latestAt - a.latestAt)
      .slice(0, 50);

    const filtered = reports
      .filter((r) => (!cleanFilterStatus || r.status === cleanFilterStatus) && (!cleanFilterUid || r.target?.uid === cleanFilterUid))
      .slice(-maxItems)
      .reverse();

    return {
      meta: {
        filePath: resolvedPath || null,
        nodeId,
        totalReports: reports.length,
        openReports: reports.filter((r) => r.status === 'open').length,
        indexedEncounters: byRoomPid.size,
      },
      suspects,
      reports: filtered,
    };
  }

  function forModeration(now = Date.now()) {
    pruneReports(now);
    return reportsForModeration(reports, now);
  }

  if (canPersist) loadFromDisk();

  return {
    indexSession,
    indexTelemetryEvent,
    submitReport,
    resolveReports,
    inspect,
    forModeration,
    persistNow,
    close: () => {
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; persistNow(); }
    },
  };
}

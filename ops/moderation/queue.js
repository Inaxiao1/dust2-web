import { createHash } from 'node:crypto';
import { nicknameKey, nicknameMatches } from './player-search.js';

export class ModerationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const accountKey = (uid) => 'u-' + createHash('sha256').update(uid).digest('base64url').slice(0, 24);
const reportKey = (node, id) => 'r-' + createHash('sha256').update(JSON.stringify([node, id])).digest('base64url').slice(0, 24);
const internal = '/perf/internal/';
const banKey = (ban) => JSON.stringify(['ban', ban.node, ban.issuedAt, ban.reason]);

async function request(node, endpoint, body) {
  const response = await fetch(node.origin + internal + endpoint, {
    redirect: 'error',
    signal: AbortSignal.timeout(body ? 8000 : 12_000),
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    if (response.status === 409) throw new ModerationError(409, '封禁记录已变化，请刷新后重试。');
    if (body && response.status === 404) throw new ModerationError(409, '节点尚未安装后台接口。');
    throw new Error('Node returned ' + response.status);
  }
  const data = await response.json();
  if (!data.ok) throw new Error('Node did not confirm the request');
  return data;
}

function selectSanctionNode(item, feed) {
  if (item.ban) return feed.connection.find((entry) => entry.id === item.ban.node);
  return feed.connection.find((entry) => entry.online && entry.writable)
    || feed.connection.find((entry) => entry.online);
}

export function sanctionAvailability(item, feed) {
  const action = item.ban ? 'unban' : 'ban';
  const unavailable = (reason) => ({ action, available: false, reason });
  if (!item.uid) return unavailable('该举报尚未匹配玩家 UID。');
  const node = selectSanctionNode(item, feed);
  if (!node && !item.ban) return unavailable('当前无在线节点可执行封禁操作。');
  if (!node) return unavailable('原封禁节点 ' + (item.ban.node || '未知') + ' 未接入后台，需核对原始记录。');
  if (!node.online) return unavailable(node.label + ' 当前离线，需恢复原节点后再处理。');
  if (!node.writable) return unavailable(node.label + ' 暂未开放在线' + (item.ban ? '解封' : '封禁') + '。');
  return { action, available: true };
}

export function createNodeQueue(nodes) {
  let cached;
  let pending;
  let generation = 0;
  let pendingGeneration = 0;

  async function refresh() {
    if (pending) return pending;
    const gen = generation;
    pendingGeneration = gen;
    const run = Promise.allSettled(nodes.map(async (node) => {
      const snapshot = await request(node, 'moderation');
      if (snapshot.nodeId !== node.id || !Array.isArray(snapshot.reports) || !Array.isArray(snapshot.evidence?.events)
        || !snapshot.bans || typeof snapshot.bans !== 'object') throw new Error('Mismatched node');
      return { ...snapshot, label: node.label };
    })).then((results) => {
      const snapshots = results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
      const connection = nodes.map((node, i) => ({
        id: node.id, label: node.label, online: results[i].status === 'fulfilled',
        hasEvidence: Boolean(results[i].value?.evidence?.available),
        writable: results[i].status === 'fulfilled' && results[i].value.writable !== false,
      }));
      const next = { snapshots, connection, at: Date.now() };
      if (gen === generation) cached = next;
      return next;
    }).finally(() => {
      if (pending === run) pending = null;
    });
    pending = run;
    return run;
  }

  async function load({ fresh = false } = {}) {
    if (!fresh && cached && Date.now() - cached.at < 5000) return cached;
    if (fresh && pending && pendingGeneration !== generation) {
      await pending.catch(() => {});
      if (pending && pendingGeneration !== generation) {
        await pending.catch(() => {});
      }
    }
    return refresh();
  }

  function invalidate() {
    generation++;
    cached = undefined;
  }

  async function setBan(target, action, days, snapshots) {
    if (action === 'ban' && target.ban) throw new ModerationError(409, '该账号已处于封禁中。');
    if (action === 'unban' && !target.ban) throw new ModerationError(409, '当前没有可解除的封禁。');
    const availability = sanctionAvailability(target, snapshots);
    if (!availability.available) throw new ModerationError(409, availability.reason);
    if (action === 'ban') {
      const selected = selectSanctionNode(target, snapshots);
      const banNode = nodes.find((entry) => entry.id === selected?.id);
      if (!banNode) throw new ModerationError(409, '当前无在线节点可执行封禁操作。');
      const saved = await request(banNode, 'bans', {
        uid: target.uid, nm: target.name, days, reason: 'MANUAL_BAN_REVIEW', banIp: false, expectedIssuedAt: 0,
      });
      if (saved.uidRecord?.reason !== 'MANUAL_BAN_REVIEW') throw new Error('Ban result needs verification');
      return banKey(saved.uidRecord);
    }

    const { issuedAt, reason, node } = target.ban;
    const origin = nodes.find((entry) => entry.id === node);
    const state = await request(origin, 'bans');
    const current = state.uids && Object.hasOwn(state.uids, target.uid) ? state.uids[target.uid] : null;
    if (current?.issuedAt !== issuedAt || current.reason !== reason) {
      throw new ModerationError(409, '封禁记录已变化，请刷新后重试。');
    }
    const sameBan = ([, record]) => record.issuedAt === issuedAt && record.reason === reason && record.node === node;
    const candidates = Object.entries(state.ips || {}).filter(sameBan);
    const matched = candidates.filter(([, record]) => record.uid === target.uid);
    if (matched.length > 1 || (candidates.length > 0 && matched.length === 0)) {
      throw new ModerationError(409, '关联限制无法唯一匹配，请由运维复核。');
    }
    const ipHash = matched[0]?.[0];
    const result = await request(origin, 'unban', { uid: target.uid, ipHash, expectedIssuedAt: issuedAt });
    if (!result.removed) throw new Error('Unban result needs verification');
  }

  async function withEvidence(item, feed) {
    if (!item.uid) return item;
    const lazyNodes = feed.snapshots.filter((snap) => snap.evidence.lazyDetail);
    if (!lazyNodes.length) return item;
    const results = await Promise.allSettled(lazyNodes.map(async (snap) => {
      const node = nodes.find((entry) => entry.id === snap.nodeId);
      const detail = await request(node, 'moderation?uid=' + encodeURIComponent(item.uid));
      if (detail.nodeId !== node.id || !Array.isArray(detail.events)) throw new Error('Mismatched evidence node');
      return detail.events.filter((event) => event.uid === item.uid).map((event) => ({ ...event, node: node.id }));
    }));
    const events = new Map(item.events.map((event) => [event.node + ':' + event.id, event]));
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      for (const event of result.value) events.set(event.node + ':' + event.id, event);
    }
    return {
      ...item, events: [...events.values()].sort((a, b) => b.at - a.at),
      evidencePartial: results.some((result) => result.status === 'rejected'),
    };
  }

  async function findPlayers(name, feed) {
    const key = nicknameKey(name);
    const accounts = new Map();
    const banned = new Set();
    function observe({ uid, name: displayName, at }, node, source) {
      if (typeof uid !== 'string' || !/^[a-zA-Z0-9_-]{6,128}$/.test(uid) || nicknameKey(displayName) !== key) return;
      const previous = accounts.get(uid);
      if (!previous) {
        accounts.set(uid, { uid, name: displayName, at, nodes: new Set([node]), sources: new Set([source]) });
        return;
      }
      previous.nodes.add(node);
      previous.sources.add(source);
      if (at > previous.at) {
        previous.name = displayName;
        previous.at = at;
      }
    }
    for (const snap of feed.snapshots) {
      for (const report of snap.reports) observe(report, snap.nodeId, 'report');
      for (const [uid, ban] of Object.entries(snap.bans)) {
        banned.add(uid);
        observe({ uid, name: ban.nm, at: ban.issuedAt }, ban.node || snap.nodeId, 'ban');
      }
      for (const result of nicknameMatches(snap.evidence.events, key)) observe(result, snap.nodeId, 'telemetry');
    }
    const lookups = await Promise.allSettled(feed.snapshots.filter((snap) => snap.evidence.lazyDetail).map(async (snap) => {
      const node = nodes.find((entry) => entry.id === snap.nodeId);
      const result = await request(node, 'moderation?name=' + encodeURIComponent(name));
      if (result.nodeId !== node.id || !Array.isArray(result.matches)) throw new Error('Mismatched nickname response');
      for (const match of result.matches) observe(match, node.id, 'telemetry');
      return result.truncated === true;
    }));
    const results = [...accounts.values()].sort((a, b) => b.at - a.at || a.uid.localeCompare(b.uid));
    return {
      players: results.slice(0, 40).map((entry) => ({
        ...entry, nodes: [...entry.nodes], sources: [...entry.sources], banned: banned.has(entry.uid),
      })),
      partial: feed.connection.some((node) => !node.online || !node.hasEvidence)
        || lookups.some((result) => result.status === 'rejected'),
      truncated: results.length > 40 || lookups.some((result) => result.status === 'fulfilled' && result.value),
    };
  }

  return { load, invalidate, setBan, withEvidence, findPlayers };
}

export function buildCases(snapshots, db) {
  const stored = new Map(db.prepare('SELECT * FROM cases').all().map((row) => [row.id, row]));
  const active = new Map();
  function ensure(id, uid = '') {
    if (!active.has(id)) {
      const row = stored.get(id);
      active.set(id, {
        id, uid, name: row?.name || '', nameAt: 0, latestAt: 0, keys: new Set(),
        owner: row?.owner || '', status: row?.status || 'open', closedKeys: new Set(JSON.parse(row?.closed_keys || '[]')),
        reports: [], events: [], bans: [], nodes: new Set(),
      });
    }
    return active.get(id);
  }
  function observe(item, name, at, node, key = '') {
    if (name && at >= item.nameAt) {
      item.name = name;
      item.nameAt = at;
    }
    item.latestAt = Math.max(at, item.latestAt);
    if (key) item.keys.add(key);
    item.nodes.add(node);
  }

  for (const snapshot of snapshots) {
    for (const report of snapshot.reports) {
      const key = report.uid ? accountKey(report.uid) : reportKey(snapshot.nodeId, report.id);
      const item = ensure(key, report.uid);
      item.reports.push({ ...report, node: snapshot.nodeId });
      observe(item, report.name, report.at, snapshot.nodeId, JSON.stringify(['report', snapshot.nodeId, report.id]));
    }
    for (const [uid, ban] of Object.entries(snapshot.bans)) {
      const item = ensure(accountKey(uid), uid);
      if (!item.bans.some((entry) => entry.issuedAt === ban.issuedAt && entry.node === ban.node)) item.bans.push(ban);
      observe(item, ban.nm, ban.issuedAt, ban.node || snapshot.nodeId, banKey(ban));
    }
    for (const event of snapshot.evidence.events) {
      if (!event.actionable) continue;
      const item = ensure(accountKey(event.uid), event.uid);
      observe(item, event.name, event.at, snapshot.nodeId, JSON.stringify(['event', snapshot.nodeId, event.id]));
    }
  }
  for (const snapshot of snapshots) {
    for (const event of snapshot.evidence.events) {
      const item = active.get(accountKey(event.uid));
      if (!item) continue;
      item.events.push({ ...event, node: snapshot.nodeId });
      observe(item, event.name, event.at, snapshot.nodeId);
    }
  }

  return [...active.values()].map((item) => {
    const ban = item.bans.sort((a, b) => b.issuedAt - a.issuedAt)[0] || null;
    const reports = item.reports.sort((a, b) => b.at - a.at);
    const events = item.events.sort((a, b) => b.at - a.at);
    const evidenceKeys = [...item.keys];
    const pending = evidenceKeys.some((key) => !item.closedKeys.has(key));
    return {
      id: item.id, uid: item.uid, name: item.name || (item.uid ? item.uid.slice(-8) : '未识别玩家'),
      latestAt: item.latestAt, owner: item.owner, status: pending ? 'open' : item.status, pending,
      nodes: [...item.nodes], reportCount: reports.length, signalCount: events.filter((ev) => ev.kind === 'signal').length,
      automatic: Boolean(events.some((ev) => ev.actionable) || (ban && !String(ban.reason).startsWith('MANUAL'))),
      ban: ban && { node: ban.node, until: ban.until, issuedAt: ban.issuedAt, reason: ban.reason },
      reports, events, evidenceKeys,
    };
  }).sort((a, b) => b.latestAt - a.latestAt);
}

export function caseSummary(item) {
  const { events, reports, evidenceKeys, uid, ...summary } = item;
  return { ...summary, uidSuffix: uid ? uid.slice(-8) : '' };
}

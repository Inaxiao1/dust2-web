import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createModerationEvidence } from '../../server/moderation-evidence.js';
import { reportsForModeration } from '../../server/report-store.js';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { nicknameKey, nicknameMatches } from './player-search.js';

const zip = promisify(gzip);
const config = JSON.parse(await readFile(process.argv[2], 'utf8'));
const { gamePort, port, nodeId, telemetry, reports, allowLegacyWrites = false } = config;
if (![gamePort, port].every((p) => Number.isInteger(p) && p > 0 && p <= 65535) || gamePort === port
    || typeof allowLegacyWrites !== 'boolean' || !/^[a-zA-Z0-9_-]{1,32}$/.test(nodeId) || typeof reports !== 'string' || typeof telemetry !== 'string') {
  throw new Error('Invalid moderation bridge configuration');
}
const base = 'http://127.0.0.1:' + gamePort;
const evidence = createModerationEvidence({ dir: telemetry });
let legacyWriting = false;
const routes = new Set(['/perf/internal/moderation', '/perf/internal/bans', '/perf/internal/unban']);

function upstream(route, options = {}) {
  return fetch(base + route, { ...options, signal: AbortSignal.timeout(9000), redirect: 'error' });
}

async function json(req, res, status, body) {
  const raw = Buffer.from(JSON.stringify(body));
  const compressed = raw.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const data = compressed ? await zip(raw) : raw;
  if (!res.destroyed) res.writeHead(status, {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    ...(compressed ? { 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' } : {}),
  }).end(data);
}

async function hasNativeModeration() {
  const response = await upstream('/perf/internal/moderation?probe=1');
  if (response.status === 404) {
    await response.body?.cancel();
    return false;
  }
  if (!response.ok) throw new Error('Gateway moderation status ' + response.status);
  const state = await response.json();
  if (state.nodeId !== nodeId || !state.ok) {
    throw new Error('Unexpected node moderation response');
  }
  return true;
}

async function nativeSnapshot() {
  const response = await upstream('/perf/internal/moderation');
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) throw new Error('Gateway moderation status ' + response.status);
  const state = await response.json();
  if (state.nodeId !== nodeId || !state.ok || !Array.isArray(state.reports) || !Array.isArray(state.evidence?.events)) {
    throw new Error('Unexpected node moderation response');
  }
  return state;
}

async function legacySnapshot() {
  const [health, bans, snapshot, reportText] = await Promise.all([
    upstream('/perf/health?local=1').then((res) => res.json()),
    upstream('/perf/internal/bans').then((res) => res.json()),
    evidence.get(),
    readFile(reports, 'utf8').catch((error) => { if (error.code !== 'ENOENT') throw error; return '{"reports":[]}'; }),
  ]);
  if (health.node?.id !== nodeId || !bans.ok) throw new Error('Gateway does not match bridge configuration');
  const list = JSON.parse(reportText).reports;
  if (!Array.isArray(list)) throw new Error('Unexpected report data');
  return { ok: true, nodeId, writable: allowLegacyWrites, evidence: snapshot, reports: reportsForModeration(list), bans: bans.uids };
}

async function banState() {
  const response = await upstream('/perf/internal/bans');
  if (!response.ok) throw new Error('Cannot read active bans');
  const state = await response.json();
  if (!state.ok || !state.uids || !state.ips || !state.revocations) throw new Error('Unexpected ban state');
  return state;
}

function actionBody(route, data) {
  const uid = data?.uid;
  const expectedIssuedAt = data?.expectedIssuedAt;
  if (typeof uid !== 'string' || !uid || uid === 'anon' || uid.length > 128 || uid !== uid.trim()
      || !Number.isSafeInteger(expectedIssuedAt) || expectedIssuedAt < 0 || data.rawIp) return null;
  if (route.endsWith('/bans')) {
    if (expectedIssuedAt !== 0 || data.banIp !== false || data.reason !== 'MANUAL_BAN_REVIEW'
        || data.ipHash || ![7, 30, 90].includes(data.days)) return null;
    return { uid, expectedIssuedAt, banIp: false, reason: data.reason, days: data.days,
      nm: typeof data.nm === 'string' ? data.nm.slice(0, 24) : '' };
  }
  if (expectedIssuedAt === 0 || (data.ipHash !== undefined
      && (typeof data.ipHash !== 'string' || !/^[a-f0-9]{20}$/.test(data.ipHash)))) return null;
  return { uid, expectedIssuedAt, ...(data.ipHash ? { ipHash: data.ipHash } : {}) };
}

function matchesLegacyState(route, data, state) {
  const current = Object.hasOwn(state.uids, data.uid) ? state.uids[data.uid] : null;
  if ((current?.issuedAt || 0) !== data.expectedIssuedAt) return false;
  if (route.endsWith('/bans')) return !current;
  if (current?.node !== nodeId) return false;
  const candidates = Object.entries(state.ips).filter(([, record]) =>
    record.issuedAt === current.issuedAt && record.reason === current.reason && record.node === current.node);
  if (!candidates.length) return !data.ipHash;
  return candidates.length === 1 && candidates[0][0] === data.ipHash && candidates[0][1].uid === data.uid;
}

function sendAction(route, data) {
  return upstream(route, { method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } });
}

async function legacyAction(route, data) {
  if (legacyWriting) return { status: 409, body: { ok: false, error: 'BAN_CHANGED' } };
  legacyWriting = true;
  try {
    if (!matchesLegacyState(route, data, await banState())) {
      return { status: 409, body: { ok: false, error: 'BAN_CHANGED' } };
    }
    const response = await sendAction(route, data);
    const body = await response.json();
    if (!response.ok) return { status: response.status, body };
    const after = await banState();
    if (route.endsWith('/bans')) {
      const record = Object.hasOwn(after.uids, data.uid) ? after.uids[data.uid] : null;
      if (!body.ok || body.uidRecord?.reason !== data.reason || record?.issuedAt !== body.uidRecord.issuedAt
          || record.reason !== data.reason) throw new Error('Legacy ban result needs verification');
    } else {
      const revokedAt = after.revocations['uid:' + data.uid];
      if (!body.ok || !body.removed || Object.hasOwn(after.uids, data.uid) || !(revokedAt > data.expectedIssuedAt)
          || (data.ipHash && (Object.hasOwn(after.ips, data.ipHash)
            || after.revocations['ip:' + data.ipHash] !== revokedAt))) throw new Error('Legacy unban result needs verification');
    }
    return { status: response.status, body };
  } finally {
    legacyWriting = false;
  }
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, base);
    const route = url.pathname;
    if (!routes.has(route)) return await json(req, res, 404, { ok: false });
    if (req.headers.origin || req.headers['sec-fetch-site'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip']) {
      return await json(req, res, 403, { ok: false });
    }
    const method = req.method;
    if (route === '/perf/internal/moderation' && method === 'GET') {
      const uid = url.searchParams.get('uid');
      const name = url.searchParams.get('name');
      const key = nicknameKey(name);
      if (name !== null && (uid !== null || !key || name.length > 32)) return await json(req, res, 400, { ok: false });
      if (uid !== null && (!uid || uid.length > 128)) return await json(req, res, 400, { ok: false });
      const current = await nativeSnapshot();
      const state = current ? { ...current, writable: true } : await legacySnapshot();
      if (current && uid) {
        // Older gateways omit enforcement details. Enrich only an exact event ID match.
        const local = await evidence.get();
        const details = new Map(local.events.filter((event) => event.uid === uid).map((event) => [event.id, event]));
        state.evidence = { ...current.evidence, events: current.evidence.events.map((event) => details.get(event.id) || event) };
      }
      if (uid) {
        return await json(req, res, 200, { ok: true, nodeId, events: state.evidence.events.filter((event) => event.uid === uid) });
      }
      if (name !== null) {
        const matches = nicknameMatches(state.evidence.events, key);
        return await json(req, res, 200, {
          ok: true, nodeId, matches: matches.slice(0, 40), truncated: matches.length > 40,
        });
      }
      // A queue poll should only transfer events that can open a case. Additional evidence is fetched by UID.
      const summary = { ...state.evidence, lazyDetail: true, events: state.evidence.events.filter((event) => event.actionable) };
      return await json(req, res, 200, { ...state, evidence: summary });
    }
    if (method === 'GET' && route === '/perf/internal/bans') {
      if (!allowLegacyWrites && !await hasNativeModeration()) return await json(req, res, 409, { ok: false, error: 'REVIEW_ONLY' });
      return await json(req, res, 200, await banState());
    }
    if (method !== 'POST' || route === '/perf/internal/moderation') return await json(req, res, 405, { ok: false });
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4096) return await json(req, res, 413, { ok: false });
      chunks.push(chunk);
    }
    let data;
    try { data = actionBody(route, JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { data = null; }
    if (!data) return await json(req, res, 400, { ok: false });
    if (await hasNativeModeration()) {
      if (req.aborted || res.destroyed) return;
      const response = await sendAction(route, data);
      return await json(req, res, response.status, await response.json());
    }
    if (!allowLegacyWrites) return await json(req, res, 409, { ok: false, error: 'REVIEW_ONLY' });
    if (req.aborted || res.destroyed) return;
    const response = await legacyAction(route, data);
    await json(req, res, response.status, response.body);
  } catch (error) {
    console.error('Moderation bridge request failed:', error.code || error.name, error.message);
    if (!res.headersSent && !res.destroyed) await json(req, res, 502, { ok: false });
  }
}).listen(port, '127.0.0.1', () => console.log('Moderation bridge listening on port ' + port));

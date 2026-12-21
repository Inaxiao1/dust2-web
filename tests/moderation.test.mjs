import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createModerationServer, validateConfig } from '../ops/moderation/server.js';
import { accountKey, createNodeQueue } from '../ops/moderation/queue.js';
import { createModerationEvidence } from '../server/moderation-evidence.js';
import { createBanStore } from '../server/ban-store.js';

const nodeId = 'test-game';
const target = 'toid_test_moderation_01';
const autoTarget = 'toid_test_moderation_02';
const unrelated = 'toid_test_moderation_unrelated';
const firstMatchingPlayer = 'toid_test_moderation_name1';
const secondMatchingPlayer = 'toid_test_moderation_name2';
const ipHash = 'abcd1234abcd1234abcd';
const adminKey = 'moderation-test-admin-key';
const reviewerKey = 'moderation-test-reviewer-key';
const staff = [
  { name: 'operator', role: 'admin', keyHash: createHash('sha256').update(adminKey).digest('hex') },
  { name: 'reviewer', role: 'reviewer', keyHash: createHash('sha256').update(reviewerKey).digest('hex') },
];

test('moderation uses the loopback gateway and records evidence, responsibility and guarded sanctions', { timeout: 25_000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'cs2-moderation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const telemetryDir = path.join(root, 'telemetry');
  await mkdir(telemetryDir);
  const now = Date.now();
  const tEvent = Math.floor(now / 1000) - 5;
  const date = new Date((tEvent * 1000) + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const reports = [
    { id: 'RPT-AAAABBBB', uid: target, name: '举报对象', reasons: ['aimbot'] },
    { id: 'RPT-CCCCDDDD', uid: '', name: '未知玩家', reasons: ['wallhack'] },
    { id: 'RPT-EEEEFFFF', uid: unrelated, name: '其他问题', reasons: ['griefing'] },
  ];
  const events = [
    { t: tEvent, k: 'ac', uid: autoTarget, nm: '自动检测对象', iph: 'private-ip-field', rule: 'KD_HS_EXTREME', sev: 3, val: { hk: 30, hhs: 28, ip: 'private-value', det: 2, rules: ['KD_HS_EXTREME', 'private-value'], ipBanned: false, banDays: 7 } },
    { t: tEvent, k: 'ac', uid: autoTarget, nm: '自动检测对象', rule: 'HS_OUTLIER', sev: 2, val: { hsPct: 95 } },
    { t: tEvent, k: 'sess', uid: autoTarget, nm: '自动检测对象', net: { p50: 42 }, cmb: { k: 30, hs: 28, d: 1 } },
    { t: tEvent, k: 'sess', uid: firstMatchingPlayer, nm: 'Same-Name' },
    { t: tEvent, k: 'sess', uid: secondMatchingPlayer, nm: 'Ｓａｍｅ-Ｎａｍｅ' },
  ];
  const startedAt = now - 60_000;
  await Promise.all([
    writeFile(path.join(root, 'catalog.json'), '{"maps":[]}'),
    writeFile(path.join(root, 'reports.json'), JSON.stringify({ reports: reports.map((report) => ({
      id: report.id, status: 'open', createdAt: now - 1000, node: nodeId, reasons: report.reasons,
      target: { uid: report.uid, name: report.name, clientStats: { kills: 12, deaths: 0, hsPct: 90 }, banIpHash: ipHash },
      reporter: { uid: 'REDACTED_REPORTER_FIELD' }, reporterKey: 'REDACTED_REPORTER_KEY',
    })) })),
    writeFile(path.join(telemetryDir, `events-${date}-123456.ndjson.gz`), gzipSync(events.map((ev) => JSON.stringify(ev)).join('\n'))),
    writeFile(path.join(root, 'ban.json'), JSON.stringify({
      schemaVersion: 1, updatedAt: startedAt, version: 1,
      uids: { [autoTarget]: { issuedAt: startedAt, until: now + 86_400_000, reason: 'KD_HS_EXTREME', node: nodeId, nm: '自动检测对象' } },
      ips: { [ipHash]: { uid: autoTarget, issuedAt: startedAt, until: now + 86_400_000, reason: 'KD_HS_EXTREME', node: nodeId } },
    })),
  ]);
  const gateway = spawn(process.execPath, ['server/performance-maps.js'], {
    env: { ...process.env, PORT: '0', PERF_MAP_ROOT: root, PERF_GAME_DIST: root, PERF_REPORT_FILE: path.join(root, 'reports.json'),
      PERF_TELEMETRY_DIR: telemetryDir, PERF_AC_BAN_FILE: path.join(root, 'ban.json'), PERF_NODE_ID: nodeId },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  const gatewayExit = once(gateway, 'exit');
  t.after(async () => { if (gateway.connected) gateway.disconnect(); await gatewayExit; });
  const [output] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(12_000) });
  const gatewayOrigin = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(gatewayOrigin, output.toString());
  const internal = gatewayOrigin + '/perf/internal/';
  const node = { id: nodeId, label: '对战测试节点', origin: gatewayOrigin };
  const origin = 'http://127.0.0.1:8092';
  const { server } = createModerationServer({ database: path.join(root, 'audit.sqlite'), publicOrigin: origin, staff, nodes: [node] });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const base = 'http://127.0.0.1:' + server.address().port;
  const get = (route, cookie = '') => fetch(base + route, { headers: { Cookie: cookie } });
  const post = (route, body, cookie = '', source = origin) => fetch(base + route, {
    method: 'POST', headers: { Origin: source, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  });
  const signIn = async (name, key) => {
    const response = await post('/api/login', { name, key });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie').split(';')[0];
  };
  const action = (id, cookie, act, note, days) => post('/api/cases/' + id + '/action', { action: act, note, days }, cookie);
  assert.equal((await get('/')).status, 200);
  assert.equal((await get('/api/queue')).status, 401);
  assert.equal((await fetch(internal + 'moderation', { headers: { Origin: 'https://external.invalid' } })).status, 403);
  const internalBanCors = await fetch(internal + 'bans', { headers: { Origin: 'https://external.invalid' } });
  assert.equal(internalBanCors.status, 403);
  assert.equal(internalBanCors.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(internal + 'bans', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  assert.equal((await fetch(internal + 'bans', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  assert.deepEqual(await (await fetch(internal + 'moderation?probe=1')).json(), { ok: true, nodeId, probe: true });
  assert.equal((await post('/api/login', { name: 'reviewer', key: reviewerKey }, '', 'https://external.invalid')).status, 403);
  const reviewer = await signIn('reviewer', reviewerKey);
  const admin = await signIn('operator', adminKey);
  const search = (name, cookie = admin) => post('/api/players/search', { name }, cookie);
  assert.equal((await search('Same-Name', reviewer)).status, 403);
  assert.equal((await search('　 ')).status, 400);
  assert.equal((await search('a'.repeat(33))).status, 400);
  const matching = await (await search(' same-name ')).json();
  assert.deepEqual(matching.players.map((player) => player.uid).sort(), [firstMatchingPlayer, secondMatchingPlayer]);
  assert.ok(matching.players.every((player) => player.at === tEvent * 1000 && player.nodes[0] === nodeId
    && player.sources[0] === 'telemetry' && !player.banned));
  assert.equal(matching.partial, false);
  assert.equal(matching.truncated, false);
  assert.equal((await (await search('举报对象')).json()).players[0].uid, target);
  assert.deepEqual((await (await search('未知玩家')).json()).players, []);
  const bannedMatch = (await (await search('自动检测对象')).json()).players[0];
  assert.equal(bannedMatch.uid, autoTarget);
  assert.equal(bannedMatch.banned, true);
  assert.ok(bannedMatch.sources.includes('ban'));
  const observedPlayer = await (await post('/api/players/lookup', { uid: firstMatchingPlayer }, admin)).json();
  assert.equal(observedPlayer.item.name, 'Same-Name');
  assert.deepEqual(observedPlayer.sanction, { action: 'ban', available: true });
  const state = await (await get('/api/queue', reviewer)).json();
  assert.equal(state.nodes[0].hasEvidence, true);
  assert.equal(state.items.length, 3);
  const id = accountKey(target);
  const autoId = accountKey(autoTarget);
  const unknown = state.items.find((item) => !item.uidSuffix).id;
  const getCase = async (key, cookie = admin) => (await get('/api/cases/' + key, cookie)).json();
  const evidence = await getCase(autoId);
  assert.equal(evidence.item.events.length, 3);
  assert.equal(evidence.item.events[0].metrics.hk, 30);
  assert.equal(evidence.item.events[0].metrics.deterministicStrikes, 2);
  assert.deepEqual(evidence.item.events[0].metrics.rules, ['KD_HS_EXTREME']);
  assert.equal(evidence.item.events[0].metrics.ipBanned, false);
  assert.equal(evidence.item.events[0].metrics.banDays, 7);
  assert.doesNotMatch(JSON.stringify(evidence), /private-value|private-ip-field|abcd1234/);
  const reported = await getCase(id);
  assert.doesNotMatch(JSON.stringify(reported), /REDACTED_REPORTER|abcd1234/);
  assert.deepEqual(reported.sanction, { action: 'ban', available: true });
  assert.deepEqual(evidence.sanction, { action: 'unban', available: true });
  assert.equal((await getCase(unknown)).sanction.available, false);
  assert.equal((await action(unknown, admin, 'claim')).status, 200);
  assert.equal((await action(unknown, admin, 'ban', '待核对身份', 7)).status, 409);
  assert.equal((await action(id, reviewer, 'claim')).status, 200);
  assert.equal((await action(id, admin, 'claim')).status, 409);
  assert.equal((await action(id, reviewer, 'ban', '检查权限', 7)).status, 403);
  assert.equal((await action(id, reviewer, 'dismissed', '')).status, 400);
  assert.equal((await action(id, reviewer, 'dismissed', '缺少独立的异常证据')).status, 200);
  const dismissed = await getCase(id);
  assert.equal(dismissed.item.pending, false);
  assert.equal(dismissed.archivedEvidence.reports[0].id, 'RPT-AAAABBBB');

  assert.equal((await action(autoId, admin, 'claim')).status, 200);
  assert.equal((await action(autoId, admin, 'unban', '复核后解除封禁')).status, 200);
  let bans = await (await fetch(internal + 'bans')).json();
  assert.equal(bans.uids[autoTarget], undefined);
  assert.equal(bans.ips[ipHash], undefined);
  assert.equal(bans.revocations['uid:' + autoTarget], bans.revocations['ip:' + ipHash]);

  assert.equal((await action(id, admin, 'ban', '二次复核测试', 7)).status, 200);
  assert.equal((await getCase(id)).item.pending, false);
  const stale = await fetch(internal + 'unban', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uid: target, expectedIssuedAt: startedAt }),
  });
  assert.equal(stale.status, 409);
  bans = await (await fetch(internal + 'bans')).json();
  assert.equal(bans.uids[target].reason, 'MANUAL_BAN_REVIEW');
  assert.equal(Object.keys(bans.ips).length, 0);
  const directUid = 'GUEST-AB123';
  const lookup = (uid, cookie = admin) => post('/api/players/lookup', { uid }, cookie);
  const playerAction = (body, cookie = admin) => post('/api/players/action', { uid: directUid, note: '按完整 UID 测试', ...body }, cookie);
  assert.equal((await lookup(directUid, reviewer)).status, 403);
  assert.equal((await playerAction({ action: 'ban', expectedBanAt: 0, days: 7 }, reviewer)).status, 403);
  assert.equal((await lookup('AB123')).status, 400);
  assert.equal((await lookup('not-an-observed-uid')).status, 404);
  const newPlayer = await (await lookup(directUid)).json();
  assert.equal(newPlayer.item.unobserved, true);
  assert.equal(newPlayer.item.uid, directUid);
  assert.deepEqual(newPlayer.sanction, { action: 'ban', available: true });
  assert.equal((await playerAction({ action: 'ban', days: 7 })).status, 409);
  assert.equal((await playerAction({ action: 'ban', expectedBanAt: 0, days: 7 })).status, 200);
  const directBan = await (await lookup(directUid)).json();
  assert.deepEqual(directBan.sanction, { action: 'unban', available: true });
  assert.equal((await playerAction({ action: 'unban', expectedBanAt: directBan.item.ban.issuedAt - 1 })).status, 409);
  assert.equal((await playerAction({ action: 'unban', expectedBanAt: directBan.item.ban.issuedAt })).status, 200);
  assert.equal((await getCase(accountKey(directUid))).item.status, 'unbanned');
  const audit = await (await get('/api/audit', admin)).json();
  assert.ok(audit.records.some((record) => record.actor === 'operator' && record.action === 'unban' && record.result === 'done'));
  assert.ok(audit.records.some((record) => record.player === directUid && record.action === 'ban' && record.note.includes('按 UID 处理')));
  assert.ok(audit.records.some((record) => record.actor === 'reviewer' && record.action === 'dismissed' && record.result === 'done'));
  assert.equal((await post('/api/logout', {}, reviewer)).status, 200);
  assert.equal((await get('/api/queue', reviewer)).status, 401);
});

test('review backend accepts only loopback game connections and HTTPS for remote staff access', () => {
  const config = { staff, nodes: [{ id: nodeId, origin: 'http://127.0.0.1:3240' }] };
  assert.throws(() => validateConfig({ ...config, publicOrigin: 'http://moderation.example.com' }));
  assert.throws(() => validateConfig({ ...config, nodes: [{ id: nodeId, origin: 'https://game.example.com' }] }));
  assert.equal(validateConfig({ ...config, publicOrigin: 'https://moderation.example.com' }).publicOrigin, 'https://moderation.example.com');
});

test('legacy bridge rechecks the live gateway before forwarding sanctions and verifies the result', { timeout: 15_000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'cs2-moderation-legacy-'));
  const telemetry = path.join(root, 'telemetry');
  const reports = path.join(root, 'reports.json');
  await mkdir(telemetry);
  await writeFile(reports, '{"reports":[]}');
  const now = Date.now();
  const date = new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await writeFile(path.join(telemetry, `events-${date}.ndjson`),
    JSON.stringify({ t: Math.floor(now / 1000), k: 'sess', uid: autoTarget, nm: 'SearchName' }) + '\n');
  const bans = createBanStore({ nodeId, persist: false });
  const original = bans.recordBan({ uid: autoTarget, ipHash, days: 7, reason: 'KD_HS_EXTREME', now: Date.now() - 1000 }).uidRecord;
  const unexpectedIp = 'aaaaeeeeaaaaeeeeaaaa';
  let mutations = 0;
  const legacy = http.createServer(async (req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    res.setHeader('Content-Type', 'application/json');
    if (route === '/perf/health') return res.end(JSON.stringify({ node: { id: nodeId } }));
    if (req.method === 'GET' && route === '/perf/internal/bans') return res.end(JSON.stringify({ ok: true, ...bans.inspect() }));
    if (req.method === 'POST' && ['/perf/internal/bans', '/perf/internal/unban'].includes(route)) {
      mutations++;
      let text = '';
      for await (const chunk of req) text += chunk;
      const { expectedIssuedAt, ...args } = JSON.parse(text);
      if (route.endsWith('/bans')) {
        const outcome = bans.recordBan(args);
        return res.end(JSON.stringify({ ok: outcome.changed, ...outcome }));
      }
      return res.end(JSON.stringify({ ok: true, ...bans.revoke(args) }));
    }
    res.writeHead(404).end('{}');
  }).listen(0, '127.0.0.1');
  await once(legacy, 'listening');
  const slot = http.createServer().listen(0, '127.0.0.1');
  await once(slot, 'listening');
  const port = slot.address().port;
  await new Promise((resolve) => slot.close(resolve));
  const config = path.join(root, 'bridge.json');
  await writeFile(config, JSON.stringify({ gamePort: legacy.address().port, port, nodeId, telemetry, reports, allowLegacyWrites: true }));
  const bridge = spawn(process.execPath, ['ops/moderation/node-bridge.js', config], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(bridge, 'exit');
  t.after(async () => {
    bridge.kill();
    await exited;
    await new Promise((resolve) => legacy.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await once(bridge.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  const endpoint = 'http://127.0.0.1:' + port + '/perf/internal/';
  const post = (route, data) => fetch(endpoint + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const snapshot = await (await fetch(endpoint + 'moderation')).json();
  assert.equal(snapshot.writable, true);
  assert.deepEqual(snapshot.evidence.events, []);
  const matches = await (await fetch(endpoint + 'moderation?name=searchname')).json();
  assert.deepEqual(matches.matches, [{ uid: autoTarget, name: 'SearchName', at: Math.floor(now / 1000) * 1000 }]);
  assert.equal((await fetch(endpoint + 'moderation?uid=' + autoTarget + '&name=searchname')).status, 400);
  assert.equal(mutations, 0);
  assert.equal((await fetch(endpoint + 'bans', { headers: { Origin: 'https://example.invalid' } })).status, 403);
  const action = { uid: autoTarget, expectedIssuedAt: original.issuedAt, ipHash };
  assert.equal((await post('unban', { ...action, expectedIssuedAt: original.issuedAt - 1 })).status, 409);
  assert.equal((await post('unban', { ...action, ipHash: unexpectedIp })).status, 409);
  assert.equal((await post('unban', { ...action, ipHash: undefined })).status, 409);
  assert.equal(mutations, 0);
  assert.equal((await post('unban', action)).status, 200);
  assert.equal(mutations, 1);
  assert.equal(bans.checkBan({ uid: autoTarget, ipHash }).banned, false);
  const manual = { uid: target, expectedIssuedAt: 0, reason: 'MANUAL_BAN_REVIEW', banIp: false, days: 7 };
  assert.equal((await post('bans', { ...manual, banIp: true })).status, 400);
  assert.equal((await post('bans', manual)).status, 200);
  assert.equal((await post('bans', manual)).status, 409);
  assert.equal(mutations, 2);
  assert.equal(bans.checkBan({ uid: target }).banned, true);
});

test('moderation evidence marks sev>=2 MOVE_COMPENSATION_CHEAT and PSILENT_VSPIKE actionable and keeps sev=1 non-actionable', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cs2-mod-ev-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const now = Date.now();
  const tSec = Math.floor(now / 1000) - 5;
  const date = new Date(tSec * 1000 + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const lines = [
    { t: tSec, k: 'ac', uid: 'toid_move_s2', nm: 'M2', rule: 'MOVE_COMPENSATION_CHEAT', sev: 2, val: { hits15s: 4, dYawDeg: 18.5, errDeg: 0.25, touch: false } },
    { t: tSec, k: 'ac', uid: 'toid_move_s1', nm: 'M1', rule: 'MOVE_COMPENSATION_CHEAT', sev: 1, val: { hits15s: 6, dYawDeg: 20.1, errDeg: 0.3, touch: true } },
    { t: tSec, k: 'ac', uid: 'toid_psi_s2', nm: 'P2', rule: 'PSILENT_VSPIKE', sev: 2, val: { preDeg: 22, postDeg: 21, retDeg: 0.4, dtMs: 33 } },
    { t: tSec, k: 'ac', uid: 'toid_psi_s1', nm: 'P1', rule: 'PSILENT_VSPIKE', sev: 1, val: { preDeg: 16, postDeg: 15, retDeg: 1.0, dtMs: 50 } },
  ];
  await writeFile(path.join(dir, `events-${date}.ndjson`), lines.map((ev) => JSON.stringify(ev)).join('\n') + '\n');
  const evidence = createModerationEvidence({ dir, clock: () => now });
  const result = await evidence.get();
  assert.equal(result.available, true);
  const byUid = Object.fromEntries(result.events.map((ev) => [ev.uid, ev]));
  assert.equal(byUid.toid_move_s2.actionable, true);
  assert.deepEqual(
    { hits15s: byUid.toid_move_s2.metrics.hits15s, dYawDeg: byUid.toid_move_s2.metrics.dYawDeg, errDeg: byUid.toid_move_s2.metrics.errDeg, touch: byUid.toid_move_s2.metrics.touch },
    { hits15s: 4, dYawDeg: 18.5, errDeg: 0.25, touch: false },
  );
  assert.equal(byUid.toid_move_s1.actionable, false);
  assert.equal(byUid.toid_move_s1.metrics.touch, true);
  assert.equal(byUid.toid_psi_s2.actionable, true);
  assert.equal(byUid.toid_psi_s1.actionable, false);
});

test('node queue invalidate prevents stale in-flight poll from poisoning cache', async (t) => {
  let reqCount = 0;
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const server = http.createServer(async (req, res) => {
    const n = ++reqCount;
    if (n === 1) await firstGate;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      ok: true,
      nodeId,
      writable: true,
      reports: [],
      bans: n === 1 ? { stale_uid: { issuedAt: 1, reason: 'OLD', node: nodeId } } : { fresh_uid: { issuedAt: 2, reason: 'NEW', node: nodeId } },
      evidence: { available: true, events: [] },
    }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const queue = createNodeQueue([{ id: nodeId, label: 'Test', origin: `http://127.0.0.1:${server.address().port}` }]);
  const staleLoad = queue.load();
  // Wait briefly until request #1 is in flight.
  await new Promise((resolve) => setTimeout(resolve, 30));
  queue.invalidate();
  const freshLoad = queue.load({ fresh: true });
  releaseFirst();
  await staleLoad;
  const freshFeed = await freshLoad;
  assert.equal(reqCount, 2);
  assert.ok(freshFeed.snapshots[0].bans.fresh_uid);
  assert.equal(freshFeed.snapshots[0].bans.stale_uid, undefined);
  const cachedFeed = await queue.load();
  assert.equal(reqCount, 2);
  assert.ok(cachedFeed.snapshots[0].bans.fresh_uid);
  assert.equal(cachedFeed.snapshots[0].bans.stale_uid, undefined);
});

test('closing a case while one node is offline preserves closed_keys from the offline node and rate-limits /api/login', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'cs2-mod-union-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const uid = 'toid_test_union_01';
  let nodeBOnline = true;
  let nodeAReports = [{ id: 'RPT-A1', uid, name: 'UnionPlayer', at: 1000, reasons: ['aimbot'] }];
  const nodeBReports = [{ id: 'RPT-B1', uid, name: 'UnionPlayer', at: 1000, reasons: ['wallhack'] }];
  const mkNode = (id, getReports, isOnline) => {
    const srv = http.createServer((req, res) => {
      if (!isOnline()) { res.writeHead(503).end('{}'); return; }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, nodeId: id, writable: true, reports: getReports(), bans: {}, evidence: { available: true, events: [] } }));
    });
    return srv;
  };
  const srvA = mkNode('node-a', () => nodeAReports, () => true).listen(0, '127.0.0.1');
  const srvB = mkNode('node-b', () => nodeBReports, () => nodeBOnline).listen(0, '127.0.0.1');
  await Promise.all([once(srvA, 'listening'), once(srvB, 'listening')]);
  t.after(() => Promise.all([
    new Promise((resolve) => srvA.close(resolve)),
    new Promise((resolve) => srvB.close(resolve)),
  ]));

  const origin = 'http://127.0.0.1:8093';
  const { server } = createModerationServer({
    database: path.join(root, 'audit.sqlite'),
    publicOrigin: origin,
    staff,
    nodes: [
      { id: 'node-a', label: 'A', origin: `http://127.0.0.1:${srvA.address().port}` },
      { id: 'node-b', label: 'B', origin: `http://127.0.0.1:${srvB.address().port}` },
    ],
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (route, body, cookie = '') => fetch(base + route, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
  });
  const get = (route, cookie = '') => fetch(base + route, { headers: { Cookie: cookie } });

  const loginRes = await post('/api/login', { name: 'operator', key: adminKey });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];

  // Close case while both nodes are online (stores keys for RPT-A1 and RPT-B1).
  let q = await (await get('/api/queue', cookie)).json();
  const caseId = q.items[0].id;
  assert.equal((await post(`/api/cases/${caseId}/action`, { action: 'claim' }, cookie)).status, 200);
  assert.equal((await post(`/api/cases/${caseId}/action`, { action: 'reviewed', note: 'first review' }, cookie)).status, 200);

  // Node B goes offline and Node A gets a new report -> refresh queue via lookup -> case reopens.
  nodeBOnline = false;
  nodeAReports = [...nodeAReports, { id: 'RPT-A2', uid, name: 'UnionPlayer', at: 2000, reasons: ['aimbot'] }];
  await post('/api/players/lookup', { uid }, cookie);
  q = await (await get('/api/queue', cookie)).json();
  assert.equal(q.items.find((c) => c.id === caseId)?.pending, true);
  assert.equal((await post(`/api/cases/${caseId}/action`, { action: 'claim' }, cookie)).status, 200);
  assert.equal((await post(`/api/cases/${caseId}/action`, { action: 'dismissed', note: 'reviewed while B offline' }, cookie)).status, 200);

  // Node B returns online -> refresh queue via lookup -> RPT-B1 must stay closed (union preserved).
  nodeBOnline = true;
  await post('/api/players/lookup', { uid }, cookie);
  q = await (await get('/api/queue', cookie)).json();
  assert.equal(q.items.find((c) => c.id === caseId)?.pending, false);

  // Verify /api/login rate limit (1 already used above -> 19 more allowed, 21st returns 429).
  for (let i = 0; i < 19; i++) {
    const r = await post('/api/login', { name: 'reviewer', key: 'wrong-key' });
    assert.equal(r.status, 401);
  }
  const blocked = await post('/api/login', { name: 'reviewer', key: 'wrong-key' });
  assert.equal(blocked.status, 429);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import {
  recordRecentMatchPlayers,
  readRecentPlayers,
  markTargetReported,
  readReportedTargets,
  formatCombatSummary,
  RECENT_PLAYER_TTL_MS,
  MAX_RECENT_PLAYERS,
} from '../scripts/maps/mode-ui/recent-players.js';
import { createReportStore } from '../server/report-store.js';
import { createBanStore, clusterIpHash } from '../server/ban-store.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('recent-players tracker records only online humans (excluding bots & self), keeps peak stats, normalizes nodeOrigin, and caps/prunes cleanly', () => {
  const storage = createMemoryStorage();
  const t0 = 1_796_800_000_000;

  const list1 = recordRecentMatchPlayers({
    players: [
      { id: 'p_me', name: 'Me', bot: false, team: 'CT', kills: 5, deaths: 4, assists: 1, headshots: 2 },
      { id: 'bot_1', name: 'BOT Alpha', bot: true, team: 'T', kills: 10, deaths: 2, assists: 0, headshots: 4 },
      { id: 'p_sus', name: '测试玩家甲', bot: false, team: 'T', kills: 12, deaths: 0, assists: 1, headshots: 11 },
      { id: 'p_mate', name: '好队友', bot: false, team: 'CT', kills: 7, deaths: 6, assists: 3, headshots: 2 },
    ],
    selfId: 'p_me',
    room: 'ab12cd',
    mapId: 'de_dust2',
    mode: 'deathmatch',
    nodeOrigin: 'wss://game.example.com/perf/play/de_dust2/ws',
    now: t0,
    storage,
  });

  assert.equal(list1.length, 2, 'only non-bot other humans are recorded');
  const sus = list1.find((e) => e.playerId === 'p_sus');
  assert.ok(sus);
  assert.equal(sus.room, 'AB12CD');
  assert.equal(sus.nodeOrigin, 'https://game.example.com');
  assert.equal(sus.team, 'T');
  assert.equal(sus.myTeam, 'CT');
  assert.deepEqual(formatCombatSummary(sus), { kills: 12, deaths: 0, assists: 1, headshots: 11, kd: 12, hsPct: 92 });

  // Later snapshot updates peak stats without losing earlier peaks
  recordRecentMatchPlayers({
    players: [
      { id: 'p_me', name: 'Me', bot: false, team: 'CT', kills: 6, deaths: 5, assists: 1, headshots: 2 },
      { id: 'p_sus', name: '测试玩家甲', bot: false, team: 'T', kills: 18, deaths: 1, assists: 2, headshots: 17 },
    ],
    selfId: 'p_me',
    room: 'AB12CD',
    mapId: 'de_dust2',
    mode: 'deathmatch',
    nodeOrigin: 'https://game.example.com',
    now: t0 + 30_000,
    storage,
  });

  const updated = readRecentPlayers({ storage, now: t0 + 60_000 });
  assert.equal(updated[0].playerId, 'p_sus', 'most recently updated player sorts first');
  assert.equal(updated[0].kills, 18);
  assert.equal(updated[0].headshots, 17);

  // Mark target reported and verify persistence
  markTargetReported(updated[0].key, 'RPT-ABCD1234', { storage, now: t0 + 65_000 });
  const reported = readReportedTargets({ storage, now: t0 + 70_000 });
  assert.equal(reported[updated[0].key]?.reportId, 'RPT-ABCD1234');

  // Expired encounters (> 7 days) are automatically pruned
  const expired = readRecentPlayers({ storage, now: t0 + RECENT_PLAYER_TTL_MS + 120_000 });
  assert.equal(expired.length, 0);

  // Cap at MAX_RECENT_PLAYERS (40)
  for (let i = 0; i < MAX_RECENT_PLAYERS + 10; i++) {
    recordRecentMatchPlayers({
      players: [
        { id: 'p_me', name: 'Me', bot: false, team: 'CT' },
        { id: `p_${i}`, name: `Player${i}`, bot: false, team: 'T', kills: i, deaths: 1, headshots: 0 },
      ],
      selfId: 'p_me',
      room: `RM${String(i).padStart(4, '0')}`,
      mapId: 'de_mirage',
      mode: 'defuse',
      now: t0 + i * 1000,
      storage,
    });
  }
  const capped = readRecentPlayers({ storage, now: t0 + 100_000 });
  assert.equal(capped.length, MAX_RECENT_PLAYERS);
  assert.equal(capped[0].name, `Player${MAX_RECENT_PLAYERS + 9}`);
});

test('report-store resolves private UID/IP server-side, blocks self/duplicate/spam reports, persists to disk, and aggregates suspects with ban status', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cs2-report-test-'));
  const reportFile = path.join(dir, 'player-reports.json');
  const banFile = path.join(dir, 'ac-bans.json');
  try {
    const telemetryLogs = [];
    const banStore = createBanStore({ filePath: banFile, nodeId: 'wenzhou' });
    const store = createReportStore({
      filePath: reportFile,
      nodeId: 'wenzhou',
      onReport: (ev) => telemetryLogs.push(ev),
    });

    const t0 = 1_796_800_000_000;
    const suspectIpHash = 'ab1234cd5678';
    const suspectBanIp = clusterIpHash('203.0.113.47');

    // Worker pushes encounter join + anti-cheat + session end telemetry
    store.indexTelemetryEvent({
      k: 'enc',
      r: 'AB12CD',
      pid: 'p_cheater',
      uid: 'toid_v1_suspect_01',
      iph: suspectIpHash,
      biph: suspectBanIp,
      nm: '测试玩家甲',
      m: 'de_dust2',
      md: 'deathmatch',
    }, t0);
    store.indexTelemetryEvent({
      k: 'ac',
      r: 'AB12CD',
      uid: 'toid_v1_suspect_01',
      iph: suspectIpHash,
      nm: '测试玩家甲',
      m: 'de_dust2',
      md: 'deathmatch',
      rule: 'CLIENT_TRANSPORT_HOOK',
    }, t0 + 5000);
    store.indexTelemetryEvent({
      k: 'sess',
      r: 'AB12CD',
      uid: 'toid_v1_suspect_01',
      iph: suspectIpHash,
      nm: '测试玩家甲',
      m: 'de_dust2',
      md: 'deathmatch',
      kills: 24,
      deaths: 1,
      hs: 23,
    }, t0 + 10_000);

    // 1. Validation: missing reason rejected
    const badReason = store.submitReport({
      reporterUid: 'toid_v1_rep1',
      reporterName: '普通玩家1',
      targetPlayerId: 'p_cheater',
      targetName: '测试玩家甲',
      room: 'AB12CD',
      reasons: ['nonexistent_reason'],
      now: t0 + 20_000,
    });
    assert.equal(badReason.ok, false);
    assert.equal(badReason.status, 400);
    assert.equal(badReason.code, 'MISSING_REASON');

    // 2. Self-report blocked via server-resolved UID
    const selfRep = store.submitReport({
      reporterUid: 'toid_v1_suspect_01',
      reporterName: '测试玩家甲',
      targetPlayerId: 'p_cheater',
      targetName: '测试玩家甲',
      room: 'AB12CD',
      reasons: ['aimbot'],
      now: t0 + 21_000,
    });
    assert.equal(selfRep.ok, false);
    assert.equal(selfRep.code, 'SELF_REPORT');

    // 3. Valid report by Reporter 1 succeeds without leaking private UID/IP in response
    const r1 = store.submitReport({
      reporterUid: 'toid_v1_rep1',
      reporterName: '普通玩家1',
      reporterIpHash: '111111111111',
      reporterBanIpHash: clusterIpHash('203.0.113.10'),
      targetPlayerId: 'p_cheater',
      targetName: '测试玩家甲',
      room: 'AB12CD',
      mapId: 'de_dust2',
      mode: 'deathmatch',
      reasons: ['aimbot', 'wallhack'],
      note: '隔墙提前锁头，24杀23爆头',
      clientStats: { kills: 24, deaths: 1, assists: 0, headshots: 23 },
      now: t0 + 30_000,
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.status, 201);
    assert.match(r1.reportId, /^RPT-[A-F0-9]{8}$/);
    assert.equal(r1.resolved, true);
    assert.equal('targetUid' in r1, false, 'private target UID must never be returned to client');
    assert.equal('targetBanIpHash' in r1, false, 'private IP hash must never be returned to client');
    assert.equal(telemetryLogs.length, 1);
    assert.equal(telemetryLogs[0].k, 'report');

    // 4. Duplicate report from same reporter within 24h returns 409 ALREADY_REPORTED
    const dup = store.submitReport({
      reporterUid: 'toid_v1_rep1',
      reporterName: '普通玩家1',
      targetPlayerId: 'p_cheater',
      targetName: '测试玩家甲',
      room: 'AB12CD',
      reasons: ['silent_aim'],
      now: t0 + 40_000,
    });
    assert.equal(dup.ok, false);
    assert.equal(dup.status, 409);
    assert.equal(dup.code, 'ALREADY_REPORTED');
    assert.equal(dup.reportId, r1.reportId);

    // 5. Second distinct reporter reports the same suspect (matched by room+name fallback)
    const r2 = store.submitReport({
      reporterUid: 'toid_v1_rep2',
      reporterName: '普通玩家2',
      reporterIpHash: '222222222222',
      reporterBanIpHash: clusterIpHash('203.0.113.20'),
      targetName: '测试玩家甲',
      room: 'AB12CD',
      reasons: ['aimbot'],
      now: t0 + 50_000,
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.resolved, true);

    // 6. Inspect returns aggregated suspect leaderboard with real UID, banIpHash, AC rules, uniqueReporters=2
    const view = store.inspect({ banStore, now: t0 + 60_000 });
    assert.equal(view.meta.totalReports, 2);
    assert.equal(view.meta.openReports, 2);
    assert.equal(view.suspects.length, 1);
    const top = view.suspects[0];
    assert.equal(top.targetUid, 'toid_v1_suspect_01');
    assert.equal(top.targetBanIpHash, suspectBanIp);
    assert.equal(top.uniqueReporters, 2);
    assert.equal(top.totalReports, 2);
    assert.equal(top.reasons.aimbot, 2);
    assert.equal(top.reasons.wallhack, 1);
    assert.deepEqual(top.acRules, ['CLIENT_TRANSPORT_HOOK']);
    assert.equal(top.maxKd, 24);
    assert.equal(top.maxHsPct, 96);
    assert.equal(top.alreadyBanned, false);

    // 7. After banning suspect in banStore & resolving reports, inspect reflects alreadyBanned=true & openReports=0
    banStore.recordBan({ uid: 'toid_v1_suspect_01', ipHash: suspectBanIp, reason: 'MANUAL_BAN', days: 30, now: t0 + 70_000 });
    const res = store.resolveReports({ uid: 'toid_v1_suspect_01', status: 'banned', resolutionNote: '实锤外挂已封30天', now: t0 + 71_000 });
    assert.equal(res.updated, 2);
    const viewAfter = store.inspect({ banStore, now: t0 + 72_000 });
    assert.equal(viewAfter.meta.openReports, 0);
    assert.equal(viewAfter.suspects[0].alreadyBanned, true);

    // 8. Rate-limit guard blocks reporter spamming > 6 reports in 10 min
    for (let i = 0; i < 6; i++) {
      const okRep = store.submitReport({
        reporterUid: 'toid_v1_spammer',
        targetPlayerId: `p_target_${i}`,
        targetName: `Target${i}`,
        room: `RM000${i}`,
        reasons: ['griefing'],
        now: t0 + 80_000 + i * 1000,
      });
      assert.equal(okRep.ok, true);
    }
    const throttled = store.submitReport({
      reporterUid: 'toid_v1_spammer',
      targetPlayerId: 'p_target_99',
      targetName: 'Target99',
      room: 'RM0099',
      reasons: ['griefing'],
      now: t0 + 90_000,
    });
    assert.equal(throttled.ok, false);
    assert.equal(throttled.status, 429);
    assert.equal(throttled.code, 'RATE_LIMITED');

    // 8b. Forged unverified reporterUid rotation from the same IP cannot bypass 24h dedup or rate limit
    const attackerIp = clusterIpHash('198.51.100.77');
    const spoof1 = store.submitReport({
      reporterUid: 'fake_uid_1',
      reporterIpHash: 'aaaa1111aaaa1111',
      reporterBanIpHash: attackerIp,
      reporterVerified: false,
      targetPlayerId: 'p_cheater',
      targetName: '测试玩家甲',
      room: 'AB12CD',
      reasons: ['aimbot'],
      now: t0 + 91_000,
    });
    assert.equal(spoof1.ok, true);
    const spoofDup = store.submitReport({
      reporterUid: 'fake_uid_2_rotated',
      reporterIpHash: 'aaaa1111aaaa1111',
      reporterBanIpHash: attackerIp,
      reporterVerified: false,
      targetPlayerId: 'p_cheater',
      targetName: '测试玩家甲',
      room: 'AB12CD',
      reasons: ['wallhack'],
      now: t0 + 92_000,
    });
    assert.equal(spoofDup.ok, false);
    assert.equal(spoofDup.code, 'ALREADY_REPORTED');

    // 9. Disk persistence survives restart
    store.persistNow();
    const reloaded = createReportStore({ filePath: reportFile, nodeId: 'wenzhou' });
    const reloadedView = reloaded.inspect({ banStore, now: t0 + 95_000 });
    assert.equal(reloadedView.meta.totalReports, 9);
    assert.equal(reloadedView.suspects[0].targetUid, 'toid_v1_suspect_01');

    store.close();
    reloaded.close();
    banStore.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('report association keeps same-nickname identities and session evidence separate', () => {
  const store = createReportStore({ persist: false });
  const now = Date.now();
  store.indexTelemetryEvent({ k: 'enc', r: 'AB12CD', pid: 'p1', uid: 'old-uid', nm: '同名' }, now);
  store.indexTelemetryEvent({ k: 'sess', r: 'AB12CD', pid: 'p1', uid: 'old-uid', nm: '同名', cmb: { k: 12, d: 2, hs: 10 } }, now);
  store.indexTelemetryEvent({ k: 'enc', r: 'AB12CD', pid: 'p2', uid: 'new-uid', nm: '同名' }, now);
  function submit(playerId) {
    return store.submitReport({ reporterUid: 'reporter-' + playerId, targetPlayerId: playerId, targetName: '同名',
      room: 'AB12CD', reasons: ['aimbot'], now });
  }
  assert.equal(submit('p1').resolved, true);
  assert.equal(submit('p2').resolved, true);
  assert.equal(submit('unseen').resolved, false);
  const reports = store.forModeration(now);
  assert.equal(reports[0].uid, 'old-uid');
  assert.equal(reports[0].serverStats.headshots, 10);
  assert.equal(reports[1].uid, 'new-uid');
  assert.equal(reports[1].serverStats, null);
  assert.equal(reports[2].uid, '');
});

test('production sess/ac events without pid enrich byRoomPid by uid without leaking across same-nickname players', () => {
  const store = createReportStore({ persist: false });
  const now = Date.now();
  store.indexTelemetryEvent({ k: 'enc', r: 'RM01', pid: 'p1', uid: 'uid-alpha', nm: '重名', biph: '11111111111111111111' }, now);
  store.indexTelemetryEvent({ k: 'enc', r: 'RM01', pid: 'p2', uid: 'uid-beta', nm: '重名', biph: '22222222222222222222' }, now + 10);
  // Real production sess/ac events omit pid and only include r + uid + nm.
  store.indexTelemetryEvent({ k: 'sess', r: 'RM01', uid: 'uid-alpha', nm: '重名', cmb: { k: 18, d: 2, hs: 15 } }, now + 20);
  store.indexTelemetryEvent({ k: 'ac', r: 'RM01', uid: 'uid-alpha', nm: '重名', rule: 'PSILENT_VSPIKE', sev: 2 }, now + 30);

  const rAlpha = store.submitReport({
    reporterUid: 'rep-1', targetPlayerId: 'p1', targetName: '重名', room: 'RM01', reasons: ['aimbot'], now: now + 40,
  });
  const rBeta = store.submitReport({
    reporterUid: 'rep-2', targetPlayerId: 'p2', targetName: '重名', room: 'RM01', reasons: ['aimbot'], now: now + 41,
  });
  assert.equal(rAlpha.ok, true);
  assert.equal(rBeta.ok, true);
  const reports = store.forModeration(now + 50);
  const alphaReport = reports.find((r) => r.uid === 'uid-alpha');
  const betaReport = reports.find((r) => r.uid === 'uid-beta');
  assert.equal(alphaReport.serverStats?.headshots, 15);
  assert.deepEqual(alphaReport.rules, ['PSILENT_VSPIKE']);
  assert.equal(betaReport.serverStats, null);
  assert.deepEqual(betaReport.rules, []);
});

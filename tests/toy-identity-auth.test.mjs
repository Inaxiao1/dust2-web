import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { createToyIdentityVerifier, DEFAULT_TOY_ISSUER } from '../server/toy-identity-verifier.js';
import { ToyIdentity } from '../scripts/maps/mode-ui/toy-identity.js';
import { CLIENT_BUILD, RULES_VERSION, ASSET_VERSION } from '../shared/online-build.js';

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function makeEcKeypair(kid) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' };
  return { kid, jwk, publicKey, privateKey };
}

function signEs256Jwt(payload, { privateKey, kid, alg = 'ES256' }) {
  const header = { typ: 'JWT', alg, ...(kid ? { kid } : {}) };
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(payload));
  const sig = crypto.sign('sha256', Buffer.from(`${h}.${p}`, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${h}.${p}.${b64url(sig)}`;
}

test('ES256 JWKS verifier validates valid JWTs, rejects tampered/expired/wrong-aud/wrong-alg, and rotates JWKS on unknown kid', async () => {
  const kp1 = makeEcKeypair('prod-20261207');
  const kp2 = makeEcKeypair('prod-20261215');
  let activeKeys = [kp1.jwk];
  let fetchCount = 0;

  const verifier = createToyIdentityVerifier({
    toyId: '60036873452544',
    mode: 'optional',
    unknownKidCooldownMs: 0,
    fetchImpl: async () => {
      fetchCount++;
      return { ok: true, status: 200, json: async () => ({ keys: activeKeys }) };
    },
  });

  const nowMs = 1_796_820_000_000;
  const nowSec = Math.floor(nowMs / 1000);

  // 1. Valid JWT succeeds
  const validJwt = signEs256Jwt({
    iss: DEFAULT_TOY_ISSUER,
    aud: 'toy:60036873452544',
    sub: 'toid_v1_real_player_001',
    exp: nowSec + 600,
    jti: 'jti-abc-1',
  }, kp1);
  const okRes = await verifier.verifyToken(validJwt, { now: nowMs });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.sub, 'toid_v1_real_player_001');
  assert.equal(okRes.jti, 'jti-abc-1');
  assert.equal(fetchCount, 1);

  // 2. Tampered payload rejected
  const parts = validJwt.split('.');
  const forgedPayload = b64url(JSON.stringify({
    iss: DEFAULT_TOY_ISSUER,
    aud: 'toy:60036873452544',
    sub: 'toid_v1_admin_spoof',
    exp: nowSec + 600,
  }));
  const forgedRes = await verifier.verifyToken(`${parts[0]}.${forgedPayload}.${parts[2]}`, { now: nowMs });
  assert.equal(forgedRes.ok, false);
  assert.equal(forgedRes.code, 'BAD_SIGNATURE');

  // 3. Expired token rejected
  const expiredJwt = signEs256Jwt({
    iss: DEFAULT_TOY_ISSUER,
    aud: 'toy:60036873452544',
    sub: 'toid_v1_old',
    exp: nowSec - 120,
  }, kp1);
  const expRes = await verifier.verifyToken(expiredJwt, { now: nowMs });
  assert.equal(expRes.ok, false);
  assert.equal(expRes.code, 'EXPIRED');

  // 4. Wrong audience (another Toy ID) rejected
  const wrongAudJwt = signEs256Jwt({
    iss: DEFAULT_TOY_ISSUER,
    aud: 'toy:54263300497408',
    sub: 'toid_v1_other_game',
    exp: nowSec + 600,
  }, kp1);
  const audRes = await verifier.verifyToken(wrongAudJwt, { now: nowMs });
  assert.equal(audRes.ok, false);
  assert.equal(audRes.code, 'BAD_AUD');

  // 5. alg=none rejected
  const noneJwt = `${b64url(JSON.stringify({ alg: 'none' }))}.${parts[1]}.${parts[2]}`;
  const algRes = await verifier.verifyToken(noneJwt, { now: nowMs });
  assert.equal(algRes.ok, false);
  assert.equal(algRes.code, 'BAD_ALG');

  // 6. Key rotation: unknown kid triggers JWKS refresh and verifies seamlessly
  activeKeys = [kp1.jwk, kp2.jwk];
  const rotatedJwt = signEs256Jwt({
    iss: DEFAULT_TOY_ISSUER,
    aud: 'toy:60036873452544',
    sub: 'toid_v1_rotated_user',
    exp: nowSec + 600,
  }, kp2);
  const rotRes = await verifier.verifyToken(rotatedJwt, { now: nowMs });
  assert.equal(rotRes.ok, true);
  assert.equal(rotRes.sub, 'toid_v1_rotated_user');
  assert.equal(rotRes.kid, 'prod-20261215');
  assert.equal(fetchCount, 2);
});

test('ToyIdentity.getIdentityToken caches valid tokens, auto-refreshes near expiry, and degrades gracefully when unsupported', async () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); },
    removeItem: (k) => { mem.delete(k); },
  };
  let sdkCalls = 0;
  let nextExpirySec = Math.floor(Date.now() / 1000) + 600;
  const fakeSdk = {
    isSupport: async () => true,
    getUserProfile: async () => ({ toyOpenId: 'toid_v1_client_1', nickname: '测试玩家' }),
    getIdentityToken: async () => {
      sdkCalls++;
      return { token: `eyJhbGciOiJFUzI1NiJ9.payload_${sdkCalls}.sig`, expiresAt: nextExpirySec };
    },
  };

  const identity = new ToyIdentity({ sdk: fakeSdk, storage });
  identity._sessionStorage = storage;
  await identity.init();
  const t1 = await identity.getIdentityToken();
  const t2 = await identity.getIdentityToken();
  assert.equal(t1, t2, 'second call reuses fresh cached token');
  assert.equal(sdkCalls, 1);

  // Force refresh fetches a new token
  const t3 = await identity.getIdentityToken({ forceRefresh: true });
  assert.notEqual(t3, t1);
  assert.equal(sdkCalls, 2);

  // Unsupported environment caches unsupported flag and returns null without throwing
  let unsupCalls = 0;
  const unsupIdentity = new ToyIdentity({
    sdk: {
      isSupport: async () => true,
      getIdentityToken: async () => {
        unsupCalls++;
        throw Object.assign(new Error('[ToySDK] getIdentityToken is unsupported for this Toy'), { type: 'unsupported' });
      },
    },
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  unsupIdentity._sessionStorage = null;
  assert.equal(await unsupIdentity.getIdentityToken(), null);
  assert.equal(await unsupIdentity.getIdentityToken(), null);
  assert.equal(unsupCalls, 1, 'unsupported state is memoized per session to avoid error spam');
});

function wsConnectAndSend(url, payload) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('ws timeout')); }, 8000);
    ws.once('error', (err) => { clearTimeout(timer); reject(err); });
    ws.once('open', () => ws.send(JSON.stringify(payload)));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'welcome' || msg.type === 'error') {
        clearTimeout(timer);
        resolve({ ws, msg });
      }
    });
  });
}

test('gateway enforces optional -> hot-reloaded enforce ES256 JWKS auth, overrides spoofed playerUid on ban checks, and verifies report authors', async () => {
  const kp = makeEcKeypair('qa-k1');
  const jwksSrv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [kp.jwk] }));
  });
  await new Promise((r) => jwksSrv.listen(0, '127.0.0.1', r));
  const jwksPort = jwksSrv.address().port;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs2-jwks-e2e-'));
  const clusterCfgFile = path.join(tmpDir, 'cluster-config.json');
  const banFile = path.join(tmpDir, 'ac-bans.json');
  const reportFile = path.join(tmpDir, 'reports.json');
  fs.writeFileSync(clusterCfgFile, JSON.stringify({ version: 1, identityMode: 'optional', nodes: [] }));

  let child = null;
  const sockets = [];
  try {
    child = spawn(process.execPath, ['server/performance-maps.js'], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
      env: {
        ...process.env,
        PORT: '0',
        PERF_HOST: '127.0.0.1',
        PERF_WARM_SHARDS: '0',
        PERF_CLUSTER_CONFIG: clusterCfgFile,
        PERF_AC_BAN_FILE: banFile,
        PERF_REPORT_FILE: reportFile,
        PERF_TOY_ID: '60036873452544',
        PERF_TOY_JWKS_URL: `http://127.0.0.1:${jwksPort}/jwks`,
        PERF_TOY_IDENTITY_MODE: 'optional',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const t = setTimeout(() => reject(new Error('gateway boot timeout: ' + buf)), 10_000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString();
        const m = /127\.0\.0\.1:(\d+)\/perf\//.exec(buf);
        if (m) { clearTimeout(t); resolve(Number(m[1])); }
      });
      child.stderr.on('data', (chunk) => { buf += chunk.toString(); });
      child.once('exit', (code) => { clearTimeout(t); reject(new Error('gateway exited ' + code + ': ' + buf)); });
    });

    const base = `http://127.0.0.1:${port}`;
    const cfg = await fetch(`${base}/perf/play/de_dust2/private-map.json`).then((r) => r.json());
    const baseJoin = {
      type: 'join',
      clientBuild: CLIENT_BUILD,
      rulesVersion: RULES_VERSION,
      assetVersion: ASSET_VERSION,
      mapId: cfg.mapId,
      mapSignature: cfg.mapSignature,
      physicsSha256: cfg.physicsSha256,
      mode: 'deathmatch',
      bots: 0,
      movementProtocol: 1,
      shotProtocol: 1,
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const legitJwt = signEs256Jwt({
      iss: DEFAULT_TOY_ISSUER,
      aud: 'toy:60036873452544',
      sub: 'toid_v1_verified_good',
      exp: nowSec + 600,
    }, kp);
    const bannedJwt = signEs256Jwt({
      iss: DEFAULT_TOY_ISSUER,
      aud: 'toy:60036873452544',
      sub: 'toid_v1_verified_cheater',
      exp: nowSec + 600,
    }, kp);

    // 1. Optional mode: unauthenticated guest allowed
    const g1 = await wsConnectAndSend(`ws://127.0.0.1:${port}/perf/play/de_dust2/ws`, {
      ...baseJoin,
      name: 'GuestPlayer',
      playerUid: 'GUEST-12345',
    });
    sockets.push(g1.ws);
    assert.equal(g1.msg.type, 'welcome');

    // 2. Ban real verified cheater UID, then try joining with spoofed playerUid='GUEST-FAKE' + real cheater JWT -> BLOCKED!
    await fetch(`${base}/perf/internal/bans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: 'toid_v1_verified_cheater', days: 30, reason: 'TEST_BAN' }),
    });
    const spoofed = await wsConnectAndSend(`ws://127.0.0.1:${port}/perf/play/de_dust2/ws`, {
      ...baseJoin,
      name: 'SneakyCheater',
      playerUid: 'GUEST-FAKE',
      identityToken: bannedJwt,
    });
    sockets.push(spoofed.ws);
    assert.equal(spoofed.msg.type, 'error');
    assert.equal(spoofed.msg.code, 'ANTICHEAT_BANNED', 'verified JWT sub overrides spoofed playerUid for ban check');

    // 3. Report with verified JWT overrides reporterUid & marks verified=true
    const repRes = await fetch(`${base}/perf/api/reports`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reporterUid: 'GUEST-SPOOFED',
        reporterName: '正义玩家',
        identityToken: legitJwt,
        targetName: 'GuestPlayer',
        room: g1.msg.room,
        reasons: ['aimbot'],
      }),
    }).then((r) => r.json());
    assert.equal(repRes.ok, true);
    const repInspect = await fetch(`${base}/perf/internal/reports`).then((r) => r.json());
    assert.equal(repInspect.reports[0].reporter.uid, 'toid_v1_verified_good');
    assert.equal(repInspect.reports[0].reporter.verified, true);

    // 4. Hot-reload cluster-config.json to identityMode='enforce' (zero restart!)
    fs.writeFileSync(clusterCfgFile, JSON.stringify({ version: 2, identityMode: 'enforce', nodes: [] }));
    const reloadRes = await fetch(`${base}/perf/internal/reload-config`, { method: 'POST' }).then((r) => r.json());
    assert.equal(reloadRes.ok, true);

    // 5. Enforce mode blocks unauthenticated headless spy bot immediately
    const botJoin = await wsConnectAndSend(`ws://127.0.0.1:${port}/perf/play/de_dust2/ws`, {
      ...baseJoin,
      name: 'HUD Observer',
      playerUid: 'simple-weapon-1234',
    });
    sockets.push(botJoin.ws);
    assert.equal(botJoin.msg.type, 'error');
    assert.equal(botJoin.msg.code, 'TOY_AUTH_REQUIRED');

    // 6. Enforce mode allows valid signed Toy JWT!
    const goodJoin = await wsConnectAndSend(`ws://127.0.0.1:${port}/perf/play/de_dust2/ws`, {
      ...baseJoin,
      name: 'RealBiliPlayer',
      playerUid: 'ignored_client_uid',
      identityToken: legitJwt,
    });
    sockets.push(goodJoin.ws);
    assert.equal(goodJoin.msg.type, 'welcome');

    // 7. Health endpoint exposes real identityAuth stats
    const health = await fetch(`${base}/perf/health`).then((r) => r.json());
    assert.equal(health.identityAuth.mode, 'enforce');
    assert.equal(health.identityAuth.jwksReady, true);
    assert.ok(health.identityAuth.verifiedJoins >= 2);
    assert.ok(health.identityAuth.rejectedJoins >= 1);
    assert.equal(health.identityAuth.verifiedReports, 1);
  } finally {
    for (const s of sockets) { try { s.terminate(); } catch {} }
    if (child) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((r) => child.once('close', r)),
        new Promise((r) => setTimeout(() => { try { child.kill('SIGKILL'); } catch {} r(); }, 3000)),
      ]);
    }
    jwksSrv.closeAllConnections?.();
    await new Promise((r) => jwksSrv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

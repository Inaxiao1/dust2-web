import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

import { computeSideVisibleEnemies, maskHiddenEnemy, HIDDEN_Y, VISIBILITY_GRACE_MS } from '../server/visibility-culling.js';
import { snapshotForSide } from '../server/snapshot-view.js';
import { createAntiCheat, CLIENT_AC_FLAGS } from '../server/anti-cheat.js';
import { createBanStore, clusterIpHash, formatBanRemaining, setProtectedInfraIps, DEFAULT_BAN_MS, DAY_MS } from '../server/ban-store.js';
import { encodeInputEnvelope, decodeInputEnvelope, isInputEnvelope, hexToKeyBytes } from '../shared/input-envelope.js';
import { encodeDeltaSnapshot } from '../shared/snapshot-delta.js';
import { interpolatePlayer } from '../shared/player-timeline.js';
import { AimAssist } from '../shared/aim-assist.js';
import { MatchView } from '../client/match-view.js';
import { GameControls } from '../client/controls.js';
import { createClientIntegrity } from '../client/integrity.js';
import { GameRoom } from '../server/game.js';
import { movementNoise } from '../server/bot-hearing.js';
import { startGameServer } from '../server/index.js';
import { initPhysics } from '../shared/physics.js';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMockRoom({ losFn = () => false, phase = 'live', players = [], bomb = null, mode = 'defuse' } = {}) {
  const map = new Map(players.map((p) => [p.id, p]));
  return {
    mode,
    match: { status: 'live' },
    round: { number: 1, phase },
    players: map,
    bomb: bomb || { state: 'carried', carrierId: players.find((p) => p.team === 'T')?.id || null, x: 50, y: 0, z: 50 },
    visibleToBot: losFn,
    privateMap: { world: { clearSight: losFn } },
  };
}

function makePlayer(id, team, overrides = {}) {
  return {
    id,
    seat: 0,
    lifeId: 1,
    name: id,
    team,
    teamId: team === 'CT' ? 'A' : 'B',
    bot: false,
    agentId: team === 'CT' ? 'ct-sas' : 't-phoenix',
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: 0,
    pitch: 0,
    crouch: false,
    grounded: true,
    alive: true,
    health: 100,
    armor: 100,
    helmet: true,
    weapon: team === 'CT' ? 'm4a1' : 'ak47',
    skinId: 'ak47-vanilla',
    slot: 1,
    ammo: 30,
    reserve: 90,
    kills: 2,
    deaths: 1,
    assists: 0,
    headshots: 1,
    money: 4000,
    hasBomb: false,
    ...overrides,
  };
}

test('visibility culling masks occluded enemies, carried bomb for CT, and keeps delta bytes at zero while hidden', () => {
  const ct = makePlayer('ct1', 'CT', { x: 0, y: 0, z: 0, yaw: 0 });
  const tHidden = makePlayer('t1', 'T', { x: 42.5, y: 1.2, z: -18.4, vx: 4.5, vz: -2.1, health: 37, weapon: 'awp', hasBomb: true });
  const tVisible = makePlayer('t2', 'T', { x: 0, y: 0, z: -12, health: 85, weapon: 'ak47' });
  const room = makeMockRoom({
    players: [ct, tHidden, tVisible],
    bomb: { state: 'carried', carrierId: 't1', x: 42.5, y: 1.2, z: -18.4, progress: 0 },
    losFn: (_from, to) => Math.hypot(to.x - tVisible.x, to.z - tVisible.z) < 2,
  });

  const visIds = computeSideVisibleEnemies(room, 'CT', 1000);
  assert.equal(visIds.has('t2'), true);
  assert.equal(visIds.has('t1'), false);

  const rawSnap = {
    type: 'snapshot',
    room: 'TEST',
    time: 1000,
    mode: 'defuse',
    radarBySide: { CT: [], T: [] },
    ctSpottedBomb: false,
    bomb: room.bomb,
    events: [],
    weaponRequests: [],
    players: [ct, tHidden, tVisible],
  };

  const ctSnap1 = snapshotForSide(rawSnap, 'CT', { visibleEnemyIds: visIds, maskEnemy: maskHiddenEnemy });
  // Preserves exact array length (zero array-length side-channel).
  assert.equal(ctSnap1.players.length, 3);
  const maskedT1 = ctSnap1.players.find((p) => p.id === 't1');
  assert.equal(maskedT1.visible, false);
  assert.equal(maskedT1.y, HIDDEN_Y);
  assert.equal(maskedT1.x, 0);
  assert.equal(maskedT1.z, 0);
  assert.equal(maskedT1.vx, 0);
  assert.equal(maskedT1.health, 100); // real health 37 not leaked
  assert.equal(maskedT1.hasBomb, false);
  assert.equal(maskedT1.kills, 2); // scoreboard metadata preserved
  // Carried bomb position & carrierId must not leak to CT.
  assert.equal(ctSnap1.bomb.carrierId, null);
  assert.equal(ctSnap1.bomb.y, HIDDEN_Y);

  // Move hidden enemy across the map; next delta snapshot must emit ZERO patch for t1.
  tHidden.x = 55.2;
  tHidden.z = -30.1;
  tHidden.health = 12;
  const ctSnap2 = snapshotForSide({ ...rawSnap, time: 1067 }, 'CT', { visibleEnemyIds: visIds, maskEnemy: maskHiddenEnemy });
  const delta = encodeDeltaSnapshot(ctSnap2, ctSnap1);
  assert.equal((delta.p || []).some((patch) => patch.id === 't1'), false);
});

test('visibility culling preserves 360-deg visibility, sticky 300ms hysteresis, velocity peek lookahead, and instant snap on reappear', () => {
  const ct = makePlayer('ct1', 'CT', { x: 0, y: 0, z: 0, yaw: 0 }); // facing -Z
  // Enemy behind CT (+Z) with clear LOS must still be visible (no 180-deg turn pop-in).
  const tBehind = makePlayer('tBehind', 'T', { x: 0, y: 0, z: 10 });
  // Enemy moving around a corner at x=2 -> predicted x=2.9 clears wall at x >= 2.5
  const tPeeker = makePlayer('tPeeker', 'T', { x: 2.0, y: 0, z: -10, vx: 5.0, vz: 0 });
  let wallBlocking = false;
  const room = makeMockRoom({
    players: [ct, tBehind, tPeeker],
    losFn: (_from, to) => {
      if (Math.abs(to.z - 10) < 2) return !wallBlocking;
      // Wall blocks x < 2.6 at z = -10, open for x >= 2.6
      if (Math.abs(to.z + 10) < 2) return to.x >= 2.6;
      return true;
    },
  });

  const vis1 = computeSideVisibleEnemies(room, 'CT', 2000);
  assert.equal(vis1.has('tBehind'), true, 'clear-LOS enemy behind observer remains visible for instant 180 flicks');
  assert.equal(vis1.has('tPeeker'), true, 'moving enemy peeking corner becomes visible early via velocity lookahead');

  // Block LOS to tBehind: must remain visible during 300ms sticky grace window, then cull after grace expires.
  wallBlocking = true;
  assert.equal(computeSideVisibleEnemies(room, 'CT', 2000 + VISIBILITY_GRACE_MS - 10).has('tBehind'), true);
  assert.equal(computeSideVisibleEnemies(room, 'CT', 2000 + VISIBILITY_GRACE_MS + 50).has('tBehind'), false);

  // Interpolation must snap instantly on reappear (never lerp from y = -9999).
  const hiddenPose = maskHiddenEnemy(tBehind);
  const shownPose = { ...tBehind, visible: true };
  const mid = interpolatePlayer(hiddenPose, shownPose, 0.5);
  assert.equal(mid.y, 0);
  assert.equal(mid.z, 10);

  // AimAssist must ignore hidden placeholders.
  const assist = new AimAssist();
  const out = assist.step({
    now: 2500, dt: 0.016, yaw: 0, pitch: 0, origin: { x: 0, y: 1.62, z: 0 },
    self: ct, players: [hiddenPose], weapon: { slot: 1, zoomStyle: 'none' },
    active: true, intent: true, snapshotAge: 10, visible: () => true,
  });
  assert.deepEqual(out, { yaw: 0, pitch: 0 });

  // Death camera falls back cleanly to killerOrigin when killer is masked.
  const mv = new MatchView();
  const deadSelf = { ...ct, alive: false };
  mv.update(deadSelf, {
    mode: 'defuse',
    round: { number: 1, phase: 'live' },
    players: [deadSelf, hiddenPose],
    events: [{ type: 'kill', victimId: 'ct1', killerId: 'tBehind', killerOrigin: { x: 0, y: 0, z: 10 } }],
  }, 3000);
  const cam = mv.deathCamera(3850);
  assert.ok(Number.isFinite(cam.yaw) && Number.isFinite(cam.pitch));
  assert.ok(Math.abs(Math.abs(cam.yaw) - Math.PI) < 0.05, 'death camera turns toward killerOrigin at +Z');
});

test('anti-cheat catches exact Attachment-1 compensateMove continuous silent aim and triggers kick + temp ban', () => {
  const events = [];
  let kickedInfo = null;
  const ac = createAntiCheat({ mapId: 'de_dust2', enforceMode: 'soft', emitEvent: (ev) => events.push(ev) });
  const player = makePlayer('cheater1', 'CT', { x: 0, y: 0, z: 0 });
  ac.startSession({
    playerId: player.id,
    uid: 'uid_cheater_1',
    ipHash: 'aabbccddeeff',
    name: 'CheatTest',
    room: 'AC01',
    mode: 'defuse',
    touchMode: false,
    onKick: (info) => { kickedInfo = info; },
  });

  // Replay Attachment 1 lines 258-270 exact compensateMove rotation across 9 ticks while holding W (f=1, r=0) and firing.
  const camYaw = 0.0;
  const targetYaws = [0.0, 0.28, -0.15, 0.42, 0.05, 0.35, -0.22, 0.48, 0.10, 0.40];
  let now = 10000;
  for (let i = 0; i < targetYaws.length; i++) {
    const newYaw = targetYaws[i];
    const dlt = camYaw - newYaw;
    const nf = Math.round((1 * Math.cos(dlt) + 0 * Math.sin(dlt)) * 1e3) / 1e3;
    const nr = Math.round((-1 * Math.sin(dlt) + 0 * Math.cos(dlt)) * 1e3) / 1e3;
    ac.onInput(player, { seq: i + 1, forward: nf, right: nr, yaw: newYaw, pitch: 0.02, fire: true, moves: [] }, null, now);
    now += 33;
  }

  assert.ok(events.some((e) => e.rule === 'MOVE_COMPENSATION_CHEAT'), 'MOVE_COMPENSATION_CHEAT must trigger');
  assert.ok(kickedInfo !== null, 'repeated deterministic cheat triggers auto-kick in soft mode');
  const ban = ac.checkBan({ uid: 'uid_cheater_1', ipHash: 'aabbccddeeff', now });
  assert.equal(ban.banned, true, 'kicked cheater receives temp ban');
});

test('anti-cheat catches pSilent V-spike and unsynced shot/move desync, while producing ZERO strikes on legit flicks & mobile touch', () => {
  const events = [];
  const ac = createAntiCheat({ mapId: 'de_dust2', enforceMode: 'soft', emitEvent: (ev) => events.push(ev) });
  const legit = makePlayer('legit1', 'CT');
  const mobile = makePlayer('mobile1', 'CT');
  const psilent = makePlayer('psilent1', 'T');
  ac.startSession({ playerId: legit.id, uid: 'u_legit', ipHash: '111111111111', name: 'LegitPro', room: 'R1' });
  ac.startSession({ playerId: mobile.id, uid: 'u_mob', ipHash: '222222222222', name: 'MobilePro', room: 'R1', touchMode: true });
  ac.startSession({ playerId: psilent.id, uid: 'u_psi', ipHash: '333333333333', name: 'SilentGuy', room: 'R1' });

  // 1. Legit pro: discrete WASD strafe + fast 35-deg flick shot that STAYS on target.
  let t = 20000;
  for (let i = 0; i < 6; i++) {
    ac.onInput(legit, { seq: i + 1, forward: 1, right: i % 2 ? 1 : 0, yaw: 0.0 + i * 0.02, pitch: 0, fire: false, moves: [] }, null, t);
    t += 33;
  }
  const flickYaw = 0.72; // ~35 deg flick
  const flickRes = ac.evaluateShot(legit, { yaw: flickYaw, pitch: 0.05, moves: [{ yaw: flickYaw, pitch: 0.05 }] }, null, t);
  assert.equal(flickRes.allow, true);
  // Stays near flickYaw after firing (human follow-through).
  for (let i = 0; i < 5; i++) {
    t += 33;
    ac.onInput(legit, { seq: 10 + i, forward: 0, right: 0, yaw: flickYaw + i * 0.01, pitch: 0.05, fire: false, moves: [] }, null, t);
  }
  assert.equal(ac.getSession(legit.id).risk, 0, 'legit fast flick must incur 0 risk');

  // 2. Mobile touch player: smooth analog joystick with independent camera panning
  //    AND 4-finger corner steering (counter-rotating left thumb smoothly while panning ~6 deg/tick).
  let tm = 20000;
  for (let i = 0; i < 20; i++) {
    const yaw = i * 0.105; // ~6 deg/tick smooth corner turn
    ac.onInput(mobile, {
      seq: i + 1,
      forward: Number(Math.cos(-yaw).toFixed(3)),
      right: Number((-Math.sin(-yaw)).toFixed(3)),
      yaw,
      pitch: 0,
      fire: false,
      moves: [],
    }, null, tm);
    tm += 33;
  }
  assert.equal(ac.getSession(mobile.id).risk, 0, 'mobile 4-finger smooth corner steering must incur 0 risk');

  // 3. Lone between-rAF 20-deg revolver flick must NOT be false-rejected;
  //    repeated unsynced silent aim (2nd shot) or extreme >= 28 deg single jump IS neutralized.
  const loneFlick = ac.evaluateShot(legit, { yaw: 0.35, pitch: 0, moves: [{ yaw: 0.0, pitch: 0 }] }, null, t + 500);
  assert.equal(loneFlick.allow, true, 'lone 20-deg between-frame revolver flick must never be rejected');
  const desync1 = ac.evaluateShot(psilent, { yaw: 0.35, pitch: 0, moves: [{ yaw: 0.0, pitch: 0 }] }, null, t);
  assert.equal(desync1.allow, true);
  const desync2 = ac.evaluateShot(psilent, { yaw: 0.35, pitch: 0, moves: [{ yaw: 0.0, pitch: 0 }] }, null, t + 200);
  assert.equal(desync2.allow, false);
  assert.equal(desync2.reason, 'ac_desync');
  const extremeDesync = ac.evaluateShot(psilent, { yaw: 0.55, pitch: 0, moves: [{ yaw: 0.0, pitch: 0 }] }, null, t + 400);
  assert.equal(extremeDesync.allow, false);
  assert.equal(extremeDesync.reason, 'ac_desync');

  // 4. Pure pSilent V-spike: baseline 0.0 (seq 4) -> fire at 0.35 (20 deg, seq 10) -> snap back to 0.005 (seq 11) 33ms later.
  let tp = 30000;
  for (let i = 0; i < 4; i++) {
    ac.onInput(psilent, { seq: i + 1, forward: 0, right: 0, yaw: 0.0, pitch: 0.0, fire: false, moves: [] }, null, tp);
    tp += 33;
  }
  ac.evaluateShot(psilent, { seq: 10, yaw: 0.35, pitch: 0.02, moves: [{ yaw: 0.35, pitch: 0.02 }] }, { receivedAt: tp }, tp);
  ac.onInput(psilent, { seq: 10, forward: 0, right: 0, yaw: 0.35, pitch: 0.02, fire: true, moves: [] }, null, tp);
  tp += 33;
  ac.onInput(psilent, { seq: 11, forward: 0, right: 0, yaw: 0.005, pitch: 0.0, fire: false, moves: [] }, null, tp);
  assert.ok(events.some((e) => e.rule === 'PSILENT_VSPIKE'), 'pSilent V-spike must trigger');

  // 5. Production regressions (zero false positives):
  //    a) Old-client mobile touch player (touchMode=false, never sends tm:1) moving & turning with continuous joystick.
  const oldMobile = makePlayer('oldmob1', 'CT');
  ac.startSession({ playerId: oldMobile.id, uid: 'u_oldmob', ipHash: '444444444444', name: 'OldMobile', room: 'R1', touchMode: false });
  let tOld = 40000;
  for (let i = 0; i < 40; i++) {
    const yaw = i < 10 ? 0 : (i - 10) * 0.11; // walks normally first, then turns around corner
    const noisyErr = (i % 2 ? 1 : -1) * 0.03; // ~1.7 deg human thumb jitter
    ac.onInput(oldMobile, {
      seq: i + 1,
      forward: Number((0.92 * Math.cos(-yaw + noisyErr)).toFixed(3)),
      right: Number((-0.92 * Math.sin(-yaw + noisyErr)).toFixed(3)),
      yaw,
      pitch: 0,
      fire: i > 20 && i % 3 === 0,
      moves: [],
    }, null, tOld);
    tOld += 33;
  }
  assert.equal(ac.getSession(oldMobile.id).risk, 0, 'old-client mobile analog joystick must incur 0 risk');

  //    b) fireQueue-delayed legitimate shot: player fires at seq 10 (yaw=0.0, t=50000), turns to yaw=0.45 (26 deg)
  //       on seq 11..13 (t=50033..50099), THEN fireQueue flushes seq 10 at t=50099. Must NOT trigger PSILENT_VSPIKE!
  const queuedLegit = makePlayer('qlegit1', 'CT');
  ac.startSession({ playerId: queuedLegit.id, uid: 'u_qlegit', ipHash: '555555555555', name: 'QueuedLegit', room: 'R1' });
  ac.onInput(queuedLegit, { seq: 9, forward: 0, right: 0, yaw: 0.0, pitch: 0, fire: false, moves: [] }, null, 49967);
  ac.onInput(queuedLegit, { seq: 10, forward: 0, right: 0, yaw: 0.0, pitch: 0, fire: true, moves: [] }, null, 50000);
  ac.onInput(queuedLegit, { seq: 11, forward: 0, right: 0, yaw: 0.45, pitch: 0, fire: false, moves: [] }, null, 50033);
  ac.onInput(queuedLegit, { seq: 12, forward: 0, right: 0, yaw: 0.45, pitch: 0, fire: false, moves: [] }, null, 50066);
  ac.evaluateShot(queuedLegit, { seq: 10, yaw: 0.0, pitch: 0, moves: [{ yaw: 0.0, pitch: 0 }] }, { receivedAt: 50000 }, 50099);
  ac.onInput(queuedLegit, { seq: 13, forward: 0, right: 0, yaw: 0.45, pitch: 0, fire: false, moves: [] }, null, 50132);
  assert.equal(ac.getSession(queuedLegit.id).risk, 0, 'fireQueue-delayed legit shot while turning must incur 0 risk');
});

test('dynamic RTT backtrack clamp stops 200ms spoofing on low-ping players, tolerates normal lag jitter, and allows room-switch shotId baseline', () => {
  const events = [];
  const ac = createAntiCheat({ mapId: 'de_dust2', enforceMode: 'soft', emitEvent: (ev) => events.push(ev) });
  ac.startSession({ playerId: 'p1', uid: 'u1', ipHash: 'aaaaaaaaaaaa', name: 'LowPing', room: 'BT1' });
  const max25 = ac.maxAllowedRewindMsFor('p1', 25, 200, 80);
  const max160 = ac.maxAllowedRewindMsFor('p1', 160, 200, 80);
  assert.equal(max25, 138); // 12.5 + 80 + 45 = 138ms (generous for 25ms ping, cuts 200ms spoof)
  assert.equal(max160, 200); // high-ping players keep full 200ms lag compensation

  // Normal 200-450ms RTT/FPS jitter must NEVER trigger BACKTRACK_SPOOF strikes (shotTargets already clamps safely).
  for (let i = 0; i < 8; i++) {
    ac.observeViewTime('p1', { viewTime: 10000 + i * 100 - 380, receivedAt: 10000 + i * 100, maxAllowedRewindMs: 150 }, 10000 + i * 100);
  }
  assert.equal(ac.getSession('p1').risk, 0, '380ms lag jitter must incur 0 BACKTRACK_SPOOF risk');

  // Reconnecting / room-switching client with monotonic shotId=72 against fresh server lastShotId=0 must be allowed!
  const freshReconnectPlayer = makePlayer('p1', 'CT', { lastShotId: 0 });
  assert.equal(ac.checkShotRateAndJump(freshReconnectPlayer, { shotId: 72 }, 1000).allow, true, 'first shot after room switch must initialize baseline without locking gun');

  const player = makePlayer('p1', 'CT', { lastShotId: 10 });
  assert.equal(ac.checkShotRateAndJump(player, { shotId: 11 }, 1000).allow, true);
  assert.equal(ac.checkShotRateAndJump(player, { shotId: 5000 }, 1033).allow, false);
});

test('binary input envelope completely bypasses Attachment-1 JSON.stringify and string WebSocket hooks', () => {
  const keyHex = randomBytes(16).toString('hex');
  const keyBytes = hexToKeyBytes(keyHex);
  const origStringify = JSON.stringify;
  let stringifySawInput = 0;

  // Install Attachment-1's exact hookStringify monkey-patch.
  const hooked = function (value, replacer, space) {
    if (value && typeof value === 'object' && value.type === 'input') stringifySawInput++;
    return origStringify.call(JSON, value, replacer, space);
  };
  hooked.__csHook = true;
  JSON.stringify = hooked;
  try {
    const integrity = createClientIntegrity();
    const payload = {
      type: 'input',
      seq: 42,
      forward: 1,
      right: 0,
      yaw: 1.2345,
      pitch: -0.1234,
      fire: true,
      shotId: 7,
      viewTime: 1700000000000,
      moves: [{ id: 101, lifeId: 1, forward: 1, right: 0, yaw: 1.2345, pitch: -0.1234, speedScale: 1 }],
    };
    const wire = integrity.encodeProtectedInput(payload, keyBytes);
    assert.equal(stringifySawInput, 0, 'JSON.stringify hook must see 0 input packets');
    assert.ok(wire instanceof Uint8Array, 'wire payload is binary Uint8Array (bypasses string WebSocket hook)');
    assert.equal(isInputEnvelope(wire), true);
    assert.equal(Buffer.from(wire).toString('utf8').includes('"input"'), false, 'payload is masked on the wire');

    const decoded = decodeInputEnvelope(wire, keyBytes);
    assert.deepEqual(decoded, payload);
    assert.ok((integrity.detectMask() & CLIENT_AC_FLAGS.STRINGIFY_HOOKED) !== 0, 'tampered JSON.stringify is detected');
  } finally {
    JSON.stringify = origStringify;
  }
});

test('GameControls rejects synthetic isTrusted=false input events while keeping real & unit events working', () => {
  const listeners = new Map();
  const fakeTarget = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  let untrustedHits = 0;
  let actions = [];
  const controls = new GameControls({
    target: fakeTarget,
    storage: null,
    enabled: () => true,
    onAction: (action, detail) => actions.push({ action, pressed: detail.pressed }),
    onUntrusted: () => { untrustedHits++; },
    requireTrusted: true,
  });

  // Synthetic untrusted fire click & keydown must be blocked.
  listeners.get('mousedown')({ button: 0, isTrusted: false, preventDefault() {} });
  listeners.get('keydown')({ code: 'KeyW', isTrusted: false, preventDefault() {} });
  listeners.get('wheel')({ deltaY: -100, isTrusted: false, preventDefault() {} });
  assert.equal(actions.length, 0);
  assert.equal(untrustedHits, 3);

  // Trusted hardware click must work normally.
  listeners.get('mousedown')({ button: 0, isTrusted: true, preventDefault() {} });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, 'fire');
  controls.destroy();
});

test('real Dust2 collision benchmark: 5v5 visibility culling stays well under 1.5ms per snapshot', async () => {
  const source = await readFile(path.join(ROOT, 'public/assets/map/collision.json'), 'utf8');
  const { positions } = JSON.parse(source);
  const materials = await readFile(path.join(ROOT, 'public/assets/map/penetration-materials.u8'));
  initPhysics(positions, new Uint8Array(materials));

  const room = new GameRoom('BENCH', { mode: 'defuse', bots: 9, clock: () => 50000 });
  room.addHuman({ readyState: 1, send() {}, close() {} }, { name: 'BenchHuman', team: 'CT' });
  room.ensureBots();
  assert.equal(room.players.size, 10, 'benchmark must run with a full 5v5 (10 players) room');
  room.round.phase = 'live';
  // Give all 10 players realistic running velocities so lookahead probes execute too.
  for (const p of room.players.values()) {
    p.alive = true;
    p.vx = 3.2;
    p.vz = -1.8;
  }

  // Warmup
  for (let i = 0; i < 10; i++) {
    computeSideVisibleEnemies(room, 'CT', 50000 + i * 67);
    computeSideVisibleEnemies(room, 'T', 50000 + i * 67);
  }

  const iters = 100;
  const players = [...room.players.values()];
  const origins = players.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  const start = performance.now();
  let totalVisibleCt = 0;
  for (let i = 0; i < iters; i++) {
    const t = 60000 + i * 67;
    // Simulate realistic continuous movement (oscillating 2.5m sprint paths) so memoization is truly exercised.
    for (let j = 0; j < players.length; j++) {
      players[j].x = origins[j].x + Math.sin(i * 0.14 + j) * 2.5;
      players[j].z = origins[j].z + Math.cos(i * 0.14 + j) * 2.5;
    }
    totalVisibleCt += computeSideVisibleEnemies(room, 'CT', t).size;
    computeSideVisibleEnemies(room, 'T', t);
  }
  const avgMs = (performance.now() - start) / iters;
  assert.ok(avgMs < 1.5, `expected < 1.5ms per full 5v5 two-team moving snapshot, got ${avgMs.toFixed(3)}ms`);
  console.log(`[bench] Dust2 5v5 (10 living sprinting players) two-team visibility culling avg: ${avgMs.toFixed(3)} ms / snapshot (CT sees avg ${(totalVisibleCt / iters).toFixed(1)}/5 enemies)`);
});

test('live WebSocket server enforces visibility culling, binary input envelope, and anti-cheat kick + temp ban end-to-end', async () => {
  const srv = await startGameServer({ port: 0, host: '127.0.0.1' });
  const wsUrl = `ws://127.0.0.1:${srv.port}/ws`;

  const connectClient = (joinMsg) => new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const messages = [];
    let welcome = null;
    ws.on('error', reject);
    ws.on('open', () => ws.send(JSON.stringify(joinMsg)));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      messages.push(msg);
      if (msg.type === 'welcome') {
        welcome = msg;
        resolve({ ws, welcome, messages });
      } else if (msg.type === 'error' && !welcome) {
        resolve({ ws, error: msg, messages });
      }
    });
  });

  try {
    // Join CT player in a fresh room (bots=1 so there is 1 occluded T enemy at spawn).
    const c1 = await connectClient({
      type: 'join',
      name: 'LiveTester',
      room: 'ACLIVE',
      mode: 'defuse',
      team: 'CT',
      bots: 1,
      playerUid: 'uid_live_ac_1',
      snapshotDelta: 1,
      ackDelta: 1,
    });
    assert.ok(c1.welcome, 'client joined live server');
    assert.ok(typeof c1.welcome.inputKey === 'string' && c1.welcome.inputKey.length === 32, 'welcome issues per-session inputKey');

    // Wait briefly for initial snapshot.
    await new Promise((r) => setTimeout(r, 120));
    const snap = c1.messages.find((m) => m.type === 'snapshot');
    assert.ok(snap, 'received initial snapshot');
    const enemy = snap.players.find((p) => p.team === 'T');
    assert.ok(enemy, 'enemy slot preserved in snapshot');
    assert.equal(enemy.visible, false, 'occluded enemy at T spawn is masked for CT');
    assert.equal(enemy.y, HIDDEN_Y, 'occluded enemy has sentinel hidden coordinate');
    assert.equal(snap.bomb.carrierId, null, 'carried bomb is masked for CT');

    // Send a legitimate binary-envelope input frame; server must decode & accept without error.
    const keyBytes = hexToKeyBytes(c1.welcome.inputKey);
    const wire = encodeInputEnvelope({
      type: 'input',
      seq: 1,
      forward: 1,
      right: 0,
      yaw: 0.25,
      pitch: 0,
      slot: 1,
      ackSid: snap.sid || 1,
    }, keyBytes);
    c1.ws.send(wire);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(c1.messages.some((m) => m.type === 'error' && m.code === 'BAD_MESSAGE'), false, 'binary input envelope decoded cleanly by server');

    // Join a second client who replays Attachment-1 compensateMove -> gets kicked + banned.
    const cheater = await connectClient({
      type: 'join',
      name: 'CheatBot',
      room: 'ACLIVE',
      mode: 'defuse',
      team: 'T',
      playerUid: 'uid_live_cheater',
      snapshotDelta: 1,
      ackDelta: 1,
    });
    assert.ok(cheater.welcome, 'cheater joined');
    const cheaterClosed = new Promise((r) => cheater.ws.once('close', (code) => r(code)));
    const cheaterKey = hexToKeyBytes(cheater.welcome.inputKey);
    const yaws = [0.0, 0.30, -0.18, 0.42, 0.04, 0.38, -0.20, 0.46, 0.08, 0.41];
    for (let i = 0; i < yaws.length; i++) {
      const y = yaws[i];
      const dlt = -y;
      const pkt = {
        type: 'input',
        seq: i + 1,
        forward: Math.round(Math.cos(dlt) * 1e3) / 1e3,
        right: Math.round(-Math.sin(dlt) * 1e3) / 1e3,
        yaw: y,
        pitch: 0,
        fire: true,
        slot: 1,
      };
      cheater.ws.send(encodeInputEnvelope(pkt, cheaterKey));
      await new Promise((r) => setTimeout(r, 25));
    }
    const closeCode = await Promise.race([cheaterClosed, new Promise((r) => setTimeout(() => r(-1), 800))]);
    assert.equal(closeCode, 1008, 'live server kicks compensateMove cheater with WS 1008');
    assert.ok(cheater.messages.some((m) => m.type === 'error' && m.code === 'ANTICHEAT_KICK'), 'cheater receives ANTICHEAT_KICK error');

    // Immediate rejoin with same UID must be blocked with ANTICHEAT_BANNED.
    const rejoin = await connectClient({
      type: 'join',
      name: 'CheatBot',
      room: 'ACLIVE',
      mode: 'defuse',
      team: 'T',
      playerUid: 'uid_live_cheater',
    });
    assert.equal(rejoin.error?.code, 'ANTICHEAT_BANNED', 'banned cheater cannot immediately rejoin');
    rejoin.ws.close();

    // Verify /health exposes antiCheat summary with recorded kick & ban block.
    const health = await fetch(`http://127.0.0.1:${srv.port}/health`).then((r) => r.json());
    assert.equal(health.antiCheat.counters.kicks, 1);
    assert.equal(health.antiCheat.counters.bansBlockedJoin, 1);

    c1.ws.close();
  } finally {
    await srv.close();
  }
});

test('authoritative footsteps emit for running/landing, stay silent for walk/crouch, and filter out-of-range enemy steps', () => {
  let now = 10000;
  const emitted = [];
  const ct = makePlayer('ct1', 'CT', { x: 0, y: 0, z: 0 });
  const tNear = makePlayer('tNear', 'T', { x: 10, y: 0, z: 0, vx: 5, vz: 0 });
  const tFar = makePlayer('tFar', 'T', { x: 60, y: 0, z: 0, vx: 5, vz: 0 });
  const room = {
    clock: () => now,
    round: { phase: 'live' },
    players: new Map([['ct1', ct], ['tNear', tNear], ['tFar', tFar]]),
    emit: (type, fields) => emitted.push({ type, ...fields }),
  };

  // Prime acousticState
  movementNoise(room, tNear, { walk: false });
  movementNoise(room, tFar, { walk: false });
  now += 250;
  // Running step > 1.65m emits quantized footstep
  tNear.x += 1.0; movementNoise(room, tNear, { walk: false });
  now += 150;
  tNear.x += 0.8; movementNoise(room, tNear, { walk: false });
  tFar.x += 1.0; movementNoise(room, tFar, { walk: false });
  now += 150;
  tFar.x += 0.8; movementNoise(room, tFar, { walk: false });

  assert.ok(emitted.some((e) => e.type === 'footstep' && e.playerId === 'tNear'), 'running player emits footstep event');
  assert.ok(emitted.some((e) => e.type === 'footstep' && e.playerId === 'tFar'), 'far running player emits footstep event internally');

  // Shift-walk & crouch must stay completely silent
  const countBeforeQuiet = emitted.length;
  now += 300;
  tNear.x += 1.0; movementNoise(room, tNear, { walk: true });
  now += 300;
  tNear.x += 1.0; tNear.crouch = true; movementNoise(room, tNear, { walk: false });
  assert.equal(emitted.length, countBeforeQuiet, 'Shift-walk and crouch emit zero footsteps');

  // snapshotForSide must deliver nearby enemy footstep (tagged occluded when hidden) and DROP >24m far enemy footstep
  const snap = {
    type: 'snapshot',
    room: 'STEP',
    time: now,
    mode: 'defuse',
    radarBySide: { CT: [], T: [] },
    ctSpottedBomb: false,
    bomb: { state: 'none', x: 0, y: 0, z: 0 },
    events: emitted,
    weaponRequests: [],
    players: [ct, tNear, tFar],
  };
  const ctView = snapshotForSide(snap, 'CT', { visibleEnemyIds: new Set(), maskEnemy: maskHiddenEnemy });
  const nearEv = ctView.events.find((e) => e.type === 'footstep' && e.playerId === 'tNear');
  const farEv = ctView.events.find((e) => e.type === 'footstep' && e.playerId === 'tFar');
  assert.ok(nearEv, 'CT hears nearby enemy footstep behind wall');
  assert.equal(nearEv.occluded, true, 'occluded enemy footstep is tagged for muffled playback');
  assert.equal(farEv, undefined, 'across-map enemy footstep (>24m) is stripped to prevent wallhack leak');
});

test('full-speed legit human stress session (sprint + bhop + 180 flicks + full-auto spray + Shift walk) incurs ZERO false anti-cheat strikes and emits teammate footsteps', async () => {
  const srv = await startGameServer({ port: 0, host: '127.0.0.1' });
  const wsUrl = `ws://127.0.0.1:${srv.port}/ws`;

  const connect = (joinMsg) => new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const messages = [];
    ws.on('error', reject);
    ws.on('open', () => ws.send(JSON.stringify(joinMsg)));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      messages.push(msg);
      if (msg.type === 'welcome') resolve({ ws, welcome: msg, messages });
    });
  });

  try {
    const p1 = await connect({
      type: 'join', name: 'ProRunner', room: 'STRESS1', mode: 'deathmatch', team: 'CT', bots: 0,
      playerUid: 'uid_stress_legit_1', snapshotDelta: 1, ackDelta: 1, movementProtocol: 1, shotProtocol: 1,
    });
    const p2 = await connect({
      type: 'join', name: 'MateListener', room: 'STRESS1', mode: 'deathmatch', team: 'CT', bots: 0,
      playerUid: 'uid_stress_legit_2', snapshotDelta: 1, ackDelta: 1, movementProtocol: 1, shotProtocol: 1,
    });
    const room = srv.rooms.get('STRESS1');
    const runner = room.players.get(p1.welcome.id);
    const mate = room.players.get(p2.welcome.id);
    // Stand mate 4m away from runner so teammate footsteps are clearly audible.
    mate.x = runner.x + 3.5; mate.y = runner.y; mate.z = runner.z;
    const key1 = hexToKeyBytes(p1.welcome.inputKey);

    let seq = 0, moveId = 0, shotId = 0, yaw = 0;
    const startX = runner.x, startZ = runner.z;
    // Run 35 live 30Hz ticks (~1.1s): sprinting, jumping, rapid 90/180 flicks, and firing 8 rapid AK shots.
    for (let i = 0; i < 35; i++) {
      seq++;
      if (i === 10) yaw += Math.PI * 0.5; // 90 deg flick
      else if (i === 20) yaw -= Math.PI; // 180 deg flick
      else yaw += 0.04;
      const firing = i >= 12 && i % 3 === 0 && i <= 30;
      const thisShot = firing ? ++shotId : 0;
      const m1 = { id: ++moveId, lifeId: runner.lifeId, forward: 1, right: i % 4 === 0 ? 1 : 0, yaw, pitch: 0, speedScale: 1, jump: i === 6, jumpId: i === 6 ? 1 : 0 };
      const m2 = { id: ++moveId, lifeId: runner.lifeId, forward: 1, right: 0, yaw, pitch: 0, speedScale: 1 };
      const pkt = {
        type: 'input',
        seq,
        forward: 1,
        right: 0,
        yaw,
        pitch: 0,
        slot: 1,
        fire: firing,
        ...(thisShot ? { shotId: thisShot, shotWeapon: runner.weapon } : {}),
        viewTime: Date.now() - 90,
        moves: [m1, m2],
        moveId,
      };
      p1.ws.send(encodeInputEnvelope(pkt, key1));
      await new Promise((r) => setTimeout(r, 32));
    }
    await new Promise((r) => setTimeout(r, 120));

    const movedDist = Math.hypot(runner.x - startX, runner.z - startZ);
    assert.ok(movedDist > 2.0, `runner moved ${movedDist.toFixed(2)}m via binary input envelope`);
    assert.equal(p1.messages.some((m) => m.type === 'error'), false, 'zero errors on legit full-speed play');
    const mateFootsteps = p2.messages.flatMap((m) => m.events || []).filter((e) => e.type === 'footstep' && e.playerId === p1.welcome.id);
    assert.ok(mateFootsteps.length >= 1, `teammate received ${mateFootsteps.length} live footstep event(s) from running partner`);

    const health = await fetch(`http://127.0.0.1:${srv.port}/health`).then((r) => r.json());
    assert.equal(health.antiCheat.counters.strikes, 0, 'ZERO false anti-cheat strikes on full-speed legit play');
    assert.equal(health.antiCheat.counters.shotsNeutralized, 0, 'ZERO legit shots neutralized');
    assert.equal(health.antiCheat.counters.kicks, 0, 'ZERO false kicks');

    p1.ws.close();
    p2.ws.close();
  } finally {
    await srv.close();
  }
});

test('cluster ban-store enforces 7-day minimum bans, 7d->30d->90d escalation, UID+IP ban for all accounts, explicit banIp:false override, infra/relay IP protection, disk persistence, and CRDT peer sync/unban', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cs2-ban-test-'));
  const fileA = path.join(dir, 'nodeA-bans.json');
  const fileB = path.join(dir, 'nodeB-bans.json');
  const prevProtectedEnv = process.env.PERF_PROTECTED_IPS;
  try {
    const t0 = 1_800_000_000_000;
    const relayIp = '198.51.100.81';
    const gatewayIp = '198.51.100.250';
    const flagshipIp = '203.0.113.109';
    const envProtectedNodeA = '198.51.100.58';
    const envProtectedNodeB = '203.0.113.136';
    setProtectedInfraIps([relayIp, gatewayIp, flagshipIp]);
    process.env.PERF_PROTECTED_IPS = `${envProtectedNodeA}, ${envProtectedNodeB}`;

    const nodeA = createBanStore({ filePath: fileA, nodeId: 'ningbo' });
    const nodeB = createBanStore({ filePath: fileB, nodeId: 'xiangyang32' });

    // 1. Protected infra / loopback / relay IPs and non-IP 12-char telemetry tokens must NEVER produce a bannable IP hash.
    assert.equal(clusterIpHash('127.0.0.1'), '');
    assert.equal(clusterIpHash(relayIp), '');
    assert.equal(clusterIpHash(gatewayIp), '');
    assert.equal(clusterIpHash(flagshipIp), '');
    assert.equal(clusterIpHash(envProtectedNodeA), '');
    assert.equal(clusterIpHash(envProtectedNodeB), '');
    assert.equal(clusterIpHash('192.168.1.25'), '');
    assert.equal(clusterIpHash('92f185b09380'), ''); // 12-char telemetry hash must never be re-hashed as raw IP
    const cheaterIp = '203.0.113.77';
    const cheaterIpHash = nodeA.hashIp(`${cheaterIp}, ${relayIp}`);
    assert.match(cheaterIpHash, /^[a-f0-9]{20}$/);
    assert.equal(cheaterIpHash, nodeB.hashIp(cheaterIp), 'same client IP produces identical ban hash across nodes');

    // 2. GUEST-* cheater gets BOTH UID + cluster IP banned for minimum 7 days.
    const r1 = nodeA.recordBan({ uid: 'GUEST-D1C90', rawIp: cheaterIp, reason: 'PSILENT_VSPIKE', nm: '干员#D1C90', now: t0, immediatePersist: true });
    assert.equal(r1.changed, true);
    assert.ok(r1.uidRecord && r1.ipRecord, 'GUEST cheater bans both UID and IP');
    assert.equal(r1.uidRecord.until - t0, DEFAULT_BAN_MS, '1st offense ban is 7 days');
    assert.equal(formatBanRemaining(7 * 86400), '约 7 天');

    // Clearing localStorage to a brand new GUEST-C555C from same IP is STILL blocked!
    const altCheck = nodeA.checkBan({ uid: 'GUEST-C555C', rawIp: cheaterIp, now: t0 + 10_000 });
    assert.equal(altCheck.banned, true);
    assert.equal(altCheck.by, 'ip');
    assert.ok(altCheck.remainingSec >= 7 * 86400 - 20);

    // 3. Authenticated toid_* cheater ALSO bans BOTH UID and IP by default; explicit banIp:false still allows UID-only;
    //    protected infra/relay IPs or 12-char telemetry hashes are NEVER IP-banned.
    const toidIp = '198.51.100.42';
    const rToid = nodeA.recordBan({ uid: 'toid_v1_cheater', rawIp: toidIp, reason: 'SILENT_AIM_DESYNC', now: t0, immediatePersist: true });
    assert.ok(rToid.uidRecord && rToid.ipRecord, 'toid account bans BOTH UID and IP by default');
    assert.equal(nodeA.checkBan({ uid: 'toid_v1_cheater', rawIp: toidIp, now: t0 + 1000 }).banned, true);
    const toidAltCheck = nodeA.checkBan({ uid: 'toid_v1_alt_account', rawIp: toidIp, now: t0 + 1000 });
    assert.equal(toidAltCheck.banned, true);
    assert.equal(toidAltCheck.by, 'ip');

    // Explicit banIp: false override remains available for manual UID-only bans.
    const manualOnlyIp = '198.51.100.99';
    const rUidOnly = nodeA.recordBan({ uid: 'toid_v1_uid_only', rawIp: manualOnlyIp, banIp: false, reason: 'MANUAL_BAN', now: t0, immediatePersist: true });
    assert.ok(rUidOnly.uidRecord && !rUidOnly.ipRecord, 'explicit banIp:false bans UID only');
    assert.equal(nodeA.checkBan({ uid: 'toid_v1_other_same_ip', rawIp: manualOnlyIp, now: t0 + 1000 }).banned, false);

    // 12-char telemetry IP hash fallback (when gateway cleared banIpHash for a protected relay IP) never creates an IP ban.
    const rRelay = nodeA.recordBan({ uid: 'toid_v1_via_relay', ipHash: '92f185b09380', reason: 'KD_HS_EXTREME', now: t0, immediatePersist: true });
    assert.ok(rRelay.uidRecord && !rRelay.ipRecord, '12-char telemetry hash is never IP-banned');

    // 4. CRDT cluster merge propagates bans from ningbo -> xiangyang32 cleanly.
    const merged = nodeB.mergeSnapshot(nodeA.exportForPeer(t0 + 2000), t0 + 2000);
    assert.equal(merged, true);
    assert.equal(nodeB.checkBan({ uid: 'GUEST-NEW99', rawIp: cheaterIp, now: t0 + 3000 }).banned, true);
    assert.equal(nodeB.checkBan({ uid: 'toid_v1_cheater', now: t0 + 3000 }).banned, true);
    assert.equal(nodeB.checkBan({ uid: 'toid_v1_alt_account', rawIp: toidIp, now: t0 + 3000 }).banned, true);

    // 5. Disk persistence survives restart (verify active 7-day GUEST ban + IP ban reload cleanly).
    nodeA.persistNow();
    const restartedA = createBanStore({ filePath: fileA, nodeId: 'ningbo' });
    assert.equal(restartedA.checkBan({ uid: 'GUEST-D1C90', now: t0 + 5000 }).banned, true);
    assert.equal(restartedA.checkBan({ uid: 'GUEST-NEW99', rawIp: cheaterIp, now: t0 + 5000 }).banned, true);

    // 6. Cluster-wide unban via revocation tombstone removes ban on peer without resurrection.
    const unbanTime = t0 + 50_000;
    nodeA.revoke({ uid: 'GUEST-D1C90', rawIp: cheaterIp, now: unbanTime });
    assert.equal(nodeA.checkBan({ uid: 'GUEST-D1C90', rawIp: cheaterIp, now: unbanTime + 1000 }).banned, false);
    nodeB.mergeSnapshot(nodeA.exportForPeer(unbanTime + 1000), unbanTime + 1000);
    assert.equal(nodeB.checkBan({ uid: 'GUEST-D1C90', rawIp: cheaterIp, now: unbanTime + 2000 }).banned, false);

    // 7. Repeat offenses escalate 7d -> 30d -> 90d.
    const r2 = nodeA.recordBan({ uid: 'toid_v1_cheater', reason: 'PSILENT_VSPIKE', now: t0 + 8 * DAY_MS });
    assert.equal(r2.uidRecord.offenses, 2);
    assert.equal(r2.uidRecord.until - (t0 + 8 * DAY_MS), 30 * DAY_MS, '2nd offense escalates to 30 days');
    const r3 = nodeA.recordBan({ uid: 'toid_v1_cheater', reason: 'PSILENT_VSPIKE', now: t0 + 40 * DAY_MS });
    assert.equal(r3.uidRecord.offenses, 3);
    assert.equal(r3.uidRecord.until - (t0 + 40 * DAY_MS), 90 * DAY_MS, '3rd offense escalates to 90 days');

    nodeA.close(); nodeB.close(); restartedA.close();
  } finally {
    setProtectedInfraIps([]);
    if (prevProtectedEnv === undefined) delete process.env.PERF_PROTECTED_IPS;
    else process.env.PERF_PROTECTED_IPS = prevProtectedEnv;
    await rm(dir, { recursive: true, force: true });
  }
  // Once removed from runtime & env protection lists, regular public IPs hash normally again.
  assert.match(clusterIpHash('198.51.100.81'), /^[a-f0-9]{20}$/);
  assert.match(clusterIpHash('198.51.100.58'), /^[a-f0-9]{20}$/);
});

test('client signals cannot authorize sanctions and stale server evidence expires', () => {
  for (const enforceMode of ['soft', 'strict']) {
    const ac = createAntiCheat({ enforceMode, persistBans: false });
    const player = makePlayer('client-only', 'T');
    ac.startSession({ playerId: player.id, uid: 'GUEST-TEST1' });
    const now = Date.now();
    for (let i = 1; i <= 8; i++) {
      ac.updateClientSignals(player.id, { acMask: 8, untrustedCount: i * 5 }, now + i * 15000);
    }
    const session = ac.getSession(player.id);
    assert.equal(session.kicked, false);
    assert.equal(session.risk, 0);
    for (const time of [now + 130000, now + 1630000]) {
      const shot = ac.evaluateShot(player, { yaw: 1, pitch: 0, moves: [{ yaw: 0, pitch: 0 }] }, null, time);
      assert.equal(shot.allow, false);
      assert.equal(session.deterministicHits, 1);
      assert.equal(session.risk, 50);
      assert.equal(session.kicked, false);
    }
  }
});

test('desync alone blocks shots without bans, detects robotic lock and suppresses alt-tab noise', () => {
  const events = [];
  let kicked = null;
  let pushedBan = null;
  const ac = createAntiCheat({
    mapId: 'de_dust2',
    enforceMode: 'soft',
    emitEvent: (ev) => events.push(ev),
    onBanIssued: (b) => { pushedBan = b; },
  });

  const cheater = makePlayer('c_desync', 'T', { weapon: 'ssg08' });
  const cIpHash = clusterIpHash('203.0.113.88');
  ac.startSession({
    playerId: cheater.id,
    uid: 'GUEST-D1C90',
    ipHash: '8149dc00fdec',
    banIpHash: cIpHash,
    name: '干员#D1C90',
    room: 'R1',
    onKick: (info) => { kicked = info; },
  });
  const s1 = ac.evaluateShot(cheater, { seq: 10, yaw: 1.8, pitch: 0, moves: [{ yaw: 0.0, pitch: 0 }] }, null, 100_000);
  assert.equal(s1.allow, false, '103 deg desync shot neutralized');
  assert.equal(kicked, null, '1st strike alone does not kick yet');
  const s2 = ac.evaluateShot(cheater, { seq: 500, yaw: 1.0, pitch: 0, moves: [{ yaw: 0.0, pitch: 0 }] }, null, 130_000);
  assert.equal(s2.allow, false, '57 deg desync shot neutralized');
  assert.equal(kicked, null);
  assert.equal(pushedBan, null);
  assert.equal(events.filter((event) => event.rule === 'SILENT_AIM_DESYNC').length, 2);

  // 2. 30-second ROBOTIC_AIM_LOCK window catches 5 slow-cadence (4s apart) moving-target robotic headshots.
  const aimbot = makePlayer('c_robot', 'CT', { x: 0, y: 0, z: 0 });
  const target = makePlayer('v_move', 'T', { x: 0, y: 0, z: -18, vx: 4.5, vz: 0 });
  const mockRoom = { players: new Map([[aimbot.id, aimbot], [target.id, target]]) };
  ac.startSession({ playerId: aimbot.id, uid: 'toid_robot', ipHash: '111111111111', name: 'Robot', room: 'R1' });
  for (let i = 0; i < 5; i++) {
    const tNow = 200_000 + i * 4000;
    // Exact head aim along -Z at 18m (eye y=1.62, head y=1.62 -> pitch=0, yaw=0)
    ac.evaluateShot(aimbot, { seq: 10 + i, yaw: 0.001, pitch: 0.001, moves: [{ yaw: 0.001, pitch: 0.001 }] }, null, tNow);
    ac.observeRoomEvents(mockRoom, [{ type: 'hit', headshot: true, weapon: 'ssg08', shooterId: aimbot.id, targetId: target.id }], tNow + 10);
  }
  assert.ok(events.some((e) => e.rule === 'ROBOTIC_AIM_LOCK'), '30s ROBOTIC_AIM_LOCK catches 5 spaced moving-target robotic headshots');

  // 3. Alt-tab return (>1s input gap) suppresses noisy BACKTRACK_SPOOF log during 1.5s grace window.
  const tabber = makePlayer('p_tab', 'CT');
  ac.startSession({ playerId: tabber.id, uid: 'toid_tab', ipHash: '222222222222', name: 'Tabber', room: 'R1' });
  ac.onInput(tabber, { seq: 1, forward: 0, right: 0, yaw: 0, pitch: 0, fire: false, moves: [] }, null, 300_000);
  // 4 seconds alt-tabbed away, then returns and fires immediately with stale viewTime
  ac.onInput(tabber, { seq: 2, forward: 0, right: 0, yaw: 0, pitch: 0, fire: true, moves: [] }, null, 304_000);
  for (let i = 0; i < 6; i++) {
    ac.observeViewTime(tabber.id, { viewTime: 299_900, receivedAt: 304_050 + i * 33, maxAllowedRewindMs: 160 }, 304_050 + i * 33);
  }
  assert.equal(ac.getSession(tabber.id).risk, 0, 'alt-tab return incurs 0 BACKTRACK_SPOOF noise');
});

test('browser cursor-warp glitches (rapid desync burst & missed V-spikes) never auto-ban 0-hit players, while landed pSilent V-spikes still kick', () => {
  const events = [];
  let legitKicked = null;
  let vspikeLegitKicked = null;
  let realCheaterKicked = null;
  const ac = createAntiCheat({
    mapId: 'de_dust2',
    enforceMode: 'soft',
    emitEvent: (ev) => events.push(ev),
  });

  // 1. Two >=35 deg desync shots inside 5s (e.g. cursor warp + bounce) are both neutralized,
  //    but 20s strike cooldown prevents double-counting into an instant 7-day false ban.
  const warpPlayer = makePlayer('p_warp', 'T', { weapon: 'usp' });
  ac.startSession({
    playerId: warpPlayer.id,
    uid: 'toid_warp_legit',
    ipHash: '333333333333',
    name: 'sincere888',
    room: 'R2',
    onKick: (info) => { legitKicked = info; },
  });
  assert.equal(ac.evaluateShot(warpPlayer, { seq: 10, yaw: 0.9, pitch: 0, moves: [{ yaw: 0, pitch: 0 }] }, null, 100_000).allow, false);
  assert.equal(ac.evaluateShot(warpPlayer, { seq: 12, yaw: 2.2, pitch: 0, moves: [{ yaw: 0, pitch: 0 }] }, null, 105_000).allow, false);
  assert.equal(ac.evaluateShot(warpPlayer, { seq: 14, yaw: 1.5, pitch: 0, moves: [{ yaw: 0, pitch: 0 }] }, null, 113_000).allow, false);
  assert.equal(legitKicked, null, 'rapid cursor-warp desync cluster within 20s must not false-ban');

  // 2. Two MISSED 170-deg V-spike shots (browser warp-back, 0 hits / 0 kills) log sev=1 only and never auto-ban.
  const vspikeLegit = makePlayer('p_vs_miss', 'CT', { weapon: 'ak47' });
  ac.startSession({
    playerId: vspikeLegit.id,
    uid: 'toid_vs_miss',
    ipHash: '444444444444',
    name: '熬熬夜是山',
    room: 'R2',
    onKick: (info) => { vspikeLegitKicked = info; },
  });
  for (let round = 0; round < 2; round++) {
    const baseT = 200_000 + round * 40_000;
    const baseSeq = 10 + round * 20;
    ac.onInput(vspikeLegit, { seq: baseSeq, forward: 0, right: 0, yaw: 0, pitch: 0, fire: false, moves: [] }, null, baseT);
    ac.evaluateShot(vspikeLegit, { seq: baseSeq + 1, yaw: 2.95, pitch: 0, moves: [{ yaw: 2.95, pitch: 0 }] }, { receivedAt: baseT + 33 }, baseT + 33);
    ac.onInput(vspikeLegit, { seq: baseSeq + 1, forward: 0, right: 0, yaw: 2.95, pitch: 0, fire: true, moves: [] }, null, baseT + 33);
    ac.onInput(vspikeLegit, { seq: baseSeq + 2, forward: 0, right: 0, yaw: 0.01, pitch: 0, fire: false, moves: [] }, null, baseT + 66);
  }
  assert.equal(vspikeLegitKicked, null, 'missed V-spikes (0 hit / 0 kill) must never auto-ban');
  assert.equal(ac.getSession(vspikeLegit.id).deterministicHits, 0);

  // 3. Real pSilent aimbot landing 2 actual hits with V-spikes STILL triggers deterministic kick + 7-day ban.
  const psilentReal = makePlayer('c_vs_hit', 'T', { weapon: 'ak47', x: 0, y: 0, z: 0 });
  const victim = makePlayer('v_vs', 'CT', { x: 0, y: 0, z: -15 });
  const mockRoom = { players: new Map([[psilentReal.id, psilentReal], [victim.id, victim]]) };
  ac.startSession({
    playerId: psilentReal.id,
    uid: 'toid_vs_cheat',
    ipHash: '555555555555',
    name: 'RealPSilent',
    room: 'R2',
    onKick: (info) => { realCheaterKicked = info; },
  });
  for (let shot = 0; shot < 2; shot++) {
    const baseT = 300_000 + shot * 2000;
    const baseSeq = 10 + shot * 10;
    ac.onInput(psilentReal, { seq: baseSeq, forward: 0, right: 0, yaw: 0, pitch: 0, fire: false, moves: [] }, null, baseT);
    ac.evaluateShot(psilentReal, { seq: baseSeq + 1, yaw: 0.8, pitch: 0, moves: [{ yaw: 0.8, pitch: 0 }] }, { receivedAt: baseT + 33 }, baseT + 33);
    ac.observeRoomEvents(mockRoom, [{ type: 'hit', headshot: false, weapon: 'ak47', shooterId: psilentReal.id, targetId: victim.id }], baseT + 34);
    ac.onInput(psilentReal, { seq: baseSeq + 1, forward: 0, right: 0, yaw: 0.8, pitch: 0, fire: true, moves: [] }, null, baseT + 33);
    ac.onInput(psilentReal, { seq: baseSeq + 2, forward: 0, right: 0, yaw: 0.005, pitch: 0, fire: false, moves: [] }, null, baseT + 66);
  }
  assert.ok(realCheaterKicked !== null, 'real pSilent V-spike landing 2 hits must still kick and ban');
});

test('KD_HS_EXTREME requires 30 human kills, KD > 15 and HS > 90%, excludes bot kills, and sync-kicks live banned sessions', () => {
  const events = [];
  const pushedBans = [];
  const ac = createAntiCheat({
    mapId: 'de_dust2',
    enforceMode: 'soft',
    emitEvent: (ev) => events.push(ev),
    onBanIssued: (b) => pushedBans.push(b),
  });

  const makeRoom = (players) => ({ players: new Map(players.map((p) => [p.id, p])) });

  // 1. Bot kills do not count. The rule also requires at least 30 human kills,
  //    humanKills / max(1, deaths) > 15, and humanHeadshots / humanKills > 90%.
  let cheaterKicked = null;
  const cheater = makePlayer('c_kdhs', 'T', { weapon: 'ak47' });
  const humanVictim = makePlayer('v_human', 'CT', { bot: false });
  const botVictim = makePlayer('v_bot', 'CT', { bot: true });
  const room1 = makeRoom([cheater, humanVictim, botVictim]);
  const cIpHash = clusterIpHash('203.0.113.99');
  ac.startSession({
    playerId: cheater.id,
    uid: 'GUEST-88440',
    ipHash: 'aaaaaaaaaaaa',
    banIpHash: cIpHash,
    name: '干员#88440',
    room: 'R_KD1',
    onKick: (info) => { cheaterKicked = info; },
  });
  // First kill 20 bots (10 HS + 10 body) + 15 humans (14/15 HS = 93.3%) -> total kills = 35, but humanKills = 15 (KD == 15, NOT > 15)!
  for (let i = 0; i < 20; i++) {
    ac.observeRoomEvents(room1, [{
      type: 'kill',
      killerId: cheater.id,
      victimId: botVictim.id,
      headshot: i < 10,
      weapon: 'ak47',
      credited: true,
    }], 90_000 + i * 200);
  }
  for (let i = 0; i < 15; i++) {
    ac.observeRoomEvents(room1, [{
      type: 'kill',
      killerId: cheater.id,
      victimId: humanVictim.id,
      headshot: i !== 0, // 14/15 human HS (93.3%)
      weapon: 'ak47',
      credited: true,
    }], 100_000 + i * 2000);
  }
  assert.equal(cheaterKicked, null, '20 bot kills + 15 human kills (human KD == 15) must NOT trigger KD > 15 ban');
  // Another bot headshot still must NOT trigger!
  ac.observeRoomEvents(room1, [{
    type: 'kill',
    killerId: cheater.id,
    victimId: botVictim.id,
    headshot: true,
    weapon: 'ak47',
    credited: true,
  }], 135_000);
  assert.equal(cheaterKicked, null, 'bot kills never trigger KD_HS_EXTREME');
  // 16–29 human kills satisfy KD and HS, but remain below the 30-kill sample minimum.
  for (let humanKills = 16; humanKills < 30; humanKills++) {
    ac.observeRoomEvents(room1, [{
      type: 'kill',
      killerId: cheater.id,
      victimId: humanVictim.id,
      headshot: true,
      weapon: 'ak47',
      credited: true,
    }], 140_000 + (humanKills - 16) * 1000);
  }
  assert.equal(cheaterKicked, null, '29 human kills must remain below the 30-kill sample minimum');
  // The 30th human kill reaches the minimum. Human KD is 30 and HS is 29/30.
  ac.observeRoomEvents(room1, [{
    type: 'kill',
    killerId: cheater.id,
    victimId: humanVictim.id,
    headshot: true,
    weapon: 'ak47',
    credited: true,
  }], 154_000);
  assert.equal(cheaterKicked, null);
  assert.equal(pushedBans.length, 0);
  assert.ok(events.some((e) => e.rule === 'KD_HS_EXTREME' && e.val.hk === 30 && e.val.hhs === 29 && e.val.kd === 30 && e.val.hsPct === 97));

  // A separate strong server signal must corroborate the extreme combat stats.
  let toidKicked = null;
  const toidCheater = makePlayer('c_toid', 'CT', { weapon: 'deagle' });
  const enemy = makePlayer('v_enemy', 'T', { bot: false });
  const room2 = makeRoom([toidCheater, enemy]);
  const toidCheaterIpHash = clusterIpHash('198.51.100.77');
  ac.startSession({
    playerId: toidCheater.id,
    uid: 'toid_v1_extreme_aim',
    ipHash: 'bbbbbbbbbbbb',
    banIpHash: toidCheaterIpHash,
    name: '中国时刻',
    room: 'R_KD2',
    onKick: (info) => { toidKicked = info; },
  });
  // Record 2 deaths first
  ac.observeRoomEvents(room2, [
    { type: 'kill', killerId: enemy.id, victimId: toidCheater.id, headshot: false, weapon: 'ak47', credited: true },
    { type: 'kill', killerId: enemy.id, victimId: toidCheater.id, headshot: false, weapon: 'ak47', credited: true },
  ], 200_000);
  // 30 human kills / 2 deaths = KD 15.0 (not > 15) with 27/30 = 90.0% HS
  for (let i = 0; i < 30; i++) {
    ac.observeRoomEvents(room2, [{
      type: 'kill',
      killerId: toidCheater.id,
      victimId: enemy.id,
      headshot: i < 27,
      weapon: 'deagle',
      credited: true,
    }], 205_000 + i * 1000);
  }
  assert.equal(toidKicked, null, '30/2 (KD == 15) and 90.0% HS must not trigger');
  // 31st human kill (HS): 31/2 = 15.5 > 15, 28/31 = 90.32% > 90% opens a review case.
  ac.observeRoomEvents(room2, [{
    type: 'kill',
    killerId: toidCheater.id,
    victimId: enemy.id,
    headshot: true,
    weapon: 'deagle',
    credited: true,
  }], 240_000);
  assert.equal(toidKicked, null);
  ac.evaluateShot(toidCheater, { yaw: 1, pitch: 0, moves: [{ yaw: 0, pitch: 0 }] }, null, 240_100);
  assert.ok(toidKicked);
  const toidBan = pushedBans.find((b) => b.uid === 'toid_v1_extreme_aim');
  assert.equal(toidBan.banIp, false);
  assert.equal(toidBan.durationMs, 30 * DAY_MS);
  assert.equal(ac.checkBan({ uid: 'toid_v1_alt_same_ip', ipHash: toidCheaterIpHash, now: 241_000 }).banned, false);
  const enforcement = events.find((event) => event.rule === 'AC_ENFORCE_KICK');
  assert.deepEqual(enforcement.val.rules, ['KD_HS_EXTREME', 'SILENT_AIM_DESYNC']);
  assert.equal(enforcement.val.ipBanned, false);

  // 3. At the 30-kill minimum with KD > 15, exactly 90.0% HS must not trigger.
  let hs90Kicked = null;
  const p90 = makePlayer('p_hs90', 'T');
  const room3 = makeRoom([p90, humanVictim]);
  ac.startSession({ playerId: p90.id, uid: 'toid_hs90', ipHash: 'cccccccccccc', name: 'Exact90', room: 'R_KD3', onKick: (info) => { hs90Kicked = info; } });
  for (let i = 0; i < 30; i++) {
    ac.observeRoomEvents(room3, [{
      type: 'kill',
      killerId: p90.id,
      victimId: humanVictim.id,
      headshot: i >= 3, // 27/30 = exactly 90.0%
      weapon: 'ak47',
      credited: true,
    }], 300_000 + i * 1000);
  }
  assert.equal(hs90Kicked, null, 'exact 90.0% HS (18/20) must not trigger > 90% rule');

  // 4. Bot kills cannot satisfy the 30-human-kill minimum. At 29 human kills
  //    the player stays below the threshold, then the 30th human kill triggers.
  let botFarmKicked = null;
  const botFarmer = makePlayer('p_botfarm', 'CT');
  const room4 = makeRoom([botFarmer, botVictim, humanVictim]);
  ac.startSession({ playerId: botFarmer.id, uid: 'toid_botfarm', ipHash: 'dddddddddddd', name: 'BotWarmup', room: 'R_KD4', onKick: (info) => { botFarmKicked = info; } });
  for (let i = 0; i < 30; i++) {
    ac.observeRoomEvents(room4, [{
      type: 'kill',
      killerId: botFarmer.id,
      victimId: botVictim.id,
      headshot: true,
      weapon: 'ak47',
      credited: true,
    }], 400_000 + i * 1000);
  }
  assert.equal(botFarmKicked, null, '30 bot kills alone must not satisfy the human-kill minimum');
  for (let i = 0; i < 29; i++) {
    ac.observeRoomEvents(room4, [{
      type: 'kill',
      killerId: botFarmer.id,
      victimId: humanVictim.id,
      headshot: true,
      weapon: 'ak47',
      credited: true,
    }], 440_000 + i * 1000);
  }
  assert.equal(botFarmKicked, null, '30 bot kills plus 29 human kills must remain below the human-kill minimum');
  ac.observeRoomEvents(room4, [{
    type: 'kill',
    killerId: botFarmer.id,
    victimId: humanVictim.id,
    headshot: true,
    weapon: 'ak47',
    credited: true,
  }], 470_000);
  assert.equal(botFarmKicked, null);
  assert.ok(events.some((event) => event.rule === 'KD_HS_EXTREME' && event.t === 470));

  // 5. Shadow mode logs KD_HS_EXTREME without kicking or banning.
  const shadowEvents = [];
  let shadowKicked = null;
  const shadowAc = createAntiCheat({ mapId: 'de_dust2', enforceMode: 'shadow', emitEvent: (ev) => shadowEvents.push(ev) });
  const pShadow = makePlayer('p_shadow', 'T');
  const room5 = makeRoom([pShadow, humanVictim]);
  shadowAc.startSession({ playerId: pShadow.id, uid: 'toid_shadow', ipHash: 'eeeeeeeeeeee', name: 'ShadowTest', room: 'R_KD5', onKick: (info) => { shadowKicked = info; } });
  for (let i = 0; i < 30; i++) {
    shadowAc.observeRoomEvents(room5, [{
      type: 'kill',
      killerId: pShadow.id,
      victimId: humanVictim.id,
      headshot: true,
      weapon: 'ak47',
      credited: true,
    }], 500_000 + i * 1000);
  }
  assert.equal(shadowKicked, null, 'shadow mode must not kick');
  assert.ok(shadowEvents.some((e) => e.rule === 'KD_HS_EXTREME'), 'shadow mode still logs KD_HS_EXTREME');

  // 6. mergeBans() immediately kicks an already-connected session matching a synced/manual ban.
  let syncedKicked = null;
  const remoteAc = createAntiCheat({ mapId: 'de_mirage', enforceMode: 'soft' });
  remoteAc.startSession({
    playerId: 'live_cheater',
    uid: 'toid_v1_extreme_aim',
    ipHash: 'ffffffffffff',
    name: '中国时刻',
    room: 'R_MIRAGE',
    onKick: (info) => { syncedKicked = info; },
  });
  const changed = remoteAc.mergeBans(ac.banStore.exportForPeer(250_000), 250_000);
  assert.equal(changed, true);
  assert.ok(syncedKicked !== null, 'mergeBans immediately kicks already-connected banned session');
  assert.equal(syncedKicked.reason, 'SILENT_AIM_DESYNC');
  assert.ok(syncedKicked.message.includes('29 天 23 小时') || syncedKicked.message.includes('30 天'), `synced kick message includes ~30-day ban: ${syncedKicked.message}`);
});

test('auto-enforcement bans IP only for UID-less/anon accounts and maxAllowedRewindMsFor honors passed now', () => {
  const events = [];
  const ac = createAntiCheat({ mapId: 'de_dust2', enforceMode: 'soft', emitEvent: (ev) => events.push(ev) });
  const validIp = ac.banStore.hashIp('203.0.113.55');
  const anonIp = ac.banStore.hashIp('203.0.113.56');
  const triggerCompensate = (player, t0) => {
    const yaws = [0.0, 0.28, -0.15, 0.42, 0.05, 0.35, -0.22, 0.48, 0.10, 0.40];
    let t = t0;
    for (let i = 0; i < yaws.length; i++) {
      const y = yaws[i];
      ac.onInput(player, {
        seq: i + 1,
        forward: Math.round(Math.cos(-y) * 1e3) / 1e3,
        right: Math.round(-Math.sin(-y) * 1e3) / 1e3,
        yaw: y,
        pitch: 0.02,
        fire: true,
        moves: [],
      }, null, t);
      t += 33;
    }
    return t;
  };

  // Valid UID account: UID banned, IP NOT banned.
  const pUid = makePlayer('p_valid_uid', 'CT');
  ac.startSession({ playerId: pUid.id, uid: 'toid_v1_no_ipban', banIpHash: validIp, name: 'ValidUid', room: 'R_IP1' });
  const t1 = triggerCompensate(pUid, 10_000);
  assert.equal(ac.banStore.checkBan({ uid: 'toid_v1_no_ipban', now: t1 }).banned, true);
  assert.equal(ac.banStore.checkBan({ uid: 'toid_v1_other', rawIp: '203.0.113.55', now: t1 }).banned, false);
  const kickValid = events.find((e) => e.rule === 'AC_ENFORCE_KICK' && e.uid === 'toid_v1_no_ipban');
  assert.equal(kickValid?.val?.ipBanned, false);

  // Anon account: falls back to IP ban.
  const pAnon = makePlayer('p_anon_uid', 'T');
  ac.startSession({ playerId: pAnon.id, uid: 'anon', banIpHash: anonIp, name: 'AnonCheater', room: 'R_IP2' });
  const t2 = triggerCompensate(pAnon, 20_000);
  assert.equal(ac.banStore.checkBan({ uid: 'anon_alt', rawIp: '203.0.113.56', now: t2 }).banned, true);
  const kickAnon = events.find((e) => e.rule === 'AC_ENFORCE_KICK' && e.uid === 'anon');
  assert.equal(kickAnon?.val?.ipBanned, true);

  // maxAllowedRewindMsFor must honor the synthetic `now` parameter without wiping recent evidence against wall clock.
  const pClock = makePlayer('p_clock', 'CT');
  ac.startSession({ playerId: pClock.id, uid: 'toid_v1_clock', name: 'ClockTest', room: 'R_CLK' });
  const s = ac.getSession(pClock.id);
  const synthNow = 50_000;
  ac.onInput(pClock, { seq: 1, forward: 0, right: 0, yaw: 0, pitch: 0, fire: false, moves: [] }, null, synthNow - 60);
  ac.evaluateShot(pClock, { seq: 2, yaw: 0.7, pitch: 0, moves: [{ yaw: 0, pitch: 0 }] }, null, synthNow);
  assert.ok(s.evidence.length > 0);
  ac.maxAllowedRewindMsFor(pClock.id, 30, 200, 80, synthNow + 100);
  assert.ok(s.evidence.length > 0, 'evidence created at synthetic clock time must survive maxAllowedRewindMsFor with passed now');
});

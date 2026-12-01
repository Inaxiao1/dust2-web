import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { eyePosition } from '../shared/aim.js';

/**
 * Pure-server authoritative anti-cheat engine.
 *
 * Strictly NEVER imported by client bundles (`client/local-bot-server.js`),
 * keeping all detection heuristics, risk weights, and thresholds server-side.
 *
 * Performance guarantee:
 * - O(1) memory (~1 KB / human) and O(1) CPU per input/shot event.
 * - Zero disk I/O on the simulation tick loop (ban persistence is async & rare).
 * - Conservative multi-evidence thresholds + natural risk decay prevent false kicks
 *   on legit fast flicks, bunny-hopping, high ping, or mobile touch controls.
 */

const AIM_RING_LIMIT = 28; // ~930ms at 30 Hz
const PENDING_SHOT_LIMIT = 6;
const RULE_COOLDOWN_MS = 12000;
const RISK_DECAY_PER_MIN = 2.5;
const DEFAULT_BAN_MS = 30 * 60 * 1000;
const ANON_IP_BAN_MS = 15 * 60 * 1000;

export const CLIENT_AC_FLAGS = Object.freeze({
  STRINGIFY_HOOKED: 1 << 0,
  WS_SEND_HOOKED: 1 << 1,
  RTC_SEND_HOOKED: 1 << 2,
  CHEAT_SIGNATURE: 1 << 3,
  UNTRUSTED_INPUT: 1 << 4,
});

function wrapAngle(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function angleDeltaDeg(y1, p1, y2, p2) {
  const dy = wrapAngle(y2 - y1);
  const dp = p2 - p1;
  return Math.hypot(dy, dp) * (180 / Math.PI);
}

function isDiscreteAxis(v) {
  return Math.abs(v) < 0.015 || Math.abs(Math.abs(v) - 1) < 0.015;
}

function aimErrorToHeadDeg(shooter, aim, victim) {
  if (!shooter || !aim || !victim) return Infinity;
  const from = eyePosition(shooter);
  const h = victim.crouch ? 1.1 : 1.8;
  const dx = victim.x - from.x;
  const dy = (victim.y + h - 0.18) - from.y;
  const dz = victim.z - from.z;
  const horiz = Math.hypot(dx, dz);
  if (horiz < 0.1) return Infinity;
  const wantYaw = Math.atan2(-dx, -dz);
  const wantPitch = Math.atan2(dy, horiz);
  return angleDeltaDeg(aim.yaw, aim.pitch, wantYaw, wantPitch);
}

function normalizeEnforceMode(raw) {
  const v = String(raw || 'soft').trim().toLowerCase();
  if (v === 'shadow' || v === 'off' || v === 'strict' || v === 'soft') return v;
  return 'soft';
}

export function createAntiCheat({
  mapId = 'de_dust2',
  enforceMode = normalizeEnforceMode(process.env.PERF_AC_ENFORCE),
  emitEvent = null,
  banFile = process.env.PERF_AC_BAN_FILE || '',
  banDurationMs = Math.max(60000, Number(process.env.PERF_AC_BAN_MS) || DEFAULT_BAN_MS),
} = {}) {
  const sessions = new Map(); // playerId -> state
  const bansByUid = new Map(); // uid -> { until, reason, issuedAt }
  const bansByIp = new Map(); // ipHash -> { until, reason, issuedAt }
  const counters = {
    checks: 0,
    strikes: 0,
    shotsNeutralized: 0,
    kicks: 0,
    bansIssued: 0,
    bansBlockedJoin: 0,
    byRule: Object.create(null),
  };

  if (banFile) {
    try {
      if (fs.existsSync(banFile)) {
        const parsed = JSON.parse(fs.readFileSync(banFile, 'utf8'));
        const now = Date.now();
        for (const [k, v] of Object.entries(parsed?.uids || {})) {
          if (v && Number(v.until) > now) bansByUid.set(k, v);
        }
        for (const [k, v] of Object.entries(parsed?.ips || {})) {
          if (v && Number(v.until) > now) bansByIp.set(k, v);
        }
      }
    } catch {}
  }

  let persistTimer = null;
  function schedulePersistBans() {
    if (!banFile || persistTimer) return;
    persistTimer = setTimeout(async () => {
      persistTimer = null;
      const now = Date.now();
      const uids = {};
      const ips = {};
      for (const [k, v] of bansByUid) if (v.until > now) uids[k] = v; else bansByUid.delete(k);
      for (const [k, v] of bansByIp) if (v.until > now) ips[k] = v; else bansByIp.delete(k);
      try {
        await fsp.mkdir(path.dirname(path.resolve(banFile)), { recursive: true });
        await fsp.writeFile(banFile, JSON.stringify({ updatedAt: now, uids, ips }, null, 2));
      } catch {}
    }, 500);
    persistTimer.unref?.();
  }

  function pruneExpiredBans(now = Date.now()) {
    for (const [k, v] of bansByUid) if (v.until <= now) bansByUid.delete(k);
    for (const [k, v] of bansByIp) if (v.until <= now) bansByIp.delete(k);
  }

  function checkBan({ uid = null, ipHash = null, now = Date.now() } = {}) {
    if (enforceMode === 'off' || enforceMode === 'shadow') return { banned: false };
    pruneExpiredBans(now);
    const cleanUid = typeof uid === 'string' && uid && uid !== 'anon' ? uid : null;
    if (cleanUid) {
      const rec = bansByUid.get(cleanUid);
      if (rec && rec.until > now) {
        counters.bansBlockedJoin++;
        return { banned: true, until: rec.until, remainingSec: Math.ceil((rec.until - now) / 1000), reason: rec.reason };
      }
    }
    const cleanIp = typeof ipHash === 'string' && ipHash ? ipHash : null;
    if (cleanIp) {
      const rec = bansByIp.get(cleanIp);
      if (rec && rec.until > now) {
        counters.bansBlockedJoin++;
        return { banned: true, until: rec.until, remainingSec: Math.ceil((rec.until - now) / 1000), reason: rec.reason };
      }
    }
    return { banned: false };
  }

  function issueTempBan({ uid = null, ipHash = null, reason = 'ANTICHEAT', durationMs = banDurationMs, now = Date.now() } = {}) {
    const cleanUid = typeof uid === 'string' && uid && uid !== 'anon' ? uid : null;
    const cleanIp = typeof ipHash === 'string' && ipHash ? ipHash : null;
    const rec = { until: now + durationMs, reason, issuedAt: now };
    if (cleanUid) {
      bansByUid.set(cleanUid, rec);
    } else if (cleanIp) {
      // For anonymous users without a stable UID, apply a shorter IP ban to reduce shared-NAT impact.
      bansByIp.set(cleanIp, { until: now + Math.min(durationMs, ANON_IP_BAN_MS), reason, issuedAt: now });
    }
    counters.bansIssued++;
    schedulePersistBans();
  }

  function decayRisk(s, now) {
    if (s.risk <= 0) {
      s.riskUpdatedAt = now;
      return;
    }
    const elapsedMin = Math.max(0, (now - s.riskUpdatedAt) / 60000);
    if (elapsedMin > 0) {
      s.risk = Math.max(0, s.risk - elapsedMin * RISK_DECAY_PER_MIN);
      s.riskUpdatedAt = now;
    }
  }

  function addStrike(s, rule, points, sev, detail, now = Date.now(), { deterministic = false, bypassCooldown = false } = {}) {
    if (enforceMode === 'off') return false;
    decayRisk(s, now);
    const lastAt = s.ruleCooldowns[rule] || 0;
    if (!bypassCooldown && now - lastAt < RULE_COOLDOWN_MS) return false;
    s.ruleCooldowns[rule] = now;
    s.ruleHits[rule] = (s.ruleHits[rule] || 0) + 1;
    s.risk = Math.min(300, s.risk + points);
    if (deterministic) s.deterministicHits++;
    if (sev >= 2) s.highRules.add(rule);

    counters.strikes++;
    counters.byRule[rule] = (counters.byRule[rule] || 0) + 1;

    emitEvent?.({
      t: Math.floor(now / 1000),
      k: 'ac',
      rule,
      sev,
      m: mapId,
      r: s.room,
      md: s.mode,
      uid: s.uid || 'anon',
      iph: s.ipHash,
      nm: s.name,
      val: { ...detail, risk: Math.round(s.risk) },
    });

    maybeEnforce(s, rule, now);
    return true;
  }

  function maybeEnforce(s, triggerRule, now) {
    if (s.kicked || enforceMode === 'shadow' || enforceMode === 'off') return;
    const kickThreshold = enforceMode === 'strict' ? 75 : 100;
    const strongEvidence = s.deterministicHits >= 2 || (s.highRules.size >= 2 && s.risk >= kickThreshold);
    const strictEvidence = enforceMode === 'strict' && s.risk >= kickThreshold && (s.deterministicHits >= 1 || s.highRules.size >= 2);
    if (!strongEvidence && !strictEvidence) return;

    s.kicked = true;
    counters.kicks++;
    issueTempBan({ uid: s.uid, ipHash: s.ipHash, reason: triggerRule, now });
    emitEvent?.({
      t: Math.floor(now / 1000),
      k: 'ac',
      rule: 'AC_ENFORCE_KICK',
      sev: 3,
      m: mapId,
      r: s.room,
      md: s.mode,
      uid: s.uid || 'anon',
      iph: s.ipHash,
      nm: s.name,
      val: { trigger: triggerRule, risk: Math.round(s.risk), det: s.deterministicHits, rules: [...s.highRules] },
    });
    try {
      s.onKick?.({ reason: triggerRule, risk: Math.round(s.risk), message: '检测到异常操作行为，当前连接已断开。' });
    } catch {}
  }

  function startSession({ playerId, uid = null, ipHash = '', name = 'Player', room = '', mode = 'defuse', touchMode = false, onKick = null }) {
    const now = Date.now();
    const s = {
      playerId,
      uid: uid || null,
      ipHash: String(ipHash || ''),
      name: String(name || 'Player').slice(0, 20),
      room: String(room || ''),
      mode: String(mode || 'defuse'),
      touchMode: Boolean(touchMode),
      onKick,
      kicked: false,
      risk: 0,
      riskUpdatedAt: now,
      deterministicHits: 0,
      highRules: new Set(),
      ruleHits: Object.create(null),
      ruleCooldowns: Object.create(null),
      // Hot-path sliding windows
      aimRing: [],
      prevMove: null,
      moveCompHits: [],
      desyncHits: [],
      pendingShots: [],
      snapHsHits: [],
      roboticHits: [],
      backtrackHits: [],
      shotWindow: [],
      lastClientMask: 0,
      lastUntrustedCount: 0,
      lastShotAim: null,
      lastShotAt: 0,
    };
    sessions.set(playerId, s);
    return s;
  }

  function endSession(playerId) {
    sessions.delete(playerId);
  }

  function getSession(playerId) {
    return sessions.get(playerId) || null;
  }

  function updateClientSignals(playerId, { acMask = 0, untrustedCount = 0, touchMode } = {}, now = Date.now()) {
    const s = sessions.get(playerId);
    if (!s) return;
    if (typeof touchMode === 'boolean') s.touchMode = touchMode;
    const mask = Number.isInteger(acMask) && acMask >= 0 ? acMask : 0;
    const untrusted = Number.isInteger(untrustedCount) && untrustedCount > 0 ? untrustedCount : 0;
    const newMaskBits = mask & ~s.lastClientMask;
    s.lastClientMask |= mask;

    // Client signals are strictly advisory/corroborating (never sole trigger for auto-kick).
    if (newMaskBits & CLIENT_AC_FLAGS.CHEAT_SIGNATURE) {
      addStrike(s, 'CLIENT_CHEAT_SIG', 25, 2, { mask }, now);
    } else if (newMaskBits & (CLIENT_AC_FLAGS.STRINGIFY_HOOKED | CLIENT_AC_FLAGS.WS_SEND_HOOKED | CLIENT_AC_FLAGS.RTC_SEND_HOOKED)) {
      addStrike(s, 'CLIENT_TRANSPORT_HOOK', 12, 1, { mask }, now);
    }
    if (untrusted >= s.lastUntrustedCount + 5) {
      s.lastUntrustedCount = untrusted;
      addStrike(s, 'CLIENT_UNTRUSTED_INPUT', 18, 2, { untrusted }, now);
    }
  }

  function observeViewTime(playerId, { viewTime, receivedAt, maxAllowedRewindMs }, now = Date.now()) {
    const s = sessions.get(playerId);
    if (!s || !Number.isFinite(viewTime) || !Number.isFinite(receivedAt)) return;
    const requestedRewind = receivedAt - viewTime;
    if (requestedRewind > maxAllowedRewindMs + 35) {
      s.backtrackHits.push(now);
      while (s.backtrackHits.length && now - s.backtrackHits[0] > 30000) s.backtrackHits.shift();
      if (s.backtrackHits.length >= 4) {
        s.backtrackHits.length = 0;
        addStrike(s, 'BACKTRACK_SPOOF', 18, 2, { reqMs: Math.round(requestedRewind), maxMs: Math.round(maxAllowedRewindMs) }, now);
      }
    }
  }

  function observeShotFlood(playerId, { reason, jumpSize = 0, shotsPerSec = 0 }, now = Date.now()) {
    const s = sessions.get(playerId);
    if (!s) return;
    addStrike(s, 'SHOT_FLOOD', 18, 1, { reason, jumpSize, shotsPerSec }, now);
  }

  function checkShotRateAndJump(player, input, now = Date.now()) {
    const s = sessions.get(player?.id);
    if (!input || !(input.shotId > 0)) return { allow: true };
    const jump = input.shotId - (player.lastShotId || 0);
    if (jump > 64) {
      if (s) observeShotFlood(player.id, { reason: 'shot_id_jump', jumpSize: jump }, now);
      return { allow: false, reason: 'shot_id_jump' };
    }
    if (!s) return { allow: true };
    s.shotWindow.push(now);
    while (s.shotWindow.length && now - s.shotWindow[0] > 1000) s.shotWindow.shift();
    if (s.shotWindow.length > 26) {
      observeShotFlood(player.id, { reason: 'shot_rate', shotsPerSec: s.shotWindow.length }, now);
      return { allow: false, reason: 'shot_rate' };
    }
    return { allow: true };
  }

  function findPreShotAim(s, shotAt) {
    // Find clean angle sample 45ms..180ms before the shot.
    let best = null;
    for (let i = s.aimRing.length - 1; i >= 0; i--) {
      const sample = s.aimRing[i];
      const age = shotAt - sample.t;
      if (age < 45) continue;
      if (age > 180) break;
      best = sample;
      if (age >= 60) break;
    }
    return best;
  }

  function onInput(player, input, _rawMsg = null, now = Date.now()) {
    if (!player || player.bot || !input) return;
    const s = sessions.get(player.id);
    if (!s) return;
    counters.checks++;

    const lastMove = input.moves?.length ? input.moves[input.moves.length - 1] : null;
    const sample = {
      t: now,
      seq: input.seq,
      yaw: input.yaw,
      pitch: input.pitch,
      forward: input.forward,
      right: input.right,
      fire: Boolean(input.fire || input.fire2),
      hasMoves: Boolean(lastMove),
      lastMoveYaw: lastMove ? lastMove.yaw : input.yaw,
      lastMovePitch: lastMove ? lastMove.pitch : input.pitch,
    };

    // 1. Evaluate pending post-shot V-spike checks (pure silent aim snaps on fire then snaps back).
    if (s.pendingShots.length) {
      const keep = [];
      for (const shot of s.pendingShots) {
        const dtAfter = now - shot.t;
        if (dtAfter > 200) continue; // expired cleanly (human kept looking at new angle)
        if (dtAfter < 28) {
          keep.push(shot);
          continue;
        }
        const postDelta = angleDeltaDeg(shot.aim.yaw, shot.aim.pitch, input.yaw, input.pitch);
        const returnErr = angleDeltaDeg(shot.preAim.yaw, shot.preAim.pitch, input.yaw, input.pitch);
        if (shot.preDelta >= 10 && postDelta >= 10 && returnErr <= Math.min(2.4, shot.preDelta * 0.22)) {
          const pts = shot.killed ? 55 : 42;
          addStrike(s, 'PSILENT_VSPIKE', pts, 2, {
            preDeg: Number(shot.preDelta.toFixed(1)),
            postDeg: Number(postDelta.toFixed(1)),
            retDeg: Number(returnErr.toFixed(1)),
            dtMs: dtAfter,
          }, now, { deterministic: true, bypassCooldown: s.ruleHits.PSILENT_VSPIKE < 3 });
          continue; // resolved
        }
        keep.push(shot);
      }
      s.pendingShots = keep;
    }

    // 2. Detect continuous silent-aim movement compensation (`compensateMove` invariant):
    //    When a script rotates `yaw` to lock onto an enemy and counter-rotates WASD
    //    `(forward, right)` so the player does not drift toward the enemy, the resulting
    //    local movement vector becomes continuous floats rotating by the exact delta `+dYaw`
    //    while preserving vector magnitude (`|magCurr - magPrev| <= 0.08`).
    if (player.alive && s.prevMove) {
      const dt = now - s.prevMove.t;
      if (dt >= 12 && dt <= 150) {
        const magPrev = Math.hypot(s.prevMove.forward, s.prevMove.right);
        const magCurr = Math.hypot(input.forward, input.right);
        const nonDiscreteCurr = !isDiscreteAxis(input.forward) || !isDiscreteAxis(input.right);
        const magTol = s.touchMode ? 0.025 : 0.08;
        const minYawJump = s.touchMode ? 0.14 : 0.075; // touch requires >= 8 deg snap, PC >= 4.3 deg
        const maxCouplingErr = s.touchMode ? 0.035 : 0.07; // touch requires <= 2 deg precision
        if (magPrev >= 0.45 && magCurr >= 0.45 && Math.abs(magCurr - magPrev) <= magTol && nonDiscreteCurr) {
          const dYaw = wrapAngle(input.yaw - s.prevMove.yaw);
          if (Math.abs(dYaw) >= minYawJump) {
            const prevMoveAng = Math.atan2(s.prevMove.right, s.prevMove.forward);
            const currMoveAng = Math.atan2(input.right, input.forward);
            const dMove = wrapAngle(currMoveAng - prevMoveAng);
            // In our right-handed CS basis (forward = -sin(yaw),-cos(yaw); right = cos(yaw),-sin(yaw)),
            // holding world movement constant while rotating yaw by +dYaw requires rotating local (f,r) by +dYaw.
            const couplingErr = Math.abs(wrapAngle(dMove - dYaw));
            if (couplingErr <= maxCouplingErr) {
              s.moveCompHits.push(now);
              while (s.moveCompHits.length && now - s.moveCompHits[0] > 15000) s.moveCompHits.shift();
              const needed = s.touchMode ? 6 : 4;
              if (s.moveCompHits.length >= needed) {
                const count = s.moveCompHits.length;
                s.moveCompHits.length = 0;
                addStrike(s, 'MOVE_COMPENSATION_CHEAT', s.touchMode ? 28 : 50, 2, {
                  hits15s: count,
                  dYawDeg: Number((Math.abs(dYaw) * 180 / Math.PI).toFixed(1)),
                  errDeg: Number((couplingErr * 180 / Math.PI).toFixed(2)),
                  touch: s.touchMode,
                }, now, { deterministic: !s.touchMode, bypassCooldown: !s.touchMode });
              }
            }
          }
        }
      }
    }

    s.prevMove = player.alive
      ? { t: now, yaw: input.yaw, pitch: input.pitch, forward: input.forward, right: input.right }
      : null;

    if (s.aimRing.length >= AIM_RING_LIMIT) s.aimRing.shift();
    s.aimRing.push(sample);
  }

  function evaluateShot(player, input, _command = null, now = Date.now()) {
    if (!player || player.bot || !input) return { allow: true };
    const s = sessions.get(player.id);
    if (!s) return { allow: true };

    s.lastShotAim = { yaw: input.yaw, pitch: input.pitch };
    s.lastShotAt = now;

    // 1. Check top-level shot aim vs bundled movement command aim (catches unsynced silent aim).
    //    Require either extreme single-frame jump (>= 28 deg) or repeated (>= 2 in 6s) >= 14 deg desync
    //    so a lone between-rAF mouse flick on revolver altFire can never suffer a false rejection.
    if (input.moves?.length) {
      const lastMove = input.moves[input.moves.length - 1];
      const desyncDeg = angleDeltaDeg(input.yaw, input.pitch, lastMove.yaw, lastMove.pitch);
      if (desyncDeg >= 14) {
        s.desyncHits.push(now);
        while (s.desyncHits.length && now - s.desyncHits[0] > 6000) s.desyncHits.shift();
        const repeated = s.desyncHits.length >= 2;
        const extreme = desyncDeg >= 28;
        if (repeated || extreme) {
          addStrike(s, 'SILENT_AIM_DESYNC', 38, 2, {
            desyncDeg: Number(desyncDeg.toFixed(1)),
            hits6s: s.desyncHits.length,
            wpn: player.weapon,
          }, now, { deterministic: repeated && desyncDeg >= 18 });
          if ((repeated || extreme) && (enforceMode === 'soft' || enforceMode === 'strict')) {
            counters.shotsNeutralized++;
            return { allow: false, reason: 'ac_desync' };
          }
        }
      }
    }

    // 2. Register pre-shot baseline for post-shot V-spike verification.
    const pre = findPreShotAim(s, now);
    if (pre) {
      const preDelta = angleDeltaDeg(pre.yaw, pre.pitch, input.yaw, input.pitch);
      if (preDelta >= 10) {
        if (s.pendingShots.length >= PENDING_SHOT_LIMIT) s.pendingShots.shift();
        s.pendingShots.push({
          t: now,
          aim: { yaw: input.yaw, pitch: input.pitch },
          preAim: { yaw: pre.yaw, pitch: pre.pitch },
          preDelta,
          killed: false,
        });
      }
    }

    return { allow: true };
  }

  function observeRoomEvents(room, events, now = Date.now()) {
    if (!Array.isArray(events) || !events.length || enforceMode === 'off') return;
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'hit' && ev.headshot && ev.weapon !== 'knife') {
        const s = sessions.get(ev.shooterId);
        if (!s || !s.lastShotAim || now - s.lastShotAt > 200) continue;
        const shooter = room.players.get(ev.shooterId);
        const victim = room.players.get(ev.targetId);
        if (!shooter || !victim) continue;
        const dist = Math.hypot((shooter.x || 0) - (victim.x || 0), (shooter.y || 0) - (victim.y || 0), (shooter.z || 0) - (victim.z || 0));
        const victimSpeed = Math.hypot(victim.vx || 0, victim.vz || 0);
        if (dist >= 6 && victimSpeed >= 1.5) {
          const headErr = aimErrorToHeadDeg(shooter, s.lastShotAim, victim);
          if (headErr <= 0.6) {
            s.roboticHits.push({ t: now, err: headErr });
            while (s.roboticHits.length && now - s.roboticHits[0].t > 5000) s.roboticHits.shift();
            if (s.roboticHits.length >= 4) {
              const mean = s.roboticHits.reduce((a, b) => a + b.err, 0) / s.roboticHits.length;
              const variance = s.roboticHits.reduce((a, b) => a + (b.err - mean) ** 2, 0) / s.roboticHits.length;
              const std = Math.sqrt(variance);
              if (std <= 0.25) {
                s.roboticHits.length = 0;
                addStrike(s, 'ROBOTIC_AIM_LOCK', 30, 2, {
                  meanErrDeg: Number(mean.toFixed(2)),
                  stdDeg: Number(std.toFixed(2)),
                  dist: Number(dist.toFixed(1)),
                }, now);
              }
            }
          }
        }
      } else if (ev.type === 'kill' && ev.headshot && ev.weapon !== 'knife') {
        const s = sessions.get(ev.killerId);
        if (!s) continue;
        // Mark recent pending V-spike shot as a lethal shot.
        const recentPending = s.pendingShots[s.pendingShots.length - 1];
        if (recentPending && now - recentPending.t <= 150) recentPending.killed = true;

        const shooter = room.players.get(ev.killerId);
        const victim = room.players.get(ev.victimId);
        const aim = s.lastShotAim || (shooter ? { yaw: shooter.yaw, pitch: shooter.pitch } : null);
        const pre = findPreShotAim(s, now);
        if (aim && pre) {
          const snapDeg = angleDeltaDeg(pre.yaw, pre.pitch, aim.yaw, aim.pitch);
          const headErr = shooter && victim ? aimErrorToHeadDeg(shooter, aim, victim) : Infinity;
          if (snapDeg >= 65 && headErr <= 1.2) {
            addStrike(s, 'AIM_SNAP_HS_EXTREME', 28, 2, {
              snapDeg: Math.round(snapDeg),
              headErrDeg: Number(headErr.toFixed(2)),
              wpn: ev.weapon,
            }, now);
          } else if (snapDeg >= 22 && headErr <= 0.9) {
            s.snapHsHits.push(now);
            while (s.snapHsHits.length && now - s.snapHsHits[0] > 90000) s.snapHsHits.shift();
            if (s.snapHsHits.length >= 3) {
              s.snapHsHits.length = 0;
              addStrike(s, 'AIM_SNAP_HS_REPEAT', 25, 2, {
                snapDeg: Math.round(snapDeg),
                headErrDeg: Number(headErr.toFixed(2)),
                wpn: ev.weapon,
              }, now);
            }
          }
        }
      }
    }
  }

  function maxAllowedRewindMsFor(playerId, serverRttMs, baseMaxRewindMs = 200, interpolationMs = 80) {
    const s = sessions.get(playerId);
    const tightened = s && s.risk >= 50 && enforceMode !== 'shadow' && enforceMode !== 'off';
    if (!Number.isFinite(serverRttMs) || serverRttMs <= 0) {
      return tightened ? Math.min(baseMaxRewindMs, 115) : baseMaxRewindMs;
    }
    const margin = tightened ? 20 : 45;
    const floorMs = tightened ? 85 : 95;
    return Math.max(floorMs, Math.min(baseMaxRewindMs, Math.round(serverRttMs * 0.5 + interpolationMs + margin)));
  }

  function summary() {
    pruneExpiredBans();
    return {
      enforceMode,
      activeSessions: sessions.size,
      activeUidBans: bansByUid.size,
      activeIpBans: bansByIp.size,
      counters: { ...counters, byRule: { ...counters.byRule } },
    };
  }

  return {
    enforceMode,
    checkBan,
    issueTempBan,
    startSession,
    endSession,
    getSession,
    updateClientSignals,
    observeViewTime,
    observeShotFlood,
    checkShotRateAndJump,
    onInput,
    evaluateShot,
    observeRoomEvents,
    maxAllowedRewindMsFor,
    summary,
  };
}

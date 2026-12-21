import { eyePosition } from '../shared/aim.js';
import { createBanStore, DEFAULT_BAN_MS, formatBanRemaining } from './ban-store.js';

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
const EVIDENCE_WINDOW_MS = 120_000;
// These signatures already require a sequence of matching inputs or confirmed hits.
const repeatableSignatures = new Set(['MOVE_COMPENSATION_CHEAT', 'PSILENT_VSPIKE']);
const KD_HS_BAN_MIN_HUMAN_KILLS = 30;
const KD_HS_BAN_MIN_KD = 15;
const KD_HS_BAN_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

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
  nodeId = process.env.PERF_NODE_ID || 'local',
  enforceMode = normalizeEnforceMode(process.env.PERF_AC_ENFORCE),
  emitEvent = null,
  banFile = process.env.PERF_AC_BAN_FILE || '',
  persistBans = true,
  banDurationMs = Math.max(60000, Number(process.env.PERF_AC_BAN_MS) || DEFAULT_BAN_MS),
  banStore: externalBanStore = null,
  onBanIssued = null,
} = {}) {
  const sessions = new Map(); // playerId -> state
  const banStore = externalBanStore || createBanStore({
    filePath: banFile,
    persist: persistBans,
    nodeId,
    banDurationMs,
  });
  const counters = {
    checks: 0,
    strikes: 0,
    shotsNeutralized: 0,
    kicks: 0,
    bansIssued: 0,
    bansBlockedJoin: 0,
    byRule: Object.create(null),
  };

  function checkBan({ uid = null, ipHash = null, rawIp = null, now = Date.now() } = {}) {
    if (enforceMode === 'off' || enforceMode === 'shadow') return { banned: false };
    const res = banStore.checkBan({ uid, ipHash, rawIp, now });
    if (res.banned) counters.bansBlockedJoin++;
    return res;
  }

  function issueTempBan({ uid = null, ipHash = null, rawIp = null, reason = 'ANTICHEAT', durationMs = null, nm = '', banIp = null, now = Date.now() } = {}) {
    const res = banStore.recordBan({
      uid,
      ipHash,
      rawIp,
      reason,
      durationMs,
      node: nodeId,
      nm,
      banIp,
      now,
    });
    if (res.changed) {
      counters.bansIssued++;
      try {
        onBanIssued?.({
          uid,
          ipHash: ipHash || (rawIp ? banStore.hashIp(rawIp) : ''),
          reason,
          durationMs: res.uidRecord ? Math.max(60000, res.uidRecord.until - now) : (res.ipRecord ? Math.max(60000, res.ipRecord.until - now) : banStore.baseBanMs),
          nm,
          offenses: res.uidRecord?.offenses || res.ipRecord?.offenses || 1,
          banIp: Boolean(res.ipRecord),
          node: nodeId,
        });
      } catch {}
    }
    return res;
  }

  function kickBannedSessions(now = Date.now()) {
    if (enforceMode === 'off' || enforceMode === 'shadow') return 0;
    let kickedCount = 0;
    for (const s of sessions.values()) {
      if (s.kicked) continue;
      const check = banStore.checkBan({
        uid: s.uid,
        ipHash: s.banIpHash || s.ipHash,
        now,
      });
      if (!check.banned) continue;
      s.kicked = true;
      counters.kicks++;
      kickedCount++;
      const remainingSec = Math.max(60, Number(check.remainingSec) || Math.ceil(banStore.baseBanMs / 1000));
      emitEvent?.({
        t: Math.floor(now / 1000),
        k: 'ac',
        rule: 'AC_BAN_SYNC_KICK',
        sev: 3,
        m: mapId,
        r: s.room,
        md: s.mode,
        uid: s.uid || 'anon',
        iph: s.ipHash,
        nm: s.name,
        val: {
          by: check.by,
          reason: check.reason,
          banDays: Math.round((remainingSec / 86400) * 10) / 10,
        },
      });
      try {
        s.onKick?.({
          reason: check.reason || 'BANNED',
          risk: Math.round(s.risk),
          message: `检测到异常作弊行为，当前账号已断开并封禁（${formatBanRemaining(remainingSec)}）。`,
        });
      } catch {}
    }
    return kickedCount;
  }

  function mergeBans(snapshot, now = Date.now()) {
    const changed = banStore.mergeSnapshot(snapshot, now);
    if (changed) kickBannedSessions(now);
    return changed;
  }

  function refreshEvidence(s, now) {
    const cutoff = now - EVIDENCE_WINDOW_MS;
    if (s.evidence.length && s.evidence[0].at <= cutoff) {
      s.evidence = s.evidence.filter((entry) => entry.at > cutoff);
      s.highRules.clear();
      s.deterministicHits = 0;
      s.risk = 0;
      for (const entry of s.evidence) {
        s.highRules.add(entry.rule);
        if (entry.deterministic) s.deterministicHits++;
        decayRisk(s, entry.at);
        s.risk = Math.min(300, s.risk + entry.points);
      }
    }
    decayRisk(s, now);
  }

  function decayRisk(s, now) {
    const elapsedMin = Math.max(0, now - s.riskUpdatedAt) / 60000;
    s.risk = Math.max(0, s.risk - elapsedMin * RISK_DECAY_PER_MIN);
    s.riskUpdatedAt = now;
  }

  function addStrike(s, rule, points, sev, detail, now = Date.now(), { deterministic = false, bypassCooldown = false, cooldownMs = RULE_COOLDOWN_MS } = {}) {
    if (enforceMode === 'off') return false;
    refreshEvidence(s, now);
    const lastAt = s.ruleCooldowns[rule] ?? -Infinity;
    if (!bypassCooldown && now - lastAt < cooldownMs) return false;
    s.ruleCooldowns[rule] = now;
    s.ruleHits[rule] = (s.ruleHits[rule] || 0) + 1;
    const eligible = sev >= 2 && !rule.startsWith('CLIENT_');
    if (eligible) {
      s.evidence.push({ at: now, rule, points, deterministic });
      s.risk = Math.min(300, s.risk + points);
      if (deterministic) s.deterministicHits++;
      s.highRules.add(rule);
    }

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

    if (eligible) maybeEnforce(s, rule, now);
    return true;
  }

  function maybeEnforce(s, triggerRule, now) {
    if (s.kicked || enforceMode === 'shadow' || enforceMode === 'off') return;
    const kickThreshold = enforceMode === 'strict' ? 75 : 100;
    const strongRules = new Set(s.evidence.filter((entry) => entry.deterministic).map((entry) => entry.rule));
    const repeatedSignature = repeatableSignatures.has(triggerRule)
      && s.evidence.filter((entry) => entry.deterministic && entry.rule === triggerRule).length >= 2;
    const corroborated = strongRules.size >= 2
      || (strongRules.size >= 1 && s.highRules.size >= 2 && s.risk >= kickThreshold);
    if (!repeatedSignature && !corroborated) return;
    const durationMs = s.highRules.has('KD_HS_EXTREME') ? KD_HS_BAN_MS : null;

    s.kicked = true;
    counters.kicks++;
    const hasValidUid = Boolean(typeof s.uid === 'string' && s.uid.trim() && s.uid.trim().toLowerCase() !== 'anon');
    const banRes = issueTempBan({
      uid: s.uid,
      ipHash: s.banIpHash || s.ipHash,
      reason: triggerRule,
      banIp: !hasValidUid,
      durationMs,
      nm: s.name,
      now,
    });
    const activeRec = banRes?.uidRecord || banRes?.ipRecord;
    const remainingSec = activeRec ? Math.max(60, Math.ceil((activeRec.until - now) / 1000)) : 0;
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
      val: {
        trigger: triggerRule,
        risk: Math.round(s.risk),
        det: s.deterministicHits,
        rules: [...s.highRules],
        banDays: activeRec ? Math.round((remainingSec / 86400) * 10) / 10 : 0,
        ipBanned: Boolean(banRes?.ipRecord),
      },
    });
    try {
      s.onKick?.({
        reason: triggerRule,
        risk: Math.round(s.risk),
        message: activeRec
          ? `检测到异常作弊行为，当前账号已断开并封禁（${formatBanRemaining(remainingSec)}）。`
          : '检测到异常作弊行为，已断开当前连接。',
      });
    } catch {}
  }

  function startSession({ playerId, uid = null, ipHash = '', banIpHash = '', name = 'Player', room = '', mode = 'defuse', touchMode = false, onKick = null }) {
    const now = Date.now();
    const s = {
      playerId,
      uid: uid || null,
      ipHash: String(ipHash || ''),
      banIpHash: String(banIpHash || ''),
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
      evidence: [],
      ruleHits: Object.create(null),
      ruleCooldowns: Object.create(null),
      // Hot-path sliding windows
      aimRing: [],
      prevMove: null,
      analogIdleFrames: 0,
      lastInputAt: 0,
      resumeGraceUntil: 0,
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
      lastShotSeq: 0,
      lastShotAt: 0,
      kills: 0,
      deaths: 0,
      headshots: 0,
      humanKills: 0,
      humanHeadshots: 0,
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
    // Skip logging stale viewTime right after a >1s alt-tab / lag stall (shotTargets still clamps safely).
    if (now < s.resumeGraceUntil) return;
    const requestedRewind = receivedAt - viewTime;
    // shotTargets() already strictly clamps viewTime to maxAllowedRewindMs, neutralizing
    // backtrack exploits without penalizing normal 60-300ms RTT/FPS jitter. Only flag
    // blatant forged ancient timestamps (> 1200ms stale) as a low-severity corroborating signal.
    if (requestedRewind > Math.max(1200, maxAllowedRewindMs + 900)) {
      s.backtrackHits.push(now);
      while (s.backtrackHits.length && now - s.backtrackHits[0] > 30000) s.backtrackHits.shift();
      if (s.backtrackHits.length >= 4) {
        s.backtrackHits.length = 0;
        addStrike(s, 'BACKTRACK_SPOOF', 8, 1, { reqMs: Math.round(requestedRewind), maxMs: Math.round(maxAllowedRewindMs) }, now);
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
    const prevShotId = player.lastShotId || 0;
    // Client shotId is page-lifetime monotonic and may start > 64 after switching rooms or reconnecting.
    // Only flag huge mid-session jumps after the first shot initializes prevShotId.
    if (prevShotId > 0) {
      const jump = input.shotId - prevShotId;
      if (jump > 256) {
        if (s) observeShotFlood(player.id, { reason: 'shot_id_jump', jumpSize: jump }, now);
        return { allow: false, reason: 'shot_id_jump' };
      }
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

  function findPreShotAim(s, shotAt, beforeSeq = Infinity) {
    // Find clean angle sample strictly BEFORE `beforeSeq` (prevents fireQueue-delayed
    // shots from comparing against newer post-turn packets) within 10ms..95ms prior.
    let best = null;
    for (let i = s.aimRing.length - 1; i >= 0; i--) {
      const sample = s.aimRing[i];
      if (Number.isFinite(beforeSeq) && sample.seq >= beforeSeq) continue;
      const age = shotAt - sample.t;
      if (age < 10) continue;
      if (age > 95) break;
      best = sample;
      break;
    }
    return best;
  }

  function findPostShotAim(s, shotAt, afterSeq) {
    for (let i = 0; i < s.aimRing.length; i++) {
      const sample = s.aimRing[i];
      if (sample.seq <= afterSeq) continue;
      const dtAfter = sample.t - shotAt;
      if (dtAfter < 10) continue;
      if (dtAfter > 120) break;
      return sample;
    }
    return null;
  }

  function evaluateVSpike(s, shot, postAim, postT, now) {
    const dtAfter = postT - shot.t;
    if (dtAfter < 10 || dtAfter > 120) return false;
    const postDelta = angleDeltaDeg(shot.aim.yaw, shot.aim.pitch, postAim.yaw, postAim.pitch);
    const returnErr = angleDeltaDeg(shot.preAim.yaw, shot.preAim.pitch, postAim.yaw, postAim.pitch);
    if (shot.preDelta >= 12 && postDelta >= 12 && returnErr <= Math.min(1.8, shot.preDelta * 0.15)) {
      // Only a V-spike shot that actually hits or kills a player counts as a deterministic
      // auto-ban strike; missed shots can be caused by browser Pointer Lock cursor-warp spikes
      // (+170 deg then -170 deg bounce) and are logged as low-weight telemetry only.
      const landed = Boolean(shot.hit || shot.killed);
      const pts = shot.killed ? 55 : (shot.hit ? 48 : 12);
      const sev = landed ? 2 : 1;
      addStrike(s, 'PSILENT_VSPIKE', pts, sev, {
        preDeg: Number(shot.preDelta.toFixed(1)),
        postDeg: Number(postDelta.toFixed(1)),
        retDeg: Number(returnErr.toFixed(1)),
        dtMs: dtAfter,
        hit: Boolean(shot.hit),
        killed: Boolean(shot.killed),
      }, now, { deterministic: landed, bypassCooldown: landed && s.ruleHits.PSILENT_VSPIKE < 3 });
      return true;
    }
    return false;
  }

  function onInput(player, input, _rawMsg = null, now = Date.now()) {
    if (!player || player.bot || !input) return;
    const s = sessions.get(player.id);
    if (!s) return;
    counters.checks++;
    if (s.lastInputAt > 0 && now - s.lastInputAt > 1000) {
      s.resumeGraceUntil = now + 1500;
    }
    s.lastInputAt = now;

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
        if (shot.seq > 0 && input.seq <= shot.seq) {
          keep.push(shot);
          continue;
        }
        const dtAfter = now - shot.t;
        if (dtAfter > 120) continue; // expired cleanly (human kept looking at new angle)
        if (dtAfter < 10) {
          keep.push(shot);
          continue;
        }
        if (evaluateVSpike(s, shot, input, now, now)) continue; // resolved
        keep.push(shot);
      }
      s.pendingShots = keep;
    }

    // 2. Detect continuous silent-aim movement compensation (`compensateMove` invariant):
    //    When a script rotates `yaw` to lock onto an enemy while firing and counter-rotates
    //    WASD `(forward, right)` via cos/sin, the resulting local vector rotates by exact `+dYaw`
    //    (err <= 0.7 deg) while preserving norm (`|magCurr - magPrev| <= 0.008`).
    //    Also auto-detect analog/mobile sticks server-side (works even for older clients that
    //    do not yet report `tm: 1`), so mobile touch players are never false-flagged.
    if (player.alive && s.prevMove) {
      const dt = now - s.prevMove.t;
      if (dt >= 12 && dt <= 150) {
        const magPrev = Math.hypot(s.prevMove.forward, s.prevMove.right);
        const magCurr = Math.hypot(input.forward, input.right);
        const nonDiscreteCurr = !isDiscreteAxis(input.forward) || !isDiscreteAxis(input.right);
        const dYaw = wrapAngle(input.yaw - s.prevMove.yaw);
        const inCombat = Boolean(input.fire || input.fire2 || (now - s.lastShotAt <= 400));

        // Passive analog-stick detection: continuous axes while walking normally without firing/snapping.
        if (nonDiscreteCurr && !inCombat && Math.abs(dYaw) < 0.04) {
          s.analogIdleFrames = Math.min(100, s.analogIdleFrames + 1);
        }

        const isAnalogStick = s.touchMode || s.analogIdleFrames >= 4;
        const magTol = isAnalogStick ? 0.004 : 0.008;
        const minYawJump = isAnalogStick ? 0.26 : 0.175; // >= 10 deg PC, >= 15 deg analog
        const maxCouplingErr = isAnalogStick ? 0.006 : 0.012; // <= 0.7 deg PC, <= 0.35 deg analog
        if (inCombat && magPrev >= 0.45 && magCurr >= 0.45 && Math.abs(magCurr - magPrev) <= magTol && nonDiscreteCurr) {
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
              const needed = isAnalogStick ? 6 : 4;
              if (s.moveCompHits.length >= needed) {
                const count = s.moveCompHits.length;
                s.moveCompHits.length = 0;
                addStrike(s, 'MOVE_COMPENSATION_CHEAT', isAnalogStick ? 20 : 50, isAnalogStick ? 1 : 2, {
                  hits15s: count,
                  dYawDeg: Number((Math.abs(dYaw) * 180 / Math.PI).toFixed(1)),
                  errDeg: Number((couplingErr * 180 / Math.PI).toFixed(2)),
                  touch: isAnalogStick,
                }, now, { deterministic: !isAnalogStick, bypassCooldown: !isAnalogStick });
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

  function evaluateShot(player, input, command = null, now = Date.now()) {
    if (!player || player.bot || !input) return { allow: true };
    const s = sessions.get(player.id);
    if (!s) return { allow: true };

    const shotSeq = Number(input.seq) || 0;
    const shotAt = Number.isFinite(command?.receivedAt) ? command.receivedAt : now;
    s.lastShotAim = { yaw: input.yaw, pitch: input.pitch };
    s.lastShotSeq = shotSeq;
    s.lastShotAt = shotAt;

    // 1. Check top-level shot aim vs bundled movement command aim (catches unsynced silent aim).
    //    - Lone 14..27.9 deg between-rAF flick is tolerated (never false-rejects revolver altFire).
    //    - Repeated (>= 2 in 6s) >= 14 deg OR single >= 28 deg neutralizes the shot.
    //    - Large deviations contribute evidence within the rolling window.
    //      Desync alone blocks the shot and opens a review case.
    if (input.moves?.length) {
      const lastMove = input.moves[input.moves.length - 1];
      const desyncDeg = angleDeltaDeg(input.yaw, input.pitch, lastMove.yaw, lastMove.pitch);
      if (desyncDeg >= 14) {
        s.desyncHits.push(now);
        while (s.desyncHits.length && now - s.desyncHits[0] > 6000) s.desyncHits.shift();
        const repeated = s.desyncHits.length >= 2;
        const extreme = desyncDeg >= 28;
        const severe = desyncDeg >= 35;
        if (repeated || extreme) {
          // Neutralize every desynced shot immediately so zero illegal damage lands,
          // but enforce a 20s strike cooldown so a single browser cursor-warp burst /
          // mirror bounce (+warp / -warp) never double-counts into an instant 7-day false ban.
          addStrike(s, 'SILENT_AIM_DESYNC', severe ? 50 : 38, 2, {
            desyncDeg: Number(desyncDeg.toFixed(1)),
            hits6s: s.desyncHits.length,
            wpn: player.weapon,
          }, now, {
            deterministic: severe || (repeated && desyncDeg >= 18),
            bypassCooldown: false,
            cooldownMs: 20000,
          });
          if ((repeated || extreme) && (enforceMode === 'soft' || enforceMode === 'strict')) {
            counters.shotsNeutralized++;
            return { allow: false, reason: 'ac_desync' };
          }
        }
      }
    }

    // 2. Register strictly seq-ordered pre-shot baseline for post-shot V-spike verification.
    //    Using `shotSeq` + `shotAt` (command.receivedAt) guarantees fireQueue-delayed shots
    //    NEVER compare against newer post-turn packets in aimRing.
    const pre = findPreShotAim(s, shotAt, shotSeq > 0 ? shotSeq : Infinity);
    if (pre) {
      const preDelta = angleDeltaDeg(pre.yaw, pre.pitch, input.yaw, input.pitch);
      if (preDelta >= 12) {
        const shotRec = {
          seq: shotSeq,
          t: shotAt,
          aim: { yaw: input.yaw, pitch: input.pitch },
          preAim: { yaw: pre.yaw, pitch: pre.pitch },
          preDelta,
          hit: false,
          killed: false,
        };
        const alreadyPost = shotSeq > 0 ? findPostShotAim(s, shotAt, shotSeq) : null;
        if (alreadyPost) {
          evaluateVSpike(s, shotRec, alreadyPost, alreadyPost.t, now);
        } else if (now - shotAt <= 120) {
          if (s.pendingShots.length >= PENDING_SHOT_LIMIT) s.pendingShots.shift();
          s.pendingShots.push(shotRec);
        }
      }
    }

    return { allow: true };
  }

  function observeRoomEvents(room, events, now = Date.now()) {
    if (!Array.isArray(events) || !events.length || enforceMode === 'off') return;
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'hit' && ev.weapon !== 'knife') {
        const s = sessions.get(ev.shooterId);
        if (!s) continue;
        const recentPendingHit = s.pendingShots[s.pendingShots.length - 1];
        if (recentPendingHit && now - recentPendingHit.t <= 150) recentPendingHit.hit = true;
        if (!ev.headshot || !s.lastShotAim || now - s.lastShotAt > 200) continue;
        const shooter = room.players.get(ev.shooterId);
        const victim = room.players.get(ev.targetId);
        if (!shooter || !victim) continue;
        const dist = Math.hypot((shooter.x || 0) - (victim.x || 0), (shooter.y || 0) - (victim.y || 0), (shooter.z || 0) - (victim.z || 0));
        const victimSpeed = Math.hypot(victim.vx || 0, victim.vz || 0);
        if (dist >= 6 && victimSpeed >= 1.5) {
          const headErr = aimErrorToHeadDeg(shooter, s.lastShotAim, victim);
          if (headErr <= 0.65) {
            s.roboticHits.push({ t: now, err: headErr });
            while (s.roboticHits.length && now - s.roboticHits[0].t > 30000) s.roboticHits.shift();
            if (s.roboticHits.length >= 5) {
              const mean = s.roboticHits.reduce((a, b) => a + b.err, 0) / s.roboticHits.length;
              const variance = s.roboticHits.reduce((a, b) => a + (b.err - mean) ** 2, 0) / s.roboticHits.length;
              const std = Math.sqrt(variance);
              if (std <= 0.25) {
                s.roboticHits.length = 0;
                addStrike(s, 'ROBOTIC_AIM_LOCK', 38, 2, {
                  meanErrDeg: Number(mean.toFixed(2)),
                  stdDeg: Number(std.toFixed(2)),
                  dist: Number(dist.toFixed(1)),
                }, now, { deterministic: true });
              }
            }
          }
        }
      } else if (ev.type === 'kill') {
        const victimSession = sessions.get(ev.victimId);
        if (victimSession) victimSession.deaths++;

        const killerSessionId = ev.killerControllerId || ev.killerId;
        const s = sessions.get(killerSessionId);
        if (!s) continue;

        const credited = ev.credited !== false && ev.killerId !== ev.victimId;
        const shooter = room.players.get(ev.killerId);
        const victim = room.players.get(ev.victimId);
        if (credited) {
          s.kills++;
          if (ev.headshot) s.headshots++;
          const victimIsHuman = Boolean(victim && (!victim.bot || victim.controllerId));
          if (victimIsHuman) {
            s.humanKills++;
            if (ev.headshot) s.humanHeadshots++;
            // Extreme statistics open a case. Automatic bans also require corroboration.
            // humanKills / max(1, deaths) > 15 (>= 30 human kills) AND humanHeadshots / humanKills > 90%.
            if (!s.kicked && s.humanKills >= KD_HS_BAN_MIN_HUMAN_KILLS) {
              const denom = Math.max(1, s.deaths);
              if (s.humanKills > KD_HS_BAN_MIN_KD * denom && s.humanHeadshots * 10 > s.humanKills * 9) {
                addStrike(s, 'KD_HS_EXTREME', 120, 3, {
                  k: s.kills,
                  d: s.deaths,
                  hk: s.humanKills,
                  hhs: s.humanHeadshots,
                  kd: Number((s.humanKills / denom).toFixed(2)),
                  hsPct: Math.round((s.humanHeadshots / s.humanKills) * 100),
                  wpn: ev.weapon,
                }, now, { cooldownMs: EVIDENCE_WINDOW_MS });
                if (s.kicked) continue;
              }
            }
          }
        }

        if (!ev.headshot || ev.weapon === 'knife') continue;
        // Mark recent pending V-spike shot as a lethal shot.
        const recentPending = s.pendingShots[s.pendingShots.length - 1];
        if (recentPending && now - recentPending.t <= 150) recentPending.killed = true;

        const aim = s.lastShotAim || (shooter ? { yaw: shooter.yaw, pitch: shooter.pitch } : null);
        const pre = findPreShotAim(s, s.lastShotAt || now, s.lastShotSeq > 0 ? s.lastShotSeq : Infinity);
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

  function maxAllowedRewindMsFor(playerId, serverRttMs, baseMaxRewindMs = 200, interpolationMs = 80, now = Date.now()) {
    const s = sessions.get(playerId);
    if (s?.evidence.length) refreshEvidence(s, now);
    const tightened = s && s.risk >= 50 && enforceMode !== 'shadow' && enforceMode !== 'off';
    if (!Number.isFinite(serverRttMs) || serverRttMs <= 0) {
      return tightened ? Math.min(baseMaxRewindMs, 115) : baseMaxRewindMs;
    }
    const margin = tightened ? 20 : 45;
    const floorMs = tightened ? 85 : 95;
    return Math.max(floorMs, Math.min(baseMaxRewindMs, Math.round(serverRttMs * 0.5 + interpolationMs + margin)));
  }

  function summary() {
    const bm = banStore.meta();
    return {
      enforceMode,
      defaultBanDays: bm.defaultBanDays,
      banVersion: bm.version,
      activeSessions: sessions.size,
      activeUidBans: bm.activeUidBans,
      activeIpBans: bm.activeIpBans,
      counters: { ...counters, byRule: { ...counters.byRule } },
    };
  }

  return {
    enforceMode,
    banStore,
    checkBan,
    issueTempBan,
    kickBannedSessions,
    mergeBans,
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

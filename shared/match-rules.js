// MR12 derives from Valve's competitive cfg; repeat MR3 is this room's tie policy.
// Supports configurable match win targets:
//   - Defuse: 5 / 10 / 16 wins (plus legacy 13 for backward compatibility)
//   - Deathmatch: 40 / 70 / 100 kills
// Quick-join auto-creation always selects the shortest tier (defuse: 5, deathmatch: 40).
export const MATCH_RULES = Object.freeze({
  regulationHalfRounds: 12,
  regulationWinTarget: 13,
  overtimeHalfRounds: 3,
  overtimeStartMoney: 10000,
  deathmatchWinTarget: 100,
});

export const DEFUSE_WIN_TARGETS = Object.freeze([5, 10, 16]);
export const DEATHMATCH_WIN_TARGETS = Object.freeze([40, 70, 100]);
export const QUICK_JOIN_WIN_TARGETS = Object.freeze({
  defuse: 5,
  deathmatch: 40,
});

// Room hard-termination countdowns (seconds), calibrated from production room durations
// (215 live rooms: defuse MR12 avg 11.6m / p90 29.9m; deathmatch 100 avg 8.3m / p90 16.0m / max AFK 54.9m).
export const ROOM_TIME_LIMIT_SECONDS = Object.freeze({
  defuse: Object.freeze({ 5: 900, 10: 1500, 13: 1800, 16: 2100 }),
  deathmatch: Object.freeze({ 40: 600, 70: 900, 100: 1200 }),
});

const ALLOWED_DEFUSE_TARGETS = new Set([...DEFUSE_WIN_TARGETS, MATCH_RULES.regulationWinTarget]);
const ALLOWED_DEATHMATCH_TARGETS = new Set(DEATHMATCH_WIN_TARGETS);

export const TEAM_IDS = Object.freeze(['A', 'B']);
export const oppositeSide = side => side === 'CT' ? 'T' : 'CT';
export function botCount(value, fallback = 6) { return Number.isInteger(value) && value >= 0 && value <= 9 ? value : fallback; }

export function isAllowedWinTarget(mode, value) {
  const n = Number(value);
  if (!Number.isInteger(n)) return false;
  return mode === 'deathmatch' ? ALLOWED_DEATHMATCH_TARGETS.has(n) : ALLOWED_DEFUSE_TARGETS.has(n);
}

export function normalizeWinTarget(mode, value, fallback = null) {
  const isDm = mode === 'deathmatch';
  const n = Number(value);
  if (Number.isInteger(n) && isAllowedWinTarget(isDm ? 'deathmatch' : 'defuse', n)) return n;
  if (Number.isInteger(fallback) && isAllowedWinTarget(isDm ? 'deathmatch' : 'defuse', fallback)) return fallback;
  return isDm ? MATCH_RULES.deathmatchWinTarget : MATCH_RULES.regulationWinTarget;
}

export function roomTimeLimitSeconds(mode, winTarget) {
  const isDm = mode === 'deathmatch';
  const target = normalizeWinTarget(isDm ? 'deathmatch' : 'defuse', winTarget);
  const table = isDm ? ROOM_TIME_LIMIT_SECONDS.deathmatch : ROOM_TIME_LIMIT_SECONDS.defuse;
  return table[target] ?? (isDm ? 1200 : 1800);
}

/** Decisions apply between rounds. Scores belong to teams, never their current side. */
export function defuseDecision(scores, roundsPlayed, regulationWinTarget = MATCH_RULES.regulationWinTarget) {
  const regTarget = normalizeWinTarget('defuse', regulationWinTarget, MATCH_RULES.regulationWinTarget);
  const halfRounds = regTarget - 1;
  const regMaxRounds = halfRounds * 2;
  const otHalf = MATCH_RULES.overtimeHalfRounds;
  const otSet = otHalf * 2;
  const otFirstTarget = halfRounds + otHalf + 1;
  const base = { period: 'regulation', overtimeNumber: 0, winTarget: regTarget, winnerTeamId: null, swapSides: false, resetMoney: null };
  if (roundsPlayed <= regMaxRounds) {
    const winner = TEAM_IDS.find(id => scores[id] >= regTarget);
    if (winner) return { ...base, winnerTeamId: winner };
    if (roundsPlayed === halfRounds) return { ...base, swapSides: true, resetMoney: 800 };
    if (roundsPlayed === regMaxRounds) return { ...base, period: 'overtime', overtimeNumber: 1, winTarget: otFirstTarget, resetMoney: MATCH_RULES.overtimeStartMoney };
    return base;
  }
  const block = Math.floor((roundsPlayed - (regMaxRounds + 1)) / otSet);
  const target = otFirstTarget + block * otHalf;
  const decision = { ...base, period: 'overtime', overtimeNumber: block + 1, winTarget: target };
  const winner = TEAM_IDS.find(id => scores[id] >= target);
  if (winner) return { ...decision, winnerTeamId: winner };
  const inBlock = (roundsPlayed - regMaxRounds) % otSet;
  if (inBlock === otHalf) return { ...decision, swapSides: true, resetMoney: MATCH_RULES.overtimeStartMoney };
  if (inBlock === 0) return { ...decision, overtimeNumber: block + 2, winTarget: target + otHalf, swapSides: true, resetMoney: MATCH_RULES.overtimeStartMoney };
  return decision;
}

export const grenadeMode = (primary, secondary) => primary && secondary ? 'lob' : secondary ? 'drop' : 'full';
export const grenadeStrength = mode => mode === 'drop' ? 0 : mode === 'lob' ? .5 : 1;

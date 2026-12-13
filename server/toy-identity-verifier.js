/**
 * Zero-dependency ES256 JWKS verifier for Bilibili Toy SDK `toy.getIdentityToken()` JWTs.
 *
 * Official Bilibili Toy specification:
 *  - JWKS endpoint: https://api.bilibili.com/x/toy/open/identity/jwks
 *  - Algorithm:     ES256 (ECDSA P-256 + SHA-256, IEEE P1363 64-byte signature)
 *  - Claims:
 *      iss = "https://api.bilibili.com/x/toy"
 *      aud = "toy:<Toy ID>" (e.g. "toy:60036873452544")
 *      sub = verified toyOpenId
 *      exp = unix seconds (default 10 min TTL)
 *      jti = token ID
 *
 * Modes (hot-switchable via cluster-config.json `identityMode` or env `PERF_TOY_IDENTITY_MODE`):
 *  - "optional" (default): verify token when present and override UID with verified `sub`;
 *                          gracefully allow legacy/guest/preview connections without a token.
 *  - "enforce":            require a valid Bilibili Toy JWT to enter online rooms;
 *                          blocks headless scripts, forged UIDs, and unauthenticated bypasses.
 *  - "off":                disable verification entirely.
 */
import crypto from 'node:crypto';

export const DEFAULT_TOY_JWKS_URL = 'https://api.bilibili.com/x/toy/open/identity/jwks';
export const DEFAULT_TOY_ISSUER = 'https://api.bilibili.com/x/toy';
export const DEFAULT_TOY_ID = '60036873452544';

const MAX_JWT_LEN = 4096;
const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_UNKNOWN_KID_COOLDOWN_MS = 30 * 1000;
const DEFAULT_CLOCK_SKEW_SEC = 30;
const VALID_MODES = new Set(['off', 'optional', 'enforce']);

export function normalizeIdentityMode(raw, fallback = 'optional') {
  const s = String(raw || '').trim().toLowerCase();
  if (VALID_MODES.has(s)) return s;
  return VALID_MODES.has(fallback) ? fallback : 'optional';
}

function decodeBase64UrlToBuffer(seg) {
  if (typeof seg !== 'string' || !seg || !/^[A-Za-z0-9_-]+$/.test(seg)) return null;
  const padLen = (4 - (seg.length % 4)) % 4;
  const b64 = seg.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  try {
    return Buffer.from(b64, 'base64');
  } catch {
    return null;
  }
}

function decodeJsonSegment(seg) {
  const buf = decodeBase64UrlToBuffer(seg);
  if (!buf || buf.length === 0 || buf.length > 2048) return null;
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseAudiences(toyIds) {
  const out = new Set();
  const list = Array.isArray(toyIds) ? toyIds : String(toyIds || '').split(',');
  for (const item of list) {
    const clean = String(item || '').trim();
    if (!clean) continue;
    if (clean.startsWith('toy:')) out.add(clean);
    else if (/^\d{4,24}$/.test(clean)) out.add('toy:' + clean);
  }
  return out;
}

function buildKeyMap(keys) {
  const map = new Map();
  const list = Array.isArray(keys) ? keys : [];
  for (const jwk of list) {
    if (!jwk || typeof jwk !== 'object') continue;
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') continue;
    if (jwk.use && jwk.use !== 'sig') continue;
    if (jwk.alg && jwk.alg !== 'ES256') continue;
    try {
      const keyObj = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      const kid = typeof jwk.kid === 'string' && jwk.kid.trim() ? jwk.kid.trim() : `__idx_${map.size}`;
      map.set(kid, keyObj);
    } catch {}
  }
  return map;
}

export function createToyIdentityVerifier({
  jwksUrl = process.env.PERF_TOY_JWKS_URL || DEFAULT_TOY_JWKS_URL,
  issuer = process.env.PERF_TOY_ISSUER || DEFAULT_TOY_ISSUER,
  toyId = process.env.PERF_TOY_ID || DEFAULT_TOY_ID,
  toyIds = process.env.PERF_TOY_IDS || '',
  mode = process.env.PERF_TOY_IDENTITY_MODE || 'optional',
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  unknownKidCooldownMs = DEFAULT_UNKNOWN_KID_COOLDOWN_MS,
  clockSkewSec = DEFAULT_CLOCK_SKEW_SEC,
  staticKeys = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  let currentMode = normalizeIdentityMode(mode, 'optional');
  const allowedAudiences = parseAudiences(toyIds || toyId);
  if (allowedAudiences.size === 0) allowedAudiences.add('toy:' + DEFAULT_TOY_ID);

  let keyMap = staticKeys ? buildKeyMap(staticKeys) : new Map();
  let lastFetchAt = staticKeys ? Date.now() : 0;
  let lastAttemptAt = staticKeys ? Date.now() : 0;
  let lastFetchError = '';
  let inFlightFetch = null;
  let warmTimer = null;
  let closed = false;
  let consecutiveFailures = 0;

  const stats = {
    verifiedJoins: 0,
    unverifiedJoins: 0,
    invalidTokens: 0,
    rejectedJoins: 0,
    verifiedReports: 0,
    jwksFetches: 0,
  };

  async function refreshJwks({ force = false, timeoutMs = 10000 } = {}) {
    if (staticKeys) return keyMap.size > 0;
    const now = Date.now();
    if (!force && keyMap.size > 0 && now - lastFetchAt < cacheTtlMs) return true;
    const failureCooldownMs = Math.min(unknownKidCooldownMs, 10000);
    if (!force && keyMap.size === 0 && lastAttemptAt > 0 && now - lastAttemptAt < failureCooldownMs) return false;
    if (force && lastAttemptAt > 0 && now - lastAttemptAt < unknownKidCooldownMs) return keyMap.size > 0;
    if (inFlightFetch) return inFlightFetch;
    if (typeof fetchImpl !== 'function' || !jwksUrl) return false;

    inFlightFetch = (async () => {
      lastAttemptAt = Date.now();
      try {
        stats.jwksFetches++;
        const res = await fetchImpl(jwksUrl, {
          headers: { Accept: 'application/json' },
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const body = await res.json();
        const rawKeys = Array.isArray(body?.keys) ? body.keys : (Array.isArray(body?.data?.keys) ? body.data.keys : []);
        const nextMap = buildKeyMap(rawKeys);
        if (nextMap.size === 0) throw new Error('EMPTY_JWKS');
        keyMap = nextMap;
        lastFetchAt = Date.now();
        lastFetchError = '';
        consecutiveFailures = 0;
        return true;
      } catch (err) {
        consecutiveFailures++;
        lastFetchError = String(err?.message || 'JWKS_FETCH_FAILED').slice(0, 120);
        return keyMap.size > 0;
      } finally {
        inFlightFetch = null;
      }
    })();
    return inFlightFetch;
  }

  function scheduleNextWarm() {
    if (closed || staticKeys) return;
    if (warmTimer) {
      clearTimeout(warmTimer);
      warmTimer = null;
    }
    const delayMs = keyMap.size > 0
      ? Math.max(60_000, cacheTtlMs)
      : Math.min(60_000, [3000, 10_000, 30_000, 60_000][Math.min(consecutiveFailures, 3)]);
    warmTimer = setTimeout(() => {
      warmTimer = null;
      if (closed) return;
      void refreshJwks({ force: false }).finally(() => scheduleNextWarm());
    }, delayMs);
    warmTimer.unref?.();
  }

  function startWarmLoop() {
    if (closed || staticKeys) return Promise.resolve(keyMap.size > 0);
    return refreshJwks({ force: false }).finally(() => scheduleNextWarm());
  }

  function close() {
    closed = true;
    if (warmTimer) {
      clearTimeout(warmTimer);
      warmTimer = null;
    }
  }

  function findKey(kid) {
    if (kid && keyMap.has(kid)) return keyMap.get(kid);
    if (!kid && keyMap.size === 1) return keyMap.values().next().value;
    return null;
  }

  async function verifyToken(rawToken, { now = Date.now() } = {}) {
    if (currentMode === 'off') {
      return { ok: false, code: 'DISABLED', reason: 'identity verification disabled' };
    }
    if (typeof rawToken !== 'string') {
      return { ok: false, code: 'MISSING_TOKEN', reason: 'missing token' };
    }
    const token = rawToken.trim();
    if (!token || token.length > MAX_JWT_LEN) {
      return { ok: false, code: 'BAD_TOKEN', reason: 'invalid token length' };
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
      return { ok: false, code: 'BAD_FORMAT', reason: 'malformed jwt' };
    }
    const [headerB64, payloadB64, sigB64] = parts;
    const header = decodeJsonSegment(headerB64);
    const payload = decodeJsonSegment(payloadB64);
    const sigBuf = decodeBase64UrlToBuffer(sigB64);
    if (!header || !payload || !sigBuf) {
      return { ok: false, code: 'BAD_ENCODING', reason: 'invalid jwt encoding' };
    }
    if (header.alg !== 'ES256') {
      return { ok: false, code: 'BAD_ALG', reason: 'unsupported alg' };
    }
    if (sigBuf.length !== 64) {
      return { ok: false, code: 'BAD_SIG_LEN', reason: 'invalid ES256 signature length' };
    }

    // Validate claims before/alongside crypto verification to fail fast on garbage
    if (payload.iss !== issuer) {
      return { ok: false, code: 'BAD_ISS', reason: 'issuer mismatch' };
    }
    const audOk = typeof payload.aud === 'string'
      ? allowedAudiences.has(payload.aud)
      : (Array.isArray(payload.aud) && payload.aud.some((a) => typeof a === 'string' && allowedAudiences.has(a)));
    if (!audOk) {
      return { ok: false, code: 'BAD_AUD', reason: 'audience mismatch' };
    }
    const nowSec = Math.floor(now / 1000);
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || nowSec > payload.exp + clockSkewSec) {
      return { ok: false, code: 'EXPIRED', reason: 'token expired' };
    }
    if (typeof payload.nbf === 'number' && Number.isFinite(payload.nbf) && nowSec + clockSkewSec < payload.nbf) {
      return { ok: false, code: 'NOT_YET_VALID', reason: 'token nbf in future' };
    }
    const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!sub || sub.length > 128) {
      return { ok: false, code: 'BAD_SUB', reason: 'missing sub' };
    }

    const kid = typeof header.kid === 'string' ? header.kid.trim() : '';
    let pubKey = findKey(kid);
    if (!pubKey) {
      await refreshJwks({ force: keyMap.size > 0, timeoutMs: 3500 });
      pubKey = findKey(kid);
    } else if (!staticKeys && Date.now() - lastFetchAt >= cacheTtlMs) {
      void refreshJwks({ force: false });
    }
    if (!pubKey) {
      return { ok: false, code: 'UNKNOWN_KID', reason: 'public key not found' };
    }

    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    let validSig = false;
    try {
      validSig = crypto.verify('sha256', signingInput, { key: pubKey, dsaEncoding: 'ieee-p1363' }, sigBuf);
    } catch {
      validSig = false;
    }
    if (!validSig) {
      return { ok: false, code: 'BAD_SIGNATURE', reason: 'signature verification failed' };
    }

    return {
      ok: true,
      sub,
      aud: payload.aud,
      iss: payload.iss,
      exp: payload.exp,
      jti: typeof payload.jti === 'string' ? payload.jti.slice(0, 96) : '',
      kid,
    };
  }

  function setMode(nextMode) {
    const normalized = normalizeIdentityMode(nextMode, currentMode);
    const changed = normalized !== currentMode;
    currentMode = normalized;
    return changed;
  }

  function recordJoinOutcome({ verified = false, invalidToken = false, rejected = false } = {}) {
    if (verified) stats.verifiedJoins++;
    else if (rejected) stats.rejectedJoins++;
    else stats.unverifiedJoins++;
    if (invalidToken) stats.invalidTokens++;
  }

  function recordVerifiedReport() {
    stats.verifiedReports++;
  }

  function meta() {
    return {
      mode: currentMode,
      audiences: [...allowedAudiences],
      jwksReady: keyMap.size > 0,
      keyCount: keyMap.size,
      lastFetchAt,
      ...(lastFetchError ? { lastFetchError } : {}),
      ...stats,
    };
  }

  return {
    verifyToken,
    refreshJwks,
    warm: () => refreshJwks({ force: false }),
    startWarmLoop,
    close,
    setMode,
    getMode: () => currentMode,
    recordJoinOutcome,
    recordVerifiedReport,
    meta,
  };
}

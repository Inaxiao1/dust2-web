/**
 * Bilibili Toy SDK container mode (landscape + immersive), safe-area, and
 * delayed viewport-refresh bridge shared by both the lobby and match client.
 *
 * Official live SDK contract (`toy-sdk.js`, Bilibili App >= 9.9.0):
 * - `toy.isSupport('setContainerMode' | 'getContainerState' | 'onContainerChange')`
 * - `toy.setContainerMode({ orientation: 'landscape' | 'portrait' | 'auto', immersive: true })`
 *   (strict plain object: ONLY `orientation` and `immersive`; combine in one call to avoid flicker)
 * - `toy.getContainerState()` -> `{ deviceType, viewport, orientation, immersive, safeArea, changedFields }`
 * - `toy.onContainerChange(fn)` -> unsubscribe fn (throws synchronously on Web desktop!)
 */
import { isToyEnvironment, loadToySDK } from './toy-identity.js';

const BILI_APP_RE = /\b(?:BiliApp|BiliHarmony)\b/i;
const DEVICE_TYPES = new Set(['phone', 'tablet', 'desktop', 'unknown']);
const ORIENTATIONS = new Set(['portrait', 'landscape']);
// 'auto' is a requested mode. The actual viewport is still portrait or landscape.
const ORIENTATION_KEY = 'dust2.toy.orientation.v1';
const validMode = value => value === 'auto' || ORIENTATIONS.has(value);

export function readToyOrientation(win = globalThis.window, fallback = 'landscape') {
  try {
    const value = win?.localStorage?.getItem(ORIENTATION_KEY);
    if (validMode(value)) return value;
  } catch {}
  return fallback;
}
const CHANGED_FIELDS = new Set(['deviceType', 'viewport', 'orientation', 'immersive', 'safeArea']);
const DEFAULT_RETRY_DELAYS_MS = [120, 350, 750];
const SETTLE_STATE_DELAY_MS = 200;

function toPxNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function isBiliToyApp(nav = globalThis.navigator) {
  return BILI_APP_RE.test(String(nav?.userAgent || ''));
}

export function isToyHostContainer(
  win = globalThis.window,
  doc = globalThis.document,
  nav = globalThis.navigator,
) {
  return Boolean(
    isToyEnvironment(win, doc) ||
    (win?.__CS2_STATIC_RUNTIME__ && typeof win.__CS2_STATIC_RUNTIME__ === 'object') ||
    isBiliToyApp(nav),
  );
}

export function normalizeContainerState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawViewport = raw.viewport && typeof raw.viewport === 'object' ? raw.viewport : {};
  const rawSafe = raw.safeArea && typeof raw.safeArea === 'object' ? raw.safeArea : {};
  const changed = [];
  if (Array.isArray(raw.changedFields)) {
    const seen = new Set();
    for (const field of raw.changedFields) {
      if (typeof field === 'string' && CHANGED_FIELDS.has(field) && !seen.has(field)) {
        seen.add(field);
        changed.push(field);
      }
    }
  }
  return {
    deviceType: typeof raw.deviceType === 'string' && DEVICE_TYPES.has(raw.deviceType) ? raw.deviceType : 'unknown',
    viewport: {
      width: toPxNumber(rawViewport.width),
      height: toPxNumber(rawViewport.height),
    },
    orientation: typeof raw.orientation === 'string' && ORIENTATIONS.has(raw.orientation) ? raw.orientation : 'unknown',
    immersive: raw.immersive === true,
    safeArea: {
      top: toPxNumber(rawSafe.top),
      right: toPxNumber(rawSafe.right),
      bottom: toPxNumber(rawSafe.bottom),
      left: toPxNumber(rawSafe.left),
    },
    changedFields: changed,
  };
}

export function applyContainerStateToDocument(doc, state, { applySafeArea = true } = {}) {
  if (!doc || !state || typeof state !== 'object') return;
  const rootStyle = doc.documentElement?.style;
  if (rootStyle?.setProperty) {
    if (applySafeArea && state.safeArea && typeof state.safeArea === 'object') {
      rootStyle.setProperty('--toy-safe-top', `${toPxNumber(state.safeArea.top)}px`);
      rootStyle.setProperty('--toy-safe-right', `${toPxNumber(state.safeArea.right)}px`);
      rootStyle.setProperty('--toy-safe-bottom', `${toPxNumber(state.safeArea.bottom)}px`);
      rootStyle.setProperty('--toy-safe-left', `${toPxNumber(state.safeArea.left)}px`);
    }
    const vw = toPxNumber(state.viewport?.width);
    const vh = toPxNumber(state.viewport?.height);
    if (vw > 0 && vh > 0) {
      rootStyle.setProperty('--toy-viewport-width', `${vw}px`);
      rootStyle.setProperty('--toy-viewport-height', `${vh}px`);
    }
  }
  const classList = doc.body?.classList;
  if (classList?.toggle) {
    classList.toggle('toy-immersive', Boolean(state.immersive));
    classList.toggle('toy-landscape', state.orientation === 'landscape');
    classList.toggle('toy-portrait', state.orientation === 'portrait');
    if (applySafeArea && state.safeArea && typeof state.safeArea === 'object') {
      classList.toggle('toy-safe-ready', true);
    }
  }
}

async function checkSupport(sdk, ability) {
  if (!sdk) return false;
  if (typeof sdk.isSupport !== 'function') return true;
  try {
    return Boolean(await sdk.isSupport(ability));
  } catch {
    return false;
  }
}

export async function requestToyImmersive({
  orientation = 'landscape',
  sdk = null,
  win = globalThis.window,
  doc = globalThis.document,
  nav = globalThis.navigator,
  loadSdk = loadToySDK,
} = {}) {
  let resolvedSdk = sdk || win?.toy || null;
  if (!resolvedSdk && isToyHostContainer(win, doc, nav) && typeof loadSdk === 'function') {
    resolvedSdk = await Promise.resolve(loadSdk(win, doc)).catch(() => null);
  }
  if (!resolvedSdk || typeof resolvedSdk.setContainerMode !== 'function') {
    return { ok: false, supported: false, reason: 'unsupported' };
  }
  const supported = await checkSupport(resolvedSdk, 'setContainerMode');
  if (!supported) {
    return { ok: false, supported: false, reason: 'unsupported' };
  }
  try {
    // Pass both keys together in one plain object to avoid flicker and satisfy SDK strict validation.
    await resolvedSdk.setContainerMode({ orientation, immersive: true });
    return { ok: true, supported: true, applied: true, orientation, immersive: true };
  } catch (err) {
    return {
      ok: false,
      supported: true,
      reason: typeof err?.type === 'string' && err.type ? err.type : 'error',
    };
  }
}

export const requestToyLandscapeImmersive = requestToyImmersive;

export function mountToyContainer({
  win = globalThis.window,
  doc = globalThis.document,
  nav = globalThis.navigator,
  loadSdk = loadToySDK,
  autoLandscapeImmersive = true,
  onContainerChange = null,
  onViewportRefresh = null,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
} = {}) {
  const isToy = isToyHostContainer(win, doc, nav);
  if (doc?.body?.classList?.toggle) {
    doc.body.classList.toggle('toy-host', isToy);
  }

  let disposed = false;
  let unsubscribe = null;
  let attachedSdk = null;
  let latestState = null;
  let modeSupported = null;
  let stateSupported = false;
  let pendingModeRequest = null;
  let orientation = readToyOrientation(win);
  let sessionOnly = false;
  let settleTimer = 0;
  let retryTimers = [];

  const clearRetryTimers = () => {
    for (const timer of retryTimers) {
      globalThis.clearTimeout(timer);
    }
    retryTimers = [];
  };

  const clearSettleTimer = () => {
    if (settleTimer) {
      globalThis.clearTimeout(settleTimer);
      settleTimer = 0;
    }
  };

  const invokeViewportRefresh = (state) => {
    if (disposed || typeof onViewportRefresh !== 'function') return;
    try {
      onViewportRefresh(state);
    } catch {}
  };

  const scheduleViewportRefresh = (state = latestState) => {
    if (disposed) return;
    clearRetryTimers();
    invokeViewportRefresh(state);
    if (typeof onViewportRefresh !== 'function' || !Array.isArray(retryDelaysMs)) return;
    for (const delay of retryDelaysMs) {
      const ms = Number(delay);
      if (!Number.isFinite(ms) || ms <= 0) continue;
      const timer = globalThis.setTimeout(() => {
        retryTimers = retryTimers.filter((item) => item !== timer);
        invokeViewportRefresh(latestState);
      }, ms);
      retryTimers.push(timer);
    }
  };

  const handleState = (raw) => {
    if (disposed) return null;
    const normalized = normalizeContainerState(raw);
    if (!normalized) return null;
    latestState = normalized;
    const hasSafeArea = Boolean(raw && typeof raw === 'object' && raw.safeArea && typeof raw.safeArea === 'object');
    applyContainerStateToDocument(doc, normalized, { applySafeArea: hasSafeArea });
    if (typeof onContainerChange === 'function') {
      try {
        onContainerChange(normalized);
      } catch {}
    }
    scheduleViewportRefresh(normalized);
    return normalized;
  };

  const fetchStateOnce = (sdk) => {
    if (!sdk || typeof sdk.getContainerState !== 'function' || disposed) {
      return Promise.resolve(null);
    }
    try {
      return Promise.resolve(sdk.getContainerState())
        .then((raw) => handleState(raw))
        .catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  };

  const needsImmersive = (state) => {
    if (state?.deviceType === 'desktop') return false;
    return !state || state.orientation !== orientation || !state.immersive;
  };

  const requestImmersive = (requested = orientation) => {
    if (!isToy || disposed) {
      return Promise.resolve({ ok: false, supported: false, reason: isToy ? 'disposed' : 'outside_toy' });
    }
    if (pendingModeRequest) return pendingModeRequest;
    pendingModeRequest = requestToyImmersive({
      orientation: requested,
      sdk: attachedSdk || win?.toy || null,
      win,
      doc,
      nav,
      loadSdk,
    }).then((result) => {
      if (!disposed) {
        modeSupported = Boolean(result.supported);
        if (result.ok) {
          if (requested !== orientation) {
            orientation = requested;
            try {
              win.localStorage.setItem(ORIENTATION_KEY, orientation);
              result.saved = true;
            } catch { result.saved = false; }
            sessionOnly = !result.saved;
          }
          scheduleViewportRefresh(latestState);
          clearSettleTimer();
          settleTimer = globalThis.setTimeout(() => {
            settleTimer = 0;
            const sdk = attachedSdk || win?.toy || null;
            if (stateSupported && sdk) void fetchStateOnce(sdk);
          }, SETTLE_STATE_DELAY_MS);
        }
      }
      return result;
    }).finally(() => {
      pendingModeRequest = null;
    });
    return pendingModeRequest;
  };

  // A user's choice must not be swallowed by an in-flight startup or resume request.
  const setOrientation = async (value) => {
    if (!validMode(value)) return { ok: false, reason: 'invalid' };
    while (pendingModeRequest) await pendingModeRequest;
    if (latestState?.deviceType === 'desktop') return { ok: false, reason: 'unsupported' };
    return requestImmersive(value);
  };

  const subscribeState = (sdk) => {
    if (!sdk || typeof sdk.onContainerChange !== 'function' || unsubscribe || disposed) return;
    try {
      const off = sdk.onContainerChange((raw) => handleState(raw));
      if (typeof off === 'function') unsubscribe = off;
    } catch {}
  };

  const maybeAutoApply = (state) => {
    if (!autoLandscapeImmersive || disposed) return;
    if (needsImmersive(state)) {
      void requestImmersive();
    }
  };

  const attachSdk = (sdk) => {
    if (!sdk || disposed || attachedSdk === sdk) return;
    attachedSdk = sdk;

    // Lightweight mocks without `isSupport` attach synchronously so existing sync callers stay intact.
    if (typeof sdk.isSupport !== 'function') {
      stateSupported = typeof sdk.getContainerState === 'function';
      modeSupported = typeof sdk.setContainerMode === 'function';
      subscribeState(sdk);
      if (stateSupported) {
        void fetchStateOnce(sdk).then((state) => maybeAutoApply(state));
      } else if (autoLandscapeImmersive && modeSupported) {
        maybeAutoApply(latestState);
      }
      return;
    }

    // Real Toy SDK: gate App-only APIs behind `isSupport` so Web desktop never hits synchronous throws.
    void (async () => {
      const [canListen, canRead, canWrite] = await Promise.all([
        typeof sdk.onContainerChange === 'function' ? checkSupport(sdk, 'onContainerChange') : false,
        typeof sdk.getContainerState === 'function' ? checkSupport(sdk, 'getContainerState') : false,
        typeof sdk.setContainerMode === 'function' ? checkSupport(sdk, 'setContainerMode') : false,
      ]);
      if (disposed || attachedSdk !== sdk) return;
      stateSupported = canRead;
      modeSupported = canWrite;
      if (canListen) subscribeState(sdk);
      const state = canRead ? await fetchStateOnce(sdk) : null;
      if (disposed) return;
      if (canWrite && autoLandscapeImmersive) {
        maybeAutoApply(state);
      }
    })();
  };

  const handleResume = () => {
    if (disposed) return;
    if (doc?.hidden || doc?.visibilityState === 'hidden') return;
    // A cached lobby can resume after the player changes direction in a match.
    if (!sessionOnly && !pendingModeRequest) orientation = readToyOrientation(win, orientation);
    const sdk = attachedSdk || win?.toy || null;
    if (!sdk) {
      if (typeof loadSdk === 'function') {
        void Promise.resolve(loadSdk(win, doc)).then((loaded) => attachSdk(loaded)).catch(() => {});
      }
      scheduleViewportRefresh(latestState);
      return;
    }
    if (attachedSdk !== sdk) {
      attachSdk(sdk);
      return;
    }
    if (stateSupported) {
      void fetchStateOnce(sdk).then((state) => {
        if (autoLandscapeImmersive && modeSupported) maybeAutoApply(state);
      });
    } else if (autoLandscapeImmersive && modeSupported) {
      maybeAutoApply(latestState);
    }
    scheduleViewportRefresh(latestState);
  };

  if (!isToy) {
    return {
      isToy: false,
      dispose: () => { disposed = true; },
      requestLandscapeImmersive: requestImmersive,
      requestImmersive,
      getState: () => latestState,
      isSupported: () => false,
    };
  }

  if (win?.toy) {
    attachSdk(win.toy);
  } else if (typeof loadSdk === 'function') {
    void Promise.resolve(loadSdk(win, doc)).then((loaded) => attachSdk(loaded)).catch(() => {});
  }

  doc?.addEventListener?.('visibilitychange', handleResume);
  win?.addEventListener?.('pageshow', handleResume);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearRetryTimers();
    clearSettleTimer();
    doc?.removeEventListener?.('visibilitychange', handleResume);
    win?.removeEventListener?.('pageshow', handleResume);
    try {
      unsubscribe?.();
    } catch {}
    unsubscribe = null;
  };

  return {
    isToy: true,
    dispose,
    requestLandscapeImmersive: requestImmersive,
    requestImmersive,
    getOrientation: () => orientation,
    setOrientation,
    getState: () => latestState,
    isSupported: () => modeSupported,
  };
}

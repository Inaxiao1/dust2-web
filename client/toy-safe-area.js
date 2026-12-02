import { isToyEnvironment } from '../scripts/maps/mode-ui/toy-identity.js';
import { getStaticRuntime } from '../shared/static-runtime.js';

/**
 * Detects whether the current match page is running inside a Bilibili Toy container
 * (Bilibili mobile App / HarmonyOS App / bilibilitoy.com iframe), where Bilibili
 * renders floating top-left author badge & top-right gamepad/share/close capsule.
 */
export function isToyHostContainer(
  win = globalThis.window,
  doc = globalThis.document,
  nav = globalThis.navigator,
) {
  const ua = String(nav?.userAgent || '');
  return Boolean(
    isToyEnvironment(win, doc) ||
    getStaticRuntime() ||
    /\b(?:BiliApp|BiliHarmony)\b/i.test(ua),
  );
}

export function mountToySafeArea({
  win = globalThis.window,
  doc = globalThis.document,
  nav = globalThis.navigator,
} = {}) {
  if (!doc?.body || !doc?.documentElement) return () => {};
  const isToy = isToyHostContainer(win, doc, nav);
  doc.body.classList.toggle('toy-host', isToy);
  if (!isToy) return () => {};

  const applySafeArea = (state) => {
    const sa = state?.safeArea;
    if (!sa || typeof sa !== 'object') return;
    const toPx = (v) => `${Math.max(0, Math.round(Number(v) || 0))}px`;
    const rootStyle = doc.documentElement.style;
    rootStyle.setProperty('--toy-safe-top', toPx(sa.top));
    rootStyle.setProperty('--toy-safe-right', toPx(sa.right));
    rootStyle.setProperty('--toy-safe-bottom', toPx(sa.bottom));
    rootStyle.setProperty('--toy-safe-left', toPx(sa.left));
  };

  let unsubscribe = null;
  const sdk = win?.toy;
  if (sdk) {
    // `onContainerChange` and `getContainerState` are Bilibili App-only and throw on Web desktop.
    try {
      if (typeof sdk.onContainerChange === 'function') {
        const off = sdk.onContainerChange((state) => applySafeArea(state));
        if (typeof off === 'function') unsubscribe = off;
      }
    } catch {}
    try {
      if (typeof sdk.getContainerState === 'function') {
        Promise.resolve(sdk.getContainerState()).then(applySafeArea).catch(() => {});
      }
    } catch {}
  }

  return () => {
    try { unsubscribe?.(); } catch {}
  };
}

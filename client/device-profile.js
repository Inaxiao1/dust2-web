import { preferences } from './persistence.js';

export const DEVICE_TYPE_KEY = 'dust2.device-type.v1';
const TOUCH_SETTINGS_KEY = 'dust2.touch.v1';
const listeners = new Set();

export function normalizeDeviceType(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'desktop' || v === 'pc' || v === 'off') return 'desktop';
  if (v === 'mobile' || v === 'touch' || v === 'on') return 'mobile';
  return 'auto';
}

export function deviceTypeToTouchMode(deviceType) {
  const normalized = normalizeDeviceType(deviceType);
  if (normalized === 'desktop') return 'off';
  if (normalized === 'mobile') return 'on';
  return 'auto';
}

export function detectHardwareMobile() {
  const ua = globalThis.navigator?.userAgent || '';
  const touchPoints = Number(globalThis.navigator?.maxTouchPoints || 0);
  const finePointer = globalThis.matchMedia?.('(any-pointer: fine)').matches === true;
  const coarsePointer = globalThis.matchMedia?.('(pointer: coarse)').matches === true;
  const desktopOs = /(?:Windows NT|X11;\s*Linux)/i.test(ua);
  const mobileBili = /\bBiliApp\b/i.test(ua) && !/Windows NT/i.test(ua) && (!/Macintosh/i.test(ua) || touchPoints > 0);
  return /(?:Android|iPhone|iPad|iPod|Mobile|BiliHarmony|HarmonyOS|OpenHarmony)/i.test(ua)
    || mobileBili
    || (coarsePointer && !(desktopOs && finePointer))
    || (touchPoints > 0 && /Macintosh/i.test(ua) && !finePointer);
}

export function getStoredDeviceType(storage = preferences) {
  try {
    const raw = storage?.getItem?.(DEVICE_TYPE_KEY);
    if (raw) return normalizeDeviceType(raw);
    const touch = storage?.readJSON?.(TOUCH_SETTINGS_KEY, null);
    if (touch?.mode === 'off') return 'desktop';
    if (touch?.mode === 'on') return 'mobile';
  } catch {}
  return 'auto';
}

export function setStoredDeviceType(type, storage = preferences, { syncTouchStorage = true } = {}) {
  const normalized = normalizeDeviceType(type);
  try {
    storage?.setItem?.(DEVICE_TYPE_KEY, normalized);
    if (syncTouchStorage && storage?.setItem) {
      const prev = storage?.readJSON?.(TOUCH_SETTINGS_KEY, {}) || {};
      const nextMode = deviceTypeToTouchMode(normalized);
      if (prev.mode !== nextMode) {
        storage.setItem(TOUCH_SETTINGS_KEY, JSON.stringify({ ...prev, mode: nextMode }));
      }
    }
  } catch {}
  for (const listener of [...listeners]) {
    try { listener(normalized); } catch {}
  }
  return normalized;
}

export function subscribeDeviceType(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function mobileDevice() {
  const mode = getStoredDeviceType();
  if (mode === 'desktop') return false;
  if (mode === 'mobile') return true;
  return detectHardwareMobile();
}

export function deviceTypeSummary(storage = preferences) {
  const mode = getStoredDeviceType(storage);
  const isMobile = mode === 'mobile' || (mode === 'auto' && detectHardwareMobile());
  const effectiveLabel = isMobile ? '手机 / 平板触屏' : '电脑键鼠';
  return {
    mode,
    effective: isMobile ? 'mobile' : 'desktop',
    effectiveLabel,
    statusText: mode === 'auto' ? `自动识别（当前：${effectiveLabel}）` : `手动锁定：${effectiveLabel}`,
  };
}

export const assetManifestName = () => {
  const rt = globalThis.__CS2_STATIC_RUNTIME__;
  if (mobileDevice()) return rt?.assetManifestMobileName || 'asset-manifest-mobile.json';
  return rt?.assetManifestName || 'asset-manifest.json';
};

export function allowOptionalPrefetch(connection = globalThis.navigator?.connection) {
  return !connection?.saveData && !['slow-2g', '2g', '3g'].includes(connection?.effectiveType);
}

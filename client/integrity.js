import { encodeInputEnvelope } from '../shared/input-envelope.js';

/**
 * Lightweight client input & transport integrity helper.
 *
 * Bilibili Toy compliant: zero `beforeunload`, zero `window.top` / `window.parent`.
 * Signals reported to the server are strictly advisory (never solo kick triggers).
 */

const FLAG_STRINGIFY_HOOKED = 1 << 0;
const FLAG_WS_SEND_HOOKED = 1 << 1;
const FLAG_RTC_SEND_HOOKED = 1 << 2;
const FLAG_CHEAT_SIGNATURE = 1 << 3;
const FLAG_UNTRUSTED_INPUT = 1 << 4;

const nativeStringify = JSON.stringify;
const nativeFnToString = Function.prototype.toString;
const nativeWsSend = typeof WebSocket !== 'undefined' ? WebSocket.prototype.send : null;
const nativeRtcSend = typeof RTCDataChannel !== 'undefined' ? RTCDataChannel.prototype.send : null;

function looksNative(fn) {
  if (typeof fn !== 'function') return true;
  try {
    if (fn.__csHook) return false;
    const src = nativeFnToString.call(fn);
    return src.includes('[native code]');
  } catch {
    return true;
  }
}

export function createClientIntegrity() {
  let untrustedCount = 0;

  function noteUntrusted() {
    if (untrustedCount < 100000) untrustedCount++;
  }

  function detectMask() {
    let mask = 0;
    if (JSON.stringify !== nativeStringify || !looksNative(JSON.stringify)) {
      mask |= FLAG_STRINGIFY_HOOKED;
    }
    if (typeof WebSocket !== 'undefined') {
      const curr = WebSocket.prototype?.send;
      if ((nativeWsSend && curr !== nativeWsSend) || !looksNative(curr)) {
        mask |= FLAG_WS_SEND_HOOKED;
      }
    }
    if (typeof RTCDataChannel !== 'undefined') {
      const curr = RTCDataChannel.prototype?.send;
      if ((nativeRtcSend && curr !== nativeRtcSend) || !looksNative(curr)) {
        mask |= FLAG_RTC_SEND_HOOKED;
      }
    }
    try {
      if (
        globalThis.CS_ASSIST
        || (typeof document !== 'undefined' && (document.getElementById('cs-cheat-panel') || document.getElementById('cs-esp')))
      ) {
        mask |= FLAG_CHEAT_SIGNATURE;
      }
    } catch {}
    if (untrustedCount > 0) mask |= FLAG_UNTRUSTED_INPUT;
    return mask;
  }

  function stringifySafe(value) {
    return nativeStringify.call(JSON, value);
  }

  function encodeProtectedInput(payload, keyBytes) {
    return encodeInputEnvelope(payload, keyBytes);
  }

  function pingFields() {
    const ac = detectMask();
    const out = {};
    if (ac > 0) out.ac = ac;
    if (untrustedCount > 0) out.ut = untrustedCount;
    return out;
  }

  return {
    noteUntrusted,
    detectMask,
    stringifySafe,
    encodeProtectedInput,
    pingFields,
    get untrustedCount() { return untrustedCount; },
  };
}

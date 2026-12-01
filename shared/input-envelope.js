/**
 * Lightweight binary input envelope (Magic 0xC5 0x03).
 *
 * Serializes gameplay `input` packets directly to UTF-8 JSON without invoking
 * `JSON.stringify` (defeating userscript `JSON.stringify` monkey-patches) and
 * wraps them in a binary Uint8Array frame with per-session key + per-packet
 * 16-bit nonce (defeating string-matching WebSocket/RTCDataChannel hooks).
 *
 * Performance: ~3-6 microseconds per 30Hz input packet (~150-350 bytes).
 */

export const INPUT_ENVELOPE_MAGIC_0 = 0xc5;
export const INPUT_ENVELOPE_MAGIC_1 = 0x03;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function escapeJsonString(str) {
  let out = '"';
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 34) out += '\\"';
    else if (c === 92) out += '\\\\';
    else if (c === 10) out += '\\n';
    else if (c === 13) out += '\\r';
    else if (c === 9) out += '\\t';
    else if (c < 32) out += '\\u' + c.toString(16).padStart(4, '0');
    else out += str[i];
  }
  return out + '"';
}

/**
 * Minimal standalone JSON serializer that NEVER calls global `JSON.stringify`.
 * Handles all JSON types used in gameplay input packets (objects, arrays,
 * numbers, booleans, strings, null).
 */
export function serializePlainJson(val) {
  if (val === null) return 'null';
  const t = typeof val;
  if (t === 'number') return Number.isFinite(val) ? String(val) : 'null';
  if (t === 'boolean') return val ? 'true' : 'false';
  if (t === 'string') return escapeJsonString(val);
  if (Array.isArray(val)) {
    let out = '[';
    for (let i = 0; i < val.length; i++) {
      if (i > 0) out += ',';
      const item = val[i];
      out += item === undefined ? 'null' : serializePlainJson(item);
    }
    return out + ']';
  }
  if (t === 'object') {
    const keys = Object.keys(val);
    let out = '{';
    let wrote = false;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = val[k];
      if (v === undefined) continue;
      if (wrote) out += ',';
      wrote = true;
      out += escapeJsonString(k) + ':' + serializePlainJson(v);
    }
    return out + '}';
  }
  return 'null';
}

export function hexToKeyBytes(hex) {
  if (typeof hex !== 'string' || hex.length < 16 || hex.length % 2 !== 0) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    const n = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (!Number.isFinite(n)) return null;
    bytes[i] = n;
  }
  return bytes;
}

export function isInputEnvelope(raw) {
  if (!raw) return false;
  const u8 = raw instanceof Uint8Array
    ? raw
    : (ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
      : (raw instanceof ArrayBuffer ? new Uint8Array(raw) : null));
  return Boolean(u8 && u8.byteLength > 4 && u8[0] === INPUT_ENVELOPE_MAGIC_0 && u8[1] === INPUT_ENVELOPE_MAGIC_1);
}

export function encodeInputEnvelope(payload, keyBytes, nonceSeed = null) {
  const json = serializePlainJson(payload);
  const body = textEncoder.encode(json);
  const out = new Uint8Array(4 + body.length);
  const n0 = nonceSeed !== null ? (nonceSeed & 0xff) : ((Math.random() * 256) | 0);
  const n1 = nonceSeed !== null ? ((nonceSeed >>> 8) & 0xff) : ((Math.random() * 256) | 0);
  out[0] = INPUT_ENVELOPE_MAGIC_0;
  out[1] = INPUT_ENVELOPE_MAGIC_1;
  out[2] = n0;
  out[3] = n1;
  const keyLen = keyBytes.length;
  for (let i = 0; i < body.length; i++) {
    const mask = keyBytes[i % keyLen] ^ ((i & 1) ? n1 : n0) ^ ((i * 31) & 0xff);
    out[4 + i] = body[i] ^ mask;
  }
  return out;
}

export function decodeInputEnvelope(raw, keyBytes) {
  if (!keyBytes || !keyBytes.length) return null;
  const u8 = raw instanceof Uint8Array
    ? raw
    : (ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
      : (raw instanceof ArrayBuffer ? new Uint8Array(raw) : null));
  if (!u8 || u8.byteLength <= 4 || u8[0] !== INPUT_ENVELOPE_MAGIC_0 || u8[1] !== INPUT_ENVELOPE_MAGIC_1) {
    return null;
  }
  const n0 = u8[2];
  const n1 = u8[3];
  const bodyLen = u8.byteLength - 4;
  if (bodyLen > 16384) return null;
  const plain = new Uint8Array(bodyLen);
  const keyLen = keyBytes.length;
  for (let i = 0; i < bodyLen; i++) {
    const mask = keyBytes[i % keyLen] ^ ((i & 1) ? n1 : n0) ^ ((i * 31) & 0xff);
    plain[i] = u8[4 + i] ^ mask;
  }
  const parsed = JSON.parse(textDecoder.decode(plain));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed;
}

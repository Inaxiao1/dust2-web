import { createHash } from 'node:crypto';
import { tokensMatch } from './room-access.js';
import { createPlayerTelemetry } from './player-telemetry.js';
import { createTelemetryStore } from './telemetry-store.js';
import { createAntiCheat } from './anti-cheat.js';

// One bounded queue per map worker, independent of its room rules.
export function workerTelemetry(mapId) {
  const telemetryUrl = (process.env.PERF_TELEMETRY_URL || '').trim();
  const telemetryToken = (process.env.PERF_TELEMETRY_TOKEN || '').trim();
  const localTelemetryStore =
    !telemetryUrl && process.env.PERF_TELEMETRY_DIR
      ? createTelemetryStore({ dir: process.env.PERF_TELEMETRY_DIR })
      : null;
  const telemetryOutbox = [];
  let inFlight = null;
  let telemetrySessFlush = null;
  function flushTelemetryOutbox() {
    if (inFlight) return inFlight;
    if (!telemetryUrl || !telemetryToken || !telemetryOutbox.length) return;
    inFlight = sendBatch().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }
  async function sendBatch() {
    const batch = telemetryOutbox.splice(0, 64);
    try {
      const response = await fetch(telemetryUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + telemetryToken },
        body: JSON.stringify({ events: batch }),
        signal: AbortSignal.timeout(3000),
      });
      await response.body?.cancel();
      if (!response.ok) throw Error('Telemetry rejected');
      return true;
    } catch {
      telemetryOutbox.unshift(...batch);
      if (telemetryOutbox.length > 512) telemetryOutbox.length = 512;
      return false;
    }
  }
  const telemetryFlushTimer =
    telemetryUrl && telemetryToken
      ? setInterval(() => {
          void flushTelemetryOutbox();
        }, 5000)
      : null;
  telemetryFlushTimer?.unref?.();
  const hashIp = (ip) =>
    typeof ip === 'string' && /^[a-f0-9]{12}$/.test(ip)
      ? ip
      : localTelemetryStore
        ? localTelemetryStore.hashIp(ip)
        : createHash('sha256')
            .update(String(ip || ''))
            .digest('hex')
            .slice(0, 12);
  const emitTelemetryEvent = (ev) => {
    if (localTelemetryStore) localTelemetryStore.record(ev);
    else if (telemetryUrl && telemetryToken) {
      if (telemetryOutbox.length < 512) telemetryOutbox.push(ev);
      if (ev.k === 'ac' || telemetryOutbox.length >= 16) void flushTelemetryOutbox();
      else if ((ev.k === 'sess' || ev.k === 'enc') && !telemetrySessFlush) {
        telemetrySessFlush = setTimeout(() => {
          telemetrySessFlush = null;
          void flushTelemetryOutbox();
        }, 400);
        telemetrySessFlush.unref?.();
      }
    }
  };
  const telemetry = createPlayerTelemetry({
    mapId,
    hashIp,
    emitEvent: emitTelemetryEvent,
  });
  const acBanUrl =
    telemetryUrl && telemetryToken
      ? telemetryUrl.replace(/\/internal\/telemetry(?:\?.*)?$/, '/internal/ac-ban')
      : '';
  const antiCheat = createAntiCheat({
    mapId,
    emitEvent: emitTelemetryEvent,
    persistBans: !acBanUrl,
    onBanIssued: acBanUrl
      ? (payload) => {
          void fetch(acBanUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + telemetryToken },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(3000),
          }).catch(() => {});
        }
      : null,
  });

  function syncBans(req, res) {
    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end();
      return;
    }
    const remoteAddr = req.socket?.remoteAddress || '';
    const isLoopback =
      !req.headers['x-forwarded-for'] &&
      (remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1');
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!isLoopback || !telemetryToken || !tokensMatch(telemetryToken, token)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false }));
      return;
    }
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total <= 1048576) chunks.push(c);
    });
    req.on('end', () => {
      if (total > 1048576) {
        res.writeHead(413);
        res.end();
        return;
      }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const changed = antiCheat.mergeBans(body);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ ok: true, changed, summary: antiCheat.summary() }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
  }

  async function closeTelemetry() {
    if (telemetryFlushTimer) clearInterval(telemetryFlushTimer);
    telemetry.flushAll('shutdown');
    if (telemetrySessFlush) clearTimeout(telemetrySessFlush);
    if (inFlight) await inFlight;
    while (telemetryOutbox.length) {
      if (!(await flushTelemetryOutbox())) break;
    }
    await localTelemetryStore?.close();
  }
  return { telemetry, antiCheat, hashIp, emitTelemetryEvent, syncBans, closeTelemetry };
}

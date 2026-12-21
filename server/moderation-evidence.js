import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { setImmediate } from 'node:timers/promises';

export const EVIDENCE_AGE_MS = 48 * 60 * 60 * 1000;

const unzip = promisify(gunzip);
const significantRules = new Set(['KD_HS_EXTREME', 'SILENT_AIM_DESYNC', 'ROBOTIC_AIM_LOCK', 'AIM_SNAP_HS_EXTREME']);
const sev2ActionableRules = new Set(['MOVE_COMPENSATION_CHEAT', 'PSILENT_VSPIKE']);
const signalMetrics = ['k', 'd', 'hk', 'hhs', 'hs', 'kd', 'hsPct', 'snapDeg', 'headErr', 'deg',
  'desyncDeg', 'risk', 'strikes', 'deterministicStrikes', 'untrusted', 'hit', 'killed', 'wpn', 'trigger'];
const fields = (obj, keys) => Object.fromEntries(keys.filter((key) => (
  ['string', 'number', 'boolean'].includes(typeof obj?.[key])
)).map((key) => [key, typeof obj[key] === 'string' ? obj[key].slice(0, 60) : obj[key]]));

function reviewMetrics(value) {
  const metrics = fields(value, ['hits6s', 'hits15s', 'dYawDeg', 'errDeg', 'touch', 'banDays', 'ipBanned', 'dtMs', 'preDeg', 'postDeg', 'retDeg',
    'meanErrDeg', 'stdDeg', 'headErrDeg', 'dist']);
  if (Number.isInteger(value?.det)) metrics.deterministicStrikes = value.det;
  if (Array.isArray(value?.rules)) {
    metrics.rules = value.rules.filter((rule) => typeof rule === 'string' && /^[A-Z0-9_]{1,48}$/.test(rule)).slice(0, 16);
  }
  return metrics;
}

function fileDay(now) {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function eventView(ev) {
  if (typeof ev.uid !== 'string' || !ev.uid || ev.uid === 'anon' || ev.uid.length > 128) return null;
  const common = {
    at: ev.t * 1000, uid: ev.uid, name: typeof ev.nm === 'string' ? ev.nm.slice(0, 32) : '',
    room: ev.r || '', map: ev.m || '',
  };
  if (ev.k === 'ac' && typeof ev.rule === 'string') {
    return {
      ...common, kind: 'signal', rule: ev.rule.slice(0, 48), severity: Number(ev.sev) || 0,
      actionable: ev.rule === 'AC_ENFORCE_KICK' || significantRules.has(ev.rule) || (sev2ActionableRules.has(ev.rule) && Number(ev.sev) >= 2) || ev.sev >= 3,
      metrics: fields(ev.val, signalMetrics),
    };
  }
  if (ev.k === 'sess') {
    return {
      ...common, kind: 'session', combat: fields(ev.cmb, ['k', 'd', 'hs', 'sh', 'hit', 'rej', 'wb', 'smk', 'air', 'nosc']),
      network: fields(ev.net, ['p50', 'p95', 'srvP50', 'jitter', 'jit', 'gapMax']), duration: ev.dur,
    };
  }
  return null;
}

export function createModerationEvidence({ dir, clock = Date.now }) {
  let cached;
  let pending;

  async function scan(now) {
    const since = now - EVIDENCE_AGE_MS;
    if (!dir) return { since, available: false, events: [] };
    const events = new Map();
    let available = true;
    try {
      const names = await fs.readdir(dir);
      for (const name of names.sort().reverse()) {
        if (!/^events-\d{4}-\d{2}-\d{2}(?:-\d{6})?\.ndjson(?:\.gz)?$/.test(name)) continue;
        if (name.slice(7, 17) < fileDay(since)) continue;
        try {
          const file = path.join(dir, name);
          if ((await fs.stat(file)).size > 32 * 1024 * 1024) {
            available = false;
            continue;
          }
          const raw = await fs.readFile(file);
          const data = name.endsWith('.gz') ? await unzip(raw, { maxOutputLength: 32 * 1024 * 1024 }) : raw;
          let count = 0;
          for (const line of data.toString('utf8').split('\n')) {
            if (++count % 2048 === 0) await setImmediate();
            if (!line.includes('"k":"ac"') && !line.includes('"k":"sess"')) continue;
            let ev;
            try { ev = JSON.parse(line); } catch { continue; }
            if (!Number.isFinite(ev?.t) || ev.t * 1000 < since) continue;
            const view = eventView(ev);
            if (!view) continue;
            const key = createHash('sha256').update(JSON.stringify(view)).digest('base64url').slice(0, 22);
            // Keep existing evidence IDs stable so closed cases stay closed after upgrading.
            if (view.kind === 'signal') Object.assign(view.metrics, reviewMetrics(ev.val));
            events.set(key, { ...view, id: key });
          }
        } catch (err) { if (err?.code !== 'ENOENT') available = false; }
      }
    } catch { available = false; }
    const byUser = new Map();
    for (const event of [...events.values()].sort((a, b) => b.at - a.at)) {
      const key = JSON.stringify([event.uid, event.kind === 'session' ? 'session' : event.actionable ? 'flag' : 'other']);
      const group = byUser.get(key) || [];
      if (group.length >= 12) continue;
      group.push(event);
      byUser.set(key, group);
    }
    return { since, available, events: [...byUser.values()].flat() };
  }

  return {
    get() {
      const now = clock();
      if (cached && now - cached.at < (cached.value.available ? 30_000 : 5_000)) return Promise.resolve(cached.value);
      pending ??= scan(now).then((value) => {
        cached = { at: now, value };
        return value;
      }).finally(() => { pending = null; });
      return pending;
    },
  };
}

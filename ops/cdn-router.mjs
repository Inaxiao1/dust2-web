import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';

const groups = ['assets', 'maps'];

export function parseCdnPool(raw) {
  const {version, probes, nodes} = JSON.parse(raw);
  if (!Number.isSafeInteger(version) || version < 1 || !Array.isArray(nodes) || nodes.length > 16) {
    throw new Error('Expected a configuration version and up to 16 CDN nodes');
  }
  for (const group of groups) {
    const probe = probes?.[group];
    if (!probe || typeof probe.path !== 'string' || !/^[\w.-]+(?:\/[\w.-]+)*\.json$/.test(probe.path) ||
        probe.path.split('/').some(part => part === '.' || part === '..') ||
        !/^[0-9a-f]{64}$/.test(probe.sha256) ||
        !Number.isInteger(probe.bytes) || probe.bytes < 1 || probe.bytes > 65536) {
      throw new Error(`Invalid ${group} probe`);
    }
  }
  const ids = new Set();
  const bases = new Set();
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !/^[a-z\d-]{1,32}$/.test(node.id) || ids.has(node.id) ||
        typeof node.enabled !== 'boolean' || !Number.isInteger(node.priority) || node.priority < 0 ||
        !Number.isInteger(node.weight) || node.weight < 1 || node.weight > 1000 ||
        typeof node.baseURL !== 'string' || !/^https:\/\//.test(node.baseURL) || /[\s\\?#]/.test(node.baseURL)) {
      throw new Error('Invalid or duplicate CDN node');
    }
    const base = new URL(node.baseURL);
    if (base.username || base.password || /%2[e-f]|%5c/i.test(base.pathname)) {
      throw new Error('Invalid CDN base URL');
    }
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    if (bases.has(base.href)) throw new Error('Duplicate CDN base URL');
    node.baseURL = base.href;
    ids.add(node.id);
    bases.add(node.baseURL);
  }
  return {version, probes, nodes};
}

async function probeFile(url, expected, fetcher) {
  const response = await fetcher(url, {redirect: 'error', signal: AbortSignal.timeout(3500),
    headers: {'Cache-Control': 'no-cache', Origin: 'https://www.bilibili.com'}});
  if (response.status !== 200 || response.headers.get('access-control-allow-origin') !== '*' || !response.body) {
    await response.body?.cancel();
    throw new Error('CDN response unavailable');
  }
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > expected.bytes) throw new Error('Unexpected probe size');
    hash.update(chunk);
  }
  if (bytes !== expected.bytes || hash.digest('hex') !== expected.sha256) throw new Error('Unexpected probe content');
  // Only use a load sample from a fully verified probe. Older mirrors omit it.
  const match = /^(\d{1,3})\/([1-9]\d?)$/.exec(response.headers.get('x-cs2-cdn-load'));
  if (match && +match[1] <= 256 && +match[2] <= 32) return {active:+match[1],slots:+match[2]};
  return null;
}

export function createCdnRouter(configPath, {fetcher = globalThis.fetch, random = Math.random} = {}) {
  let pool;
  let lastLoaded;
  let configError = false;
  const health = new Map();

  async function reload() {
    try {
      const raw = await readFile(configPath, 'utf8');
      if (raw !== lastLoaded) {
        const next = parseCdnPool(raw);
        if (pool && next.version <= pool.version) throw new Error('Raise the version when changing the pool');
        for (const id of health.keys()) {
          const node = next.nodes.find(item => item.id === id && item.enabled);
          const previous = pool?.nodes.find(item => item.id === id);
          if (!node || node.baseURL !== previous?.baseURL ||
              JSON.stringify(next.probes) !== JSON.stringify(pool.probes)) health.delete(id);
        }
        pool = next;
        lastLoaded = raw;
      }
      configError = false;
    } catch (error) {
      if (!configError) console.error(`CDN pool reload failed: ${error.message}`);
      configError = true;
    }
  }

  async function probe() {
    if (!pool) return;
    const current = pool;
    await Promise.all(current.nodes.filter(node => node.enabled).map(async node => {
      let reachable = true;
      let load = null;
      try {
        for (const group of groups) {
          const sample = await probeFile(new URL(`${group}/${current.probes[group].path}`, node.baseURL), current.probes[group], fetcher);
          if (sample) load = sample;
        }
      } catch {
        reachable = false;
      }
      if (pool !== current) return;
      const previous = health.get(node.id);
      const streak = reachable ? Math.max(previous?.streak ?? 0, 0) + 1 : Math.min(previous?.streak ?? 0, 0) - 1;
      const healthy = previous?.healthy ? streak > -2 : (reachable && (!previous || streak >= 2));
      health.set(node.id, {healthy, streak, lastCheckedAt: Date.now(), load:reachable ? load : previous?.load});
    }));
  }

  function ready(node) {
    const state = health.get(node.id);
    return node.enabled && state?.healthy === true && Date.now() - state.lastCheckedAt < 45000;
  }

  function select() {
    const healthy = pool?.nodes.filter(ready) ?? [];
    const priority = Math.min(...healthy.map(node => node.priority));
    const eligible = healthy.filter(node => node.priority === priority);
    // Do not mistake a mirror without telemetry for an idle one during rollout.
    const comparable = eligible.every(node => health.get(node.id).load);
    const weights = eligible.map(node => {
      if (!comparable) return node.weight;
      const {active,slots} = health.get(node.id).load;
      return node.weight / Math.min(8, Math.max(1, active / slots));
    });
    let roll = random() * weights.reduce((sum, w) => sum + w, 0);
    return eligible.find((node,i) => (roll -= weights[i]) < 0);
  }

  function status() {
    return {
      version: pool?.version ?? null,
      configError,
      nodes: (pool?.nodes ?? []).map(node => ({...node, healthy: ready(node), load:health.get(node.id)?.load ?? null, lastCheckedAt: health.get(node.id)?.lastCheckedAt ?? null})),
    };
  }

  const server = createServer((req, res) => {
    const path = req.url?.split('?', 1)[0];
    const healthPath = path === '/perf/cdn-health.json';
    const knownPath = healthPath || path === '/perf/download-config.json';
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (knownPath && req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    const node = knownPath && !healthPath ? select() : undefined;
    let code = 200;
    let body;
    if (!knownPath) { code = 404; body = {error: 'Not found'}; }
    else if (!['GET', 'HEAD'].includes(req.method)) { code = 405; body = {error: 'Method not allowed'}; }
    else if (healthPath) body = status();
    else if (!node) { code = 503; body = {error: 'No healthy CDN node'}; }
    else {
      res.setHeader('X-CS2-CDN-Node', node.id);
      body = {schemaVersion: 1, assetBaseURL: `${node.baseURL}assets/`, mapBaseURL: `${node.baseURL}maps/`, fallbackToGameServer: false};
    }
    res.writeHead(code).end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
  });
  return {server, reload, probe, status, select};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const configPath = process.argv[2];
  if (!configPath) throw new Error('Pass the CDN pool configuration path');
  const router = createCdnRouter(configPath);
  await router.reload();
  router.server.listen(3259, '127.0.0.1');
  async function tick() {
    await router.reload();
    await router.probe();
    setTimeout(tick, 8000 + Math.random() * 4000);
  }
  await tick();
}

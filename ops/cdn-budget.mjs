// One process per mirror. nginx still handles files, ranges and validators.
// At most one pending write per response. Only ready writers can hold fast slots.
import {createServer, get} from 'node:http';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const MAX_CONNECTIONS = 256;
const PROBES = new Set(['/cs2-cdn/assets/sky/source.json','/cs2-cdn/maps/de_train/compiled/map.json']);

export function createScheduler({bytesPerSecond, slots, clock = () => performance.now(), wait = sleep}) {
  if (!Number.isSafeInteger(bytesPerSecond) || bytesPerSecond < 16384) throw Error('invalid CDN budget');
  if (!Number.isInteger(slots) || slots < 1 || slots > 32) throw Error('invalid CDN slots');
  const ready = new Map();
  let next = 0, running = false, turn = 0, seq = 0;
  let bytes = 0, started = 0, completed = 0, cancelled = 0;

  function take() {
    // Strictly oldest *ready* requests first, round-robin within each band.
    const ordered = [...ready.keys()].sort((a,b) => a.id - b.id);
    const front = ordered.slice(0, slots);
    const rest = ordered.slice(slots);
    const background = rest.length && ++turn % 5 === 0;
    const band = background ? rest : front;
    const job = band.reduce((a,b) => b.last < a.last ? b : a);
    const pending = ready.get(job);
    ready.delete(job);
    if (job.closed || job.res.destroyed) { pending.resolve(0); return; }
    // Shrink the quantum for packed queues so background files keep progressing
    // within the client's eight-second idle timeout on 5 and 10 Mbps nodes.
    const quantum = Math.min(8192, Math.max(1024, Math.floor(2 * bytesPerSecond / (5 * Math.max(1,rest.length)))));
    // Finish each small health probe in one charged turn, even at peak load.
    const chunk = pending.data.subarray(0, job.probe ? 8192 : quantum);
    try {
      job.res.write(chunk);
      job.last = ++seq;
      bytes += chunk.length;
      next = Math.max(clock() - 1, next) + chunk.length * 1000 / bytesPerSecond;
      pending.resolve(chunk.length);
    } catch (error) { pending.reject(error); }
  }

  async function pump() {
    running = true;
    try {
      while (ready.size) {
        const delay = next - clock();
        if (delay > 0) await wait(delay);
        if (ready.size) take();
        // Let writers enqueue their next chunk or yield for drain.
        await Promise.resolve();
      }
    } finally { running = false; }
  }

  function open(res, probe = false) {
    const job = {res, probe, id: ++started, last: ++seq, closed: false};
    function close(success = false) {
      if (job.closed) return;
      job.closed = true;
      if (success) completed++; else cancelled++;
      ready.get(job)?.resolve(0);
      ready.delete(job);
    }
    function send(data) {
      if (job.closed || res.destroyed) return Promise.resolve(0);
      if (ready.has(job)) throw Error('only one queued write per response');
      return new Promise((resolve,reject) => {
        ready.set(job, {data, resolve, reject});
        if (!running) void pump();
      });
    }
    return {send,close};
  }

  function status() {
    return {bytesPerSecond, slots, active:started-completed-cancelled, ready:ready.size,
      waiting:Math.max(0,ready.size-slots), bytes, completed, cancelled};
  }
  return {open,status};
}

function acceptsGzip(value) {
  return (value || '').split(',').some(token => {
    const match = /^\s*gzip\s*(?:;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*)?$/i.exec(token);
    return match && (match[1] === undefined || Number(match[1]) > 0);
  });
}

export function createBudgetServer({bytesPerSecond = 1250000,
  slots = Math.max(1,Math.min(32,Math.round(bytesPerSecond / 312500))), originPort = 13260} = {}) {
  const scheduler = createScheduler({bytesPerSecond, slots});
  const server = createServer((req,res) => {
    if (req.method === 'GET' && req.url === '/status') {
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(scheduler.status()));
      return;
    }
    if (!['GET','HEAD'].includes(req.method) || !req.url.startsWith('/cs2-cdn/')) {
      res.writeHead(404).end();
      return;
    }
    const headers = {};
    for (const key of ['range','if-range','if-none-match','if-modified-since']) {
      if (req.headers[key]) headers[key] = req.headers[key];
    }
    // Ask for precompressed bytes only on full transfers. Byte offsets on
    // resume must always describe the identity representation.
    if (!headers.range && !headers['if-range'] && acceptsGzip(req.headers['accept-encoding'])) {
      headers['accept-encoding'] = 'gzip';
    }
    const cancelled = new AbortController();
    let job;
    res.on('close', () => { job?.close(res.writableFinished); cancelled.abort(); });
    const upstream = get({hostname:'127.0.0.1',port:originPort,path:req.url,method:req.method,
      headers,signal:cancelled.signal}, async response => {
      try {
        const out = {vary:'Accept-Encoding'};
        for (const key of ['content-type','content-length','content-range','accept-ranges','etag','last-modified','content-encoding','vary']) {
          if (response.headers[key]) out[key] = response.headers[key];
        }
        if (PROBES.has(req.url)) {
          const {active,slots} = scheduler.status();
          out['X-CS2-CDN-Load'] = active + '/' + slots;
        }
        res.writeHead(response.statusCode, out);
        for await (const data of response) {
          job ??= scheduler.open(res, PROBES.has(req.url));
          for (let i=0;i<data.length;) {
            const written = await job.send(data.subarray(i));
            if (!written || res.destroyed) return;
            i += written;
            if (res.writableNeedDrain) await once(res,'drain',{signal:cancelled.signal});
          }
        }
        res.end();
      } catch {
        res.destroy();
      }
    });
    upstream.on('error',()=>{
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
  });
  server.maxConnections = MAX_CONNECTIONS;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createBudgetServer({bytesPerSecond:Number(process.env.CDN_BYTES_PER_SECOND || 1250000),
    slots:process.env.CDN_PRIORITY_SLOTS ? Number(process.env.CDN_PRIORITY_SLOTS) : undefined})
    .listen(13259,'127.0.0.1');
}

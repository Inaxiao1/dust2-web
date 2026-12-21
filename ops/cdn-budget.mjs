// One process per CDN node. nginx serves files, ranges and validators on loopback.
// Pace all response bodies together, charging one bounded chunk per turn.
import {createServer, get} from 'node:http';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';

const bytesPerSecond = Number(process.env.CDN_BYTES_PER_SECOND || 1250000);
if (!Number.isSafeInteger(bytesPerSecond) || bytesPerSecond < 16384) throw Error('invalid CDN budget');
let next = 0;
let tail = Promise.resolve();
function sendTurn(res, chunk) {
  const turn = tail.then(async () => {
    const wait = next - performance.now();
    if (wait > 0) await sleep(wait);
    if (res.destroyed) return;
    const now = performance.now();
    next = Math.max(now - 1, next) + chunk.length * 1000 / bytesPerSecond;
    return res.write(chunk);
  });
  tail = turn.catch(() => {});
  return turn;
}

const server = createServer((req, res) => {
  if (!['GET','HEAD'].includes(req.method) || !req.url.startsWith('/cs2-cdn/')) {
    res.writeHead(404).end();
    return;
  }
  const headers = {};
  for (const key of ['range','if-range','if-none-match','if-modified-since']) {
    if (req.headers[key]) headers[key] = req.headers[key];
  }
  const cancelled = new AbortController();
  const upstream = get({hostname:'127.0.0.1',port:13260,path:req.url,method:req.method,
    headers,signal:cancelled.signal}, async response => {
    try {
      const out = {};
      for (const key of ['content-type','content-length','content-range','accept-ranges','etag','last-modified']) {
        if (response.headers[key]) out[key] = response.headers[key];
      }
      res.writeHead(response.statusCode, out);
      for await (const data of response) {
        for (let i=0;i<data.length;i+=8192) {
          const ok = await sendTurn(res,data.subarray(i,i+8192));
          if (res.destroyed) return;
          if (!ok && res.writableNeedDrain) await once(res,'drain',{signal:cancelled.signal});
        }
      }
      res.end();
    } catch {
      res.destroy();
    }
  });
  res.on('close',()=>cancelled.abort());
  upstream.on('error',()=>{
    if (res.destroyed) return;
    if (!res.headersSent) res.writeHead(502).end();
    else res.destroy();
  });
});
server.maxConnections = 256;
server.listen(13259,'127.0.0.1');

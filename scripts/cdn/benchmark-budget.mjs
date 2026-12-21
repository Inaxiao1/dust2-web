// Loopback only. Each import has its own queue, in-flight map and statistics,
// like separate Toy pages. The fixture is read from the existing asset tree.
import {readFile,readdir} from 'node:fs/promises';
import zlib from 'node:zlib';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createBudgetServer} from '../../ops/cdn-budget.mjs';
import {getSkin} from '../../shared/skins.js';

const mbps = Number(process.argv[2] ?? 5);
const count = Number(process.argv[3] ?? 20);
if (![5,10].includes(mbps) || !Number.isInteger(count) || count < 1 || count > 64) {
  throw Error('Usage: node scripts/cdn/benchmark-budget.mjs <5|10 Mbps> <1..64 clients> [--legacy-timeout] [--optimized]');
}
const streaming = !process.argv.includes('--legacy-timeout');
const skin = getSkin('p90-emerald-dragon');
const optimized = process.argv.includes('--optimized');
let object = skin.model,cdnGunMeta;
if (optimized) {
  const dir = new URL('../../artifacts/deploy/toy-growth/',import.meta.url);
  const config = (await readdir(dir)).find(name=>/^runtime-config-.*\.js$/.test(name));
  const runtime = JSON.parse((await readFile(new URL(config,dir),'utf8')).split('__CS2_STATIC_RUNTIME__=')[1].trim().slice(0,-1));
  cdnGunMeta = runtime.cdnGunMeta;
  if (!cdnGunMeta?.[skin.model]) throw Error('Build --growth with the benchmark skin on CDN first');
  object = 'assets/optimized/'+cdnGunMeta[skin.model][1]+'.zst.glb';
}
const body = await readFile(new URL((optimized?'../../artifacts/deploy/cdn-bundle/':'../../public/')+object,import.meta.url));
const expected = optimized ? zlib.zstdDecompressSync(body) : body;
const servers = [];
async function listen(server) {
  servers.push(server);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
}
try {
  const originPort = await listen(createServer((req,res) => {
    if (req.url.split('?')[0] !== '/cs2-cdn/' + object) return res.writeHead(404).end();
    res.writeHead(200,{'Content-Length':body.length}).end(body);
  }));
  const port = await listen(createBudgetServer({bytesPerSecond:mbps*125000,originPort}));
  const origin = 'http://127.0.0.1:' + port;
  globalThis.document = {baseURI:'http://127.0.0.1:' + originPort + '/play.html'};
  globalThis.__CS2_STATIC_RUNTIME__ = {gameServerOrigin:origin,assetBaseURL:origin+'/cs2-cdn/assets/',cdnGunMeta};
  const clients = await Promise.all(Array.from({length:count},(_,i)=>import('../../client/loading.js?bench='+i)));
  const start = performance.now();
  const rows = await Promise.all(clients.map(async client=>{
    let bytes = 0;
    try {
      const res = await client.fetchCachedAsset(skin.model,{sha256:skin.sha256,bytes:skin.bytes,
        streaming,timeoutMs:8000,priority:true,onProgress:event=>{bytes=event.loaded;}});
      if (!expected.equals(Buffer.from(await res.arrayBuffer()))) throw Error('Unexpected model data');
      return {ms:Math.round(performance.now()-start),bytes};
    } catch (error) {
      if (error.code !== 'ASSET_TIMEOUT') throw error;
      return {ms:null,bytes};
    }
  }));
  const done = rows.filter(r=>r.ms!==null).map(r=>r.ms).sort((a,b)=>a-b);
  const percentile = p => done[Math.ceil(done.length*p)-1] ?? null;
  const mirror = await fetch(origin+'/status').then(r=>r.json());
  console.log(JSON.stringify({mbps,count,streaming,optimized,model:skin.id,bytes:body.length,
    completed:done.length,timeouts:rows.length-done.length,
    incompleteBytes:rows.filter(r=>r.ms===null).reduce((s,r)=>s+r.bytes,0),
    firstMs:done[0]??null,p50Ms:percentile(.5),p95Ms:percentile(.95),lastMs:done.at(-1)??null,mirror}));
} finally {
  for (const server of servers) {server.close();server.closeAllConnections();}
}

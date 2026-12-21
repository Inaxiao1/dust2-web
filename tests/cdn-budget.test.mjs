import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createScheduler,createBudgetServer} from '../ops/cdn-budget.mjs';

test('shared byte budget gives early arrivals 4/5 of turns without starving the rest', async () => {
  let now=0,bytes=0;
  const order=[];
  const scheduler=createScheduler({bytesPerSecond:625000,slots:2,clock:()=>now,wait:async ms=>{now+=ms;}});
  await Promise.all(Array.from({length:10},async(_,i)=>{
    const job=scheduler.open({write(chunk){
      assert.ok(bytes<=625000*(now+1)/1000+1);
      bytes+=chunk.length;
      order.push(i);
    }});
    for(let n=0;n<32;n++)await job.send(Buffer.alloc(8192));
    job.close(true);
  }));
  // First write is uncontended before the other nine writers arrive.
  const early=order.slice(1,51);
  assert.equal(early.filter(i=>i<2).length,40);
  assert.equal(new Set(early).size,10);
  assert.equal(bytes,10*32*8192);
  assert.equal(scheduler.status().completed,10);
  assert.equal(scheduler.status().active,0);
});

test('cancel, blocked writer, and failed writes release slots without blocking another request',async()=>{
  let now=0;
  const clock=()=>now;
  const gate=Promise.withResolvers();
  const scheduler=createScheduler({bytesPerSecond:625000,slots:1,clock,wait:async ms=>{now+=ms;await gate.promise;}});
  const data=Buffer.alloc(512);
  const blocked=scheduler.open({write:()=>false});
  assert.equal(await blocked.send(data),512);
  const canceled=scheduler.open({write:()=>assert.fail('closed writer')});
  const p=canceled.send(data);
  const broken=scheduler.open({write:()=>{throw Error('closed');}});
  const error=assert.rejects(broken.send(data),/closed/);
  const next=scheduler.open({write:()=>true});
  const result=next.send(data);
  canceled.close();canceled.close();
  assert.equal(await p,0);
  gate.resolve();
  await error;
  assert.equal(await result,512);
  blocked.close();broken.close();next.close(true);
  assert.equal(scheduler.status().cancelled,3);
  assert.equal(scheduler.status().bytes,1024);
  assert.equal(scheduler.status().active,0);
});

test('a saturated 5 Mbps mirror gives each waiting request a turn within the idle timeout',async()=>{
  let now=0;
  const scheduler=createScheduler({bytesPerSecond:625000,slots:2,clock:()=>now,wait:async ms=>{now+=ms;}});
  const data=Buffer.alloc(8192);
  let seen=0;
  const jobs=Array.from({length:256},()=>{
    let first=true;
    return scheduler.open({write(){if(first){seen++;first=false;assert.ok(now<8000);}}});
  });
  await Promise.all(jobs.map(async job=>{
    while(seen<256)await job.send(data);
    job.close(true);
  }));
  assert.equal(seen,256);
});

async function listen(server,t) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  return server.address().port;
}

test('mirror preserves bodies, range validators and HEAD, reports aggregate load only on probes',async t=>{
  const data=Buffer.alloc(49157,117);
  const origin=createServer((req,res)=>{
    const partial=req.headers.range==='bytes=20-29'&&req.headers['if-range']==='"version"';
    if(req.headers['if-none-match']==='"version"')return res.writeHead(304).end();
    if(partial)res.setHeader('Content-Range','bytes 20-29/'+data.length);
    const body=partial?data.subarray(20,30):data;
    res.writeHead(partial?206:200,{'Content-Length':body.length,ETag:'"version"'}).end(body);
  });
  const originPort=await listen(origin,t);
  const port=await listen(createBudgetServer({bytesPerSecond:625000,originPort}),t);
  const base='http://127.0.0.1:'+port;
  const url=base+'/cs2-cdn/assets/model.glb';
  const r=await fetch(url);
  assert.equal(r.headers.get('x-cs2-cdn-load'),null);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()),data);
  const part=await fetch(url,{headers:{Range:'bytes=20-29','If-Range':'"version"'}});
  assert.equal(part.status,206);
  assert.equal(part.headers.get('content-range'),'bytes 20-29/'+data.length);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()),data.subarray(20,30));
  const head=await fetch(url,{method:'HEAD'});
  assert.equal(head.headers.get('etag'),'"version"');
  assert.equal((await fetch(url,{headers:{'If-None-Match':'"version"'}})).status,304);
  const probe=await fetch(base+'/cs2-cdn/assets/sky/source.json',{method:'HEAD'});
  assert.equal(probe.headers.get('x-cs2-cdn-load'),'0/2');
  assert.equal((await fetch(base+'/status').then(r=>r.json())).bytes,data.length+10);
  assert.equal((await fetch(base+'/perf/health')).status,404);
});

test('aborting a live response closes its origin stream and frees the priority slot', {timeout:3500},async t=>{
  const closed=Promise.withResolvers();
  const originPort=await listen(createServer((req,res)=>{
    if(req.url.endsWith('next.glb'))return res.end('ready');
    res.on('close',closed.resolve);
    res.write(Buffer.alloc(16384));
  }),t);
  const port=await listen(createBudgetServer({bytesPerSecond:625000,slots:1,originPort}),t);
  const base='http://127.0.0.1:'+port;
  const controller=new AbortController();
  const r=await fetch(base+'/cs2-cdn/assets/wait.glb',{signal:controller.signal});
  const reader=r.body.getReader();
  const part=await reader.read();
  assert.ok(part.value.length>0);
  controller.abort();
  await closed.promise;
  assert.equal(await (await fetch(base+'/cs2-cdn/assets/next.glb')).text(),'ready');
  const status=await fetch(base+'/status').then(r=>r.json());
  assert.equal(status.active,0);
  assert.equal(status.cancelled,1);
  assert.equal(status.completed,1);
});

test('mirror negotiates precompressed bytes, accounts for the wire size and uses identity for ranges',async t=>{
  const {gzipSync}=await import('node:zlib');
  const data=Buffer.alloc(150000,41),gzip=gzipSync(data);
  const originPort=await listen(createServer((req,res)=>{
    const useGzip=req.headers['accept-encoding']==='gzip';
    const payload=useGzip?gzip:data;
    if(useGzip)res.setHeader('Content-Encoding','gzip');
    res.setHeader('Content-Length',payload.length);
    res.end(payload);
  }),t);
  const port=await listen(createBudgetServer({bytesPerSecond:625000,originPort}),t);
  const base='http://127.0.0.1:'+port;
  const url=base+'/cs2-cdn/maps/de_train/render/map.mgp';
  const response=await fetch(url,{headers:{'Accept-Encoding':'br, gzip;q=0.5'}});
  assert.equal(response.headers.get('vary'),'Accept-Encoding');
  assert.equal(response.headers.get('content-encoding'),'gzip');
  assert.equal(+response.headers.get('content-length'),gzip.length);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),data);
  for(const headers of [
    {'Accept-Encoding':'br, gzip;q=0.000'},
    {'Accept-Encoding':'gzip',Range:'bytes=10-18'},
    {'Accept-Encoding':'identity'},
  ]){
    const head=await fetch(url,{headers,method:'HEAD'});
    assert.equal(head.headers.get('content-encoding'),null);
    assert.equal(+head.headers.get('content-length'),data.length);
  }
  assert.equal((await fetch(base+'/status').then(r=>r.json())).bytes,gzip.length);
});

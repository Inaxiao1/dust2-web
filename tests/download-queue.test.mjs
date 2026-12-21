import test from 'node:test';
import assert from 'node:assert/strict';
import {createDownloadQueue} from '../client/download-queue.js';
import {roomLocalAssets} from '../client/room-local-assets.js';
import {getSkin} from '../shared/skins.js';
import {STARTER_SKINS} from '../shared/progression.js';
import {getGlove} from '../shared/gloves.js';

test('optional requests serialize, local reads bypass, and a held weapon goes first',async()=>{
  const acquire=createDownloadQueue();
  const done=await acquire(null,true);
  const events=[];
  const wait=(remote,priority,name)=>acquire(null,remote,priority).then(release=>{events.push(name);return release;});
  const reserve=wait(true,false,'reserve');
  const held=wait(true,true,'held');
  const a=await wait(false,false,'package');
  const b=await wait(false,false,'base');
  const c=wait(false,false,'other');
  assert.deepEqual(events,['package','base']);
  a();a();
  (await c)();
  b();
  assert.deepEqual(events,['package','base','other']);
  done();
  (await held)();
  (await reserve)();
  assert.deepEqual(events.slice(-2),['held','reserve']);
});

test('cancelled waiters do not consume a transfer slot',async()=>{
  const acquire=createDownloadQueue();
  const abort=new AbortController();
  const release=await acquire(null,true);
  const canceled=acquire(abort.signal,true);
  const second=acquire(null,true);
  abort.abort();
  await assert.rejects(canceled,{name:'AbortError'});
  await assert.rejects(acquire(abort.signal,true),{name:'AbortError'});
  release();
  (await second)();
});

test('Toy join warms the packaged starter without waiting on missing skins, gloves or knife clips',()=>{
  const starter=getSkin(STARTER_SKINS.ak47);
  const knife=getSkin('m9-vanilla');
  const rt={bundledAssetSet:new Set(),bundledGzAssetSet:new Set([knife.model]),bundledZstAssetSet:new Set([starter.model])};
  const local=roomLocalAssets(rt);
  const equipped=['ak47-wild-lotus',starter.id,knife.id];
  assert.deepEqual(local.hands(equipped),[starter.id]);
  assert.equal(equipped[0],'ak47-wild-lotus');
  rt.bundledAssetSet.add(knife.animation.model);
  assert.deepEqual(local.hands(equipped),[starter.id,knife.id]);
  const g=getGlove('specialist-crimson-kimono');
  assert.equal(local.glove(g.id),false);
  assert.equal(local.glove('sporty-hedge-maze'),true);
  assert.equal(local.agent('ct-sas'),false);
  assert.equal(local.arms('ct-sas'),false);
});

test('a hung CDN does not block a Toy starter and leaving cancels active and queued transfers', {timeout:4000}, async t=>{
  const {fetchCachedAsset,cancelBackgroundDownloads,downloadMetrics}=await import('../client/loading.js');
  const {createHash}=await import('node:crypto');
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;delete globalThis.document;delete globalThis.__CS2_STATIC_RUNTIME__;});
  globalThis.document={baseURI:'https://game.test/play.html'};
  globalThis.__CS2_STATIC_RUNTIME__={gameServerOrigin:'https://game.test',assetBaseURL:'https://cdn.test/assets/',bundledAssets:['assets/base.glb']};
  const requests=[];
  const started=Promise.withResolvers();
  const body='asset';
  const options={bytes:body.length,sha256:createHash('sha256').update(body).digest('hex')};
  globalThis.fetch=async (url,{signal})=>{
    requests.push(url.host+url.pathname);
    if(url.host==='game.test'||url.pathname.endsWith('next.glb'))return new Response(body);
    started.resolve();
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  };
  const running=fetchCachedAsset('assets/a.glb',options);
  await started.promise;
  const queued=fetchCachedAsset('assets/b.glb',options);
  const done=Promise.all([running,queued].map(p=>assert.rejects(p,{name:'AbortError'})));
  assert.equal(await (await fetchCachedAsset('assets/base.glb',options)).text(),body);
  assert.equal(downloadMetrics().active,1);
  assert.equal(downloadMetrics().waiting,1);
  cancelBackgroundDownloads();
  await done;
  assert.equal(await (await fetchCachedAsset('assets/next.glb',options)).text(),body);
  const stats=downloadMetrics();
  assert.equal(stats.canceled,2);
  assert.equal(stats.completed,1);
  assert.equal(stats.waiting+stats.active,0);
  assert.deepEqual(requests,['cdn.test/assets/a.glb','game.test/assets/base.glb','cdn.test/assets/next.glb']);
});

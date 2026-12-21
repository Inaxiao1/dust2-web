import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createCdnRouter} from '../ops/cdn-router.mjs';
import {validateDownloadConfig} from '../shared/download-config.js';

test('routes existing clients to the best healthy tier and reloads without restarting', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cs2-cdn-router-'));
  const path = join(dir, 'pool.json');
  t.after(() => rm(dir, {recursive: true, force: true}));
  const content = '{"ready":true}';
  const sample = {path: 'ready.json', bytes: content.length, sha256: createHash('sha256').update(content).digest('hex')};
  const config = {
    version: 1,
    probes: {assets: sample, maps: sample},
    nodes: [
      {id: 'km', baseURL: 'https://km.example.com/', priority: 0, weight: 1, enabled: true},
      {id: 'gz', baseURL: 'https://gz.example.com/cdn/', priority: 10, weight: 4, enabled: true},
    ],
  };
  let badContent = false;
  let roll = 0.5;
  const router = createCdnRouter(path, {random: () => roll, fetcher: async url => {
    const wrongMap = badContent && url.hostname === 'km.example.com' && url.pathname.includes('/maps/');
    return new Response(wrongMap ? '{"wrong":true}' : content, {headers: {'Access-Control-Allow-Origin': '*'}});
  }});
  t.after(() => router.server.close());
  router.server.listen(0, '127.0.0.1');
  await once(router.server, 'listening');
  const origin = `http://127.0.0.1:${router.server.address().port}`;
  async function load() {
    await writeFile(path, JSON.stringify(config));
    await router.reload();
  }
  async function selected() {
    const res = await fetch(origin + '/perf/download-config.json');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
    const data = await res.json();
    assert.deepEqual(validateDownloadConfig(data, origin), data);
    return [res.headers.get('X-CS2-CDN-Node'), data.mapBaseURL];
  }
  await load();
  await router.probe();
  assert.deepEqual(await selected(), ['km', 'https://km.example.com/maps/']);
  badContent = true;
  await router.probe();
  assert.equal((await selected())[0], 'km');
  await router.probe();
  assert.deepEqual(await selected(), ['gz', 'https://gz.example.com/cdn/maps/']);
  badContent = false;
  await router.probe();
  assert.equal((await selected())[0], 'gz');
  await router.probe();
  assert.equal((await selected())[0], 'km');
  config.version++;
  config.nodes[1].priority = 0;
  await load();
  assert.equal((await selected())[0], 'gz');
  roll = 0.1;
  assert.equal((await selected())[0], 'km');
  config.nodes.forEach(node => { node.enabled = false; });
  config.version++;
  await load();
  assert.equal((await fetch(origin + '/perf/download-config.json')).status, 503);
});

test('verified load steers new requests within the same tier only and handles legacy mirrors',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cs2-cdn-load-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'pool.json');
  const content='{}';
  const sample={path:'ready.json',bytes:2,sha256:createHash('sha256').update(content).digest('hex')};
  const nodes=['one','two','backup'].map((id,i)=>({id,baseURL:'https://'+id+'.test/',enabled:true,weight:i===0?2:1,priority:i===2?20:5}));
  await writeFile(path,JSON.stringify({version:1,probes:{assets:sample,maps:sample},nodes}));
  const loads={one:'24/4',two:'0/2',backup:'0/2'};
  let roll=0.5;
  const router=createCdnRouter(path,{random:()=>roll,fetcher:async url=>{
    const headers={'Access-Control-Allow-Origin':'*'};
    const val=loads[url.hostname.split('.')[0]];
    if(val)headers['X-CS2-CDN-Load']=val;
    return new Response(content,{headers});
  }});
  await router.reload();await router.probe();
  assert.equal(router.select().id,'two');
  assert.deepEqual(router.status().nodes[0].load,{active:24,slots:4});
  roll=0.999;
  assert.equal(router.select().id,'two');
  roll=0.5;
  for(const sample of [null,'999/2','0/0','invalid','0/2']){
    loads.one=sample;
    await router.probe();
    assert.equal(router.select().id,'one');
  }
});

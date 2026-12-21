import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {gunzipSync,zstdCompressSync} from 'node:zlib';
import {buildDelivery,gunVariant,verifyCdnMap} from '../scripts/cdn/delivery.mjs';
import {readPrivateResource} from '../client/private-map-loader.js';

const sha = data => createHash('sha256').update(data).digest('hex');

test('delivery preserves older clients, checks both map formats and caches only matching versions', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cs-delivery-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=path.join(dir,'cdn-bundle');
  const write=(file,data)=>{
    const target=path.join(root,file);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,data);
  };
  const map={};
  const data=Buffer.alloc(10000,7);
  for(const [key,name] of [['perf8','render/map.p8b'],['mesh','render/map.mgp'],['physics','compiled/physics.vidx']]){
    map[key]={path:name,bytes:data.length,sha256:sha(data)};
    write('maps/test/'+name,data);
  }
  write('maps/test/compact-manifest.json',JSON.stringify(map));
  const rel='assets/weapons/test.glb';
  write(rel,data);
  const model=Buffer.alloc(768,0);
  model.write('glTF');
  model.writeUInt32LE(model.length,8);
  const wireBuf=zstdCompressSync(model);
  const prep={wireBuf,decodedBytes:model.length,decodedSha256:sha(model)};
  assert.throws(()=>gunVariant({...prep,decodedSha256:sha(data)}),/Invalid optimized/);
  const stats=buildDelivery(root,['test'],{[rel]:gunVariant(prep)},new Map([[rel,prep]]));
  const optimized='assets/optimized/'+sha(wireBuf)+'.zst.glb';
  assert.equal(stats.guns,1);
  assert.deepEqual(fs.readFileSync(path.join(root,rel)),data);
  assert.deepEqual(fs.readFileSync(path.join(root,optimized)),wireBuf);
  assert.equal(fs.existsSync(path.join(root,optimized+'.gz')),false);
  const rules=fs.readFileSync(path.join(dir,'cdn-cache.conf'),'utf8');
  assert.ok(rules.includes('default "no-cache"'));
  assert.ok(rules.includes('/cs2-cdn/'+optimized+'?v='+sha(wireBuf).slice(0,12)+'"'));
  for(const {path:name} of Object.values(map)){
    assert.deepEqual(gunzipSync(fs.readFileSync(path.join(root,'maps/test',name+'.gz'))),data);
    assert.ok(rules.includes('/cs2-cdn/maps/test/'+name+'?v='+sha(data)+'"'));
    assert.ok(!rules.includes('/cs2-cdn/maps/test/'+name+'"'));
  }
  write('maps/test/render/map.p8b',Buffer.alloc(data.length));
  assert.throws(()=>verifyCdnMap(root,'test'),/manifest mismatch/);
  fs.unlinkSync(path.join(root,'maps/test/render/map.mgp'));
  assert.throws(()=>verifyCdnMap(root,'test'),/map.mgp/);
});

test('a hidden CORS encoding never bypasses decoded length or byte limits',async()=>{
  const fetcher=async()=>Object.defineProperty(new Response(new Uint8Array(8),{
    headers:{'Content-Length':'5'}
  }),'type',{value:'cors'});
  const read=options=>readPrivateResource('https://maps.test/level',{fetcher,...options});
  assert.equal((await read({bytes:8})).byteLength,8);
  assert.equal((await read({})).byteLength,8);
  await assert.rejects(read({bytes:7}),/超出清单/);
  await assert.rejects(read({bytes:9}),/不完整/);
  await assert.rejects(read({maxBytes:7}),/超出清单/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {gameGLTFLoader} from '../client/gltf-loader.js';

function model(){
 const vertices=new Float32Array([0,0,0,1,0,0,0,1,0]);
 return {asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
   buffers:[{uri:'data:application/octet-stream;base64,'+Buffer.from(vertices.buffer).toString('base64'),byteLength:36}],
   bufferViews:[{buffer:0,byteOffset:0,byteLength:36}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]}],
   images:Array.from({length:9},(_,i)=>({uri:`image-${i}.png`})),textures:Array.from({length:9},(_,i)=>({source:i})),
   materials:Array.from({length:9},(_,i)=>({pbrMetallicRoughness:{baseColorTexture:{index:i}}})),
   meshes:[{primitives:Array.from({length:9},(_,i)=>({attributes:{POSITION:0},material:i}))}]};
}
test('one shared texture decode budget covers concurrent models and failed parses can retry',async t=>{
 const saved={fetch:globalThis.fetch,createImageBitmap:globalThis.createImageBitmap,self:globalThis.self,ProgressEvent:globalThis.ProgressEvent};
 t.after(()=>Object.assign(globalThis,saved));globalThis.self=globalThis;globalThis.ProgressEvent=class {constructor(type,properties){Object.assign(this,{type,...properties});}};
 let active=0,peak=0,fail=false,closed=0;
 globalThis.fetch=(url,options)=>String(url).includes('image-')?Promise.resolve(new Response('image',{status:fail?404:200})):saved.fetch(url,options);
 globalThis.createImageBitmap=async()=>{peak=Math.max(peak,++active);await delay(8);active--;return {width:64,height:64,close(){closed++;}};};
 const parse=()=>gameGLTFLoader().parseAsync(JSON.stringify(model()),'https://fixture.invalid/');
 await Promise.all([parse(),parse()]);assert.equal(peak,4);assert.equal(active,0);
 fail=true;await assert.rejects(parse(),/404/);fail=false;
 const result=await parse();assert.ok(result.scene.children.length);assert.equal(active,0);
});

test('failed embedded textures release object URLs without revoking caller-owned URLs',async t=>{
 const saved={createImageBitmap:globalThis.createImageBitmap,self:globalThis.self,ProgressEvent:globalThis.ProgressEvent};
 t.after(()=>Object.assign(globalThis,saved));
 globalThis.self=globalThis;
 globalThis.ProgressEvent=class {constructor(type,properties){Object.assign(this,{type,...properties});}};
 globalThis.createImageBitmap=async()=>{throw Error('decode failed')};
 const external=URL.createObjectURL(new Blob(['user asset']));
 t.after(()=>URL.revokeObjectURL(external));
 const revoke=t.mock.method(URL,'revokeObjectURL');
 const created=t.mock.method(URL,'createObjectURL');
 const fixture=model();
 fixture.images=fixture.images.map((_,i)=>i===0?{uri:external}:{bufferView:0,mimeType:'image/png'});
 await assert.rejects(gameGLTFLoader().parseAsync(JSON.stringify(fixture),''),/decode failed/);
 const owned=created.mock.calls.map(call=>call.result);
 assert.ok(owned.length>0);
 assert.deepEqual(revoke.mock.calls.map(call=>call.arguments[0]).sort(),owned.sort());
 assert.equal(await (await fetch(external)).text(),'user asset');
});

test('phone weapon textures retain 1024 detail and release oversized decoded originals',async t=>{
 const saved={fetch:globalThis.fetch,createImageBitmap:globalThis.createImageBitmap,self:globalThis.self,ProgressEvent:globalThis.ProgressEvent,matchMedia:globalThis.matchMedia};
 t.after(()=>Object.assign(globalThis,saved));globalThis.self=globalThis;globalThis.matchMedia=()=>({matches:true});
 globalThis.ProgressEvent=class {constructor(type,properties){Object.assign(this,{type,...properties});}};
 let closed=0,resized=0;
 globalThis.fetch=(url,options)=>String(url).includes('image-')?Promise.resolve(new Response('image')):saved.fetch(url,options);
 globalThis.createImageBitmap=async(source,options)=>{
   if(options.resizeWidth){assert.equal(options.resizeWidth,1024);assert.equal(options.resizeHeight,512);resized++;return {width:1024,height:512,close(){}};}
   return {width:2048,height:1024,close(){closed++;}};
 };
 const result=await gameGLTFLoader().parseAsync(JSON.stringify(model()),'https://fixture.invalid/');
 assert.equal(resized,9);assert.equal(closed,9);
 result.scene.traverse(o=>{if(o.material){assert.equal(o.material.map.image.width,1024);assert.equal(o.material.map.image.height,512);}});
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {GameAudio} from '../client/audio.js';
import {startingPistolForTeam} from '../shared/weapon-loadout.js';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const source=await readFile(new URL('../client/main.js',import.meta.url),'utf8');
const preparationStart=source.indexOf('async function prepareSceneAssets(');
const loadStart=source.indexOf('async function loadGame(',preparationStart);
const preparationEnd=source.indexOf('\n}',loadStart);
assert.ok(preparationStart>=0&&loadStart>preparationStart&&preparationEnd>loadStart);
const preparation=source.slice(preparationStart,preparationEnd+2);

function fixture({download=async()=>{},privateMap=false,map=async()=>({positions:[]})}={}){
 const events=[],element={value:'T',textContent:''};
 const context=vm.createContext({
  AbortController,DOMException,setTimeout,clearTimeout,performance,Promise,
  loaded:false,privateMap,PRIVATE_MOVEMENT_MODEL:'source-air-ladders-v2',downloadAbort:null,downloadProgress:()=>{},privateLoadProgress:()=>{},
  flatMapSelected:()=>false,downloadAssets:download,setLoadStage:()=>{},mobileDevice:()=>false,paint:async()=>{},
  modelsReady:true,mapResultCache:privateMap?null:{positions:[]},createMapScene:map,
  diagnostics:{event:()=>{}},audio:{start:async()=>events.push('audio-samples')},
  loadModels:async()=>{},loadAgent:async()=>{},agentsUI:{loadout:{T:'t-phoenix',CT:'ct-sas'}},
  skins:{loadout:{}},armory:{loadout:null},startingPistolForTeam,primary:'ak47',loadSkin:async()=>{},$:()=>element,
  initPhysics:()=>{},viewWeapon:{},applyQuality:()=>{},scene:{},gunScene:{},gunCamera:{},
  isOfflineLocal:false,weaponLighting:{prepareScopeLens:()=>{}},resetMatchTiming:()=>{},
  renderer:{compileAsync:async()=>{}},camera:{position:{set:()=>{}}},
  MAP:{spawns:{T:[{x:0,y:0,z:0}],CT:[{x:0,y:0,z:0}]}},
  releaseDownloads:()=>events.push('released')
 });
 vm.runInContext(preparation+'\nglobalThis.prepareGame=loadGame;',context);
 return{context,events,run:()=>context.prepareGame(Promise.resolve())};
}

test('native audio unlock happens in the gesture without reading sample assets',async()=>{
 const previous=globalThis.window,events=[],gate=deferred();
 const node=()=>({connect:()=>{},gain:{value:0},threshold:{value:0},knee:{value:0},ratio:{value:0},attack:{value:0},release:{value:0}});
 class AudioContext{destination={};createDynamicsCompressor=node;createGain=node;createWaveShaper=node;resume(){events.push('native-resume');return gate.promise;}}
 globalThis.window={AudioContext};
 try{
  const audio=new GameAudio();audio.loadSamples=async()=>events.push('sample-assets');
  const unlock=audio.resume();assert.deepEqual(events,['native-resume']);assert.equal(audio.loading,null);
  gate.resolve();await unlock;assert.deepEqual(events,['native-resume']);assert.equal(audio.ready,false);
  await audio.start();assert.equal(events.filter(x=>x==='sample-assets').length,1);assert.equal(audio.ready,true);
 }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test('cancelled base prefetch starts no independent audio reader and retry can finish',async()=>{
 let attempt=0;const f=fixture({download:async()=>{if(++attempt===1)throw new DOMException('Cancelled','AbortError');}});
 await assert.rejects(f.run(),{name:'AbortError'});assert.deepEqual(f.events,['released']);
 await f.run();assert.equal(f.events.filter(x=>x==='audio-samples').length,1);assert.equal(f.context.loaded,true);
});

test('sample preparation waits for successful base prefetch',async()=>{
 const gate=deferred(),f=fixture({download:()=>gate.promise}),ready=f.run();
 await Promise.resolve();assert.deepEqual(f.events,[]);gate.resolve();await ready;
 assert.deepEqual(f.events,['audio-samples','released']);
});

test('only online preparation queues scope shaders and does not repeat them on resume',async()=>{
 for(const local of [true,false]){
  const f=fixture(),order=[];
  f.context.isOfflineLocal=local;
  f.context.weaponLighting.prepareScopeLens=()=>order.push('scope');
  f.context.renderer.compileAsync=async scene=>order.push(scene===f.context.scene?'map':'view');
  await f.run();await f.run();
  assert.deepEqual(order,local?['map','view']:['scope','map','view']);
 }
});

test('cancelled original-map preparation releases downloads without starting audio',async()=>{
 const f=fixture({privateMap:true,map:async()=>{throw new DOMException('Cancelled','AbortError');}});
 await assert.rejects(f.run(),{name:'AbortError'});assert.deepEqual(f.events,['released']);
});

test('GPU retries release downloads and keep the original collision world',async()=>{
 const positions=new Float32Array(9),map={positions,sharedChannelMask:new Uint8Array([7])};
 const f=fixture({privateMap:{id:'de_ancient'},map:async()=>map});
 const physics=[];
 f.context.initPhysics=(points,_,options)=>physics.push([points,options.sharedChannelMask[0]]);
 f.context.renderer.compileAsync=async()=>{throw new Error('GPU unavailable');};
 for(let attempt=1;attempt<=3;attempt++){
  await assert.rejects(f.run(),/GPU unavailable/);
  assert.equal(f.events.filter(event=>event==='released').length,attempt);
  assert.equal(f.context.loaded,false);
 }
 assert.equal(map.positions,null);
 assert.deepEqual(physics,[[positions,7]]);
});

test('already prepared scene resumes audio without repeating base prefetch',async()=>{
 const f=fixture({download:async()=>assert.fail('Unexpected base download')});f.context.loaded=true;
 await f.run();assert.deepEqual(f.events,['audio-samples']);
});

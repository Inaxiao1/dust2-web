import test from 'node:test';import assert from 'node:assert/strict';
import {requestGameFullscreen} from '../shared/mobile-fullscreen.js';
test('fullscreen request is synchronous within gesture, hides navigation and then locks landscape',async()=>{
 let requested=false,orientation=false;const doc={documentElement:{requestFullscreen(options){requested=true;assert.equal(options.navigationUI,'hide');doc.fullscreenElement=this;return Promise.resolve();}}};
 const promise=requestGameFullscreen({doc,nav:{userActivation:{isActive:true}},screenObject:{orientation:{lock(mode){orientation=true;assert.equal(mode,'landscape');}}},native:false});
 assert.equal(requested,true);assert.equal(orientation,false);assert.equal((await promise).fullscreen,true);assert.equal(orientation,true);
});
test('rejected orientation lock preserves fullscreen success',async()=>{const doc={fullscreenElement:{}};assert.equal((await requestGameFullscreen({doc,nav:{},screenObject:{orientation:{lock(){throw Error('unsupported');}}},native:false})).fullscreen,true);});
test('unsupported, denied and missing-gesture paths fail without crashing the game',async()=>{
 assert.equal((await requestGameFullscreen({doc:{documentElement:{}},nav:{},screenObject:{},native:false})).reason,'unsupported');
 const doc={documentElement:{requestFullscreen(){throw Error('denied');}}};assert.equal((await requestGameFullscreen({doc,nav:{userActivation:{isActive:false}},screenObject:{},native:false})).reason,'gesture');assert.equal((await requestGameFullscreen({doc,nav:{},screenObject:{},native:false})).reason,'denied');
});
test('native app does not require a browser fullscreen request',async()=>{assert.deepEqual(await requestGameFullscreen({doc:{},nav:{},screenObject:{},native:true}),{fullscreen:true,native:true});});
test('Bilibili Toy app uses setContainerMode landscape immersive and falls back cleanly when unsupported',async()=>{
 let webFallback=false;
 const modeCalls=[];
 const doc={documentElement:{requestFullscreen(){webFallback=true;doc.fullscreenElement=this;return Promise.resolve();}}};
 const okRes=await requestGameFullscreen({
  doc,
  nav:{userAgent:'Mozilla/5.0 BiliApp/82000100',userActivation:{isActive:true}},
  win:{toy:{isSupport:async()=>true,setContainerMode:async opts=>{modeCalls.push(opts);}}},
  screenObject:{},
  native:false,
 });
 assert.deepEqual(okRes,{fullscreen:true,toyImmersive:true,orientation:'landscape',immersive:true});
 assert.deepEqual(modeCalls,[{orientation:'landscape',immersive:true}]);
 assert.equal(webFallback,false);

 const fallbackRes=await requestGameFullscreen({
  doc,
  nav:{userAgent:'Mozilla/5.0 BiliApp/77500100',userActivation:{isActive:true}},
  win:{toy:{isSupport:async()=>false,setContainerMode:async()=>{throw Error('unsupported');}}},
  screenObject:{},
  native:false,
 });
 assert.equal(fallbackRes.fullscreen,true);
 assert.equal(webFallback,true);
});

test('Toy fullscreen respects portrait via controller and direct SDK entry', async () => {
  const calls = [];
  const options = {
    nav: { userAgent: 'BiliApp/9.9.0' }, doc: {}, screenObject: {}, orientation: 'portrait',
    win: { toy: { setContainerMode: async mode => calls.push(mode) } },
  };
  const controller = await requestGameFullscreen({
    ...options, requestToyImmersive: async () => ({ ok: true, orientation: 'portrait' }),
  });
  assert.equal(controller.orientation, 'portrait');
  assert.equal((await requestGameFullscreen(options)).orientation, 'portrait');
  assert.deepEqual(calls, [{ orientation: 'portrait', immersive: true }]);
});

test('browser fullscreen fallback locks portrait or releases the lock for auto', async () => {
  const calls = [];
  const screenObject = { orientation: { lock: mode => calls.push(mode), unlock: () => calls.push('unlock') } };
  for (const orientation of ['portrait', 'auto']) {
    const result = await requestGameFullscreen({
      nav: {}, doc: { fullscreenElement: {} }, screenObject, orientation,
    });
    assert.equal(result.fullscreen, true);
  }
  assert.deepEqual(calls, ['portrait', 'unlock']);
});

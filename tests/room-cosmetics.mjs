import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { startGameServer } from '../server/index.js';
import { queryRoomAppearance,queryRoomSkins,preloadRoomSkins,prepareRoomWeapons,readRoomAppearance,reserveWarmIds,clearPreloadedSkins,takePreloadedSkin } from '../client/room-skin-preload.js';
import { getSkin, SKINS } from '../shared/skins.js';

test('real preflight lists active and dropped finishes without joining, then real client uses the cached manifest', async t => {
  const server=await startGameServer({port:0,host:'127.0.0.1'});
  const url='ws://127.0.0.1:'+server.port+'/ws';
  const owner=new WebSocket(url);
  t.after(async()=>{owner.terminate();await server.close();});
  await once(owner,'open');
  const welcome=once(owner,'message');
  owner.send(JSON.stringify({type:'join',name:'Skin test',room:'SKIN71',team:'T',primary:'ak47',mode:'deathmatch',bots:0,agents:{T:'t-miami'},skins:{ak47:'ak47-studio-tideline'}}));
  assert.equal(JSON.parse((await welcome)[0]).type,'welcome');
  const room=server.rooms.get('SKIN71');
  const player=[...room.players.values()][0];
  const unowned=SKINS.find(s=>s.weapon==='awp'&&!s.isDefault);
  player.skins.awp=unowned.id;
  player.weaponLoadout={T:{rifles:['awp']}};
  room.droppedWeapons.drop([...room.players.values()][0],{weaponId:'knife',skinId:'m9-vanilla',ammo:0,reserve:0});
  const ids=await queryRoomSkins(url,'SKIN71',{Socket:WebSocket});
  assert(ids.includes('ak47-wild-lotus'));assert(!ids.includes('ak47-studio-tideline'));assert(ids.includes('m9-vanilla'));
  assert(ids.every(id=>getSkin(id)));
  const appearance=await queryRoomAppearance(url,'SKIN71',{Socket:WebSocket});
  assert.deepEqual(appearance.agentIds,['t-miami']);
  assert.deepEqual(appearance.skinIds,ids);
  assert.deepEqual(appearance.activeSkinIds,['ak47-wild-lotus']);
  assert(!appearance.carriedSkinIds.includes('m9-vanilla'),'dropped knife is cached but does not take up a reserve decode slot');
  assert.equal(appearance.mode,'deathmatch');
  assert.equal(ids[0],appearance.activeSkinIds[0]);
  assert(!ids.includes(unowned.id));
  assert.equal(room.humanCount,1);assert.equal(server.rooms.size,1);
  await assert.rejects(queryRoomSkins(url,'NOSUCH',{Socket:WebSocket}),/房间/);
  assert.equal(server.rooms.size,1);
  const cached=new Set(),network=[];
  const deps={pageURL:'https://example.test/game/',saved:async hash=>cached.has(hash),fetchAsset:async(url,options)=>{
    assert(url.pathname.startsWith('/game/assets/weapons/'));
    network.push(options.sha256);
    options.onProgress({fromCache:false,cached:true,loaded:150000});
    cached.add(options.sha256);return new Response();
  }};
  // Old and migrated loadouts share a single verified model before joining.
  const result=await preloadRoomSkins([...ids,'ak47-studio-tideline'],deps);
  assert.equal(new Set(network).size,network.length);
  assert(network.includes(getSkin('m9-vanilla').animation.sha256));
  assert.equal(result.downloadBytes,network.length*150000);
  const repeated=await preloadRoomSkins(ids,deps);
  assert.equal(repeated.downloadBytes,0);assert.equal(repeated.cached,result.total);
  const cancelled=AbortSignal.abort();
  await assert.rejects(preloadRoomSkins(ids,{...deps,signal:cancelled}),{name:'AbortError'});

  const joiner=new WebSocket(url);
  t.after(()=>joiner.terminate());
  await once(joiner,'open');
  const join={type:'join',room:'SKIN71',existing:true,name:'New player',team:'CT',appearanceRevision:appearance.revision};
  room.giveWeapon(player,'awp');player.weapon='awp';player.slot=1;
  let next=once(joiner,'message');
  joiner.send(JSON.stringify(join));
  const changed=JSON.parse((await next)[0]);
  assert.equal(changed.type,'roomCosmeticsChanged');
  assert(changed.activeSkinIds.includes(unowned.id));
  assert.equal(room.humanCount,1);
  next=once(joiner,'message');
  joiner.send(JSON.stringify({...join,appearanceRevision:changed.revision}));
  assert.equal(JSON.parse((await next)[0]).type,'welcome');
  assert.equal(room.humanCount,2);
});

test('leaving a room releases in-memory preloads even on browsers without Cache Storage',async()=>{
  const skin=SKINS.find(s=>s.bytes<1024*1024);
  const options={pageURL:'https://example.test/',saved:async()=>false,fetchAsset:async()=>new Response('fixture')};
  await preloadRoomSkins([skin.id],options);
  assert.equal(await takePreloadedSkin(skin).text(),'fixture');
  await preloadRoomSkins([skin.id],options);
  clearPreloadedSkins();
  assert.equal(takePreloadedSkin(skin),null);
});

test('reserve decoding has separate phone and desktop budgets and excludes visible weapons',()=>{
  const carried=SKINS.filter(s=>s.bytes<4*1024*1024).slice(0,15).map(s=>s.id);
  const active=carried.slice(0,2);
  for(const mobile of [true,false]){
    const warm=reserveWarmIds([...carried,...carried],active,mobile);
    assert(warm.length>0 && warm.length<=(mobile?1:4));
    assert(warm.every(id=>!active.includes(id)));
    assert.equal(new Set(warm).size,warm.length);
    assert(warm.reduce((sum,id)=>{const s=getSkin(id);return sum+s.bytes+(s.animation?.bytes||0);},0)<=(mobile?4:12)*1024*1024);
  }
});

test('preparation decodes visible weapons first, fetches carried files once and skips completed work on refresh',async()=>{
  const a=getSkin('ak47-wild-lotus'), b=getSkin('m9-vanilla'), c=getSkin('ak47-vulcan');
  const prepared={hands:new Set(),files:new Set()},order=[];
  const opts={prepared,signal:new AbortController().signal,warm:async id=>{order.push(id);},
    preload:async(ids,{readyHashes})=>{order.push(ids);assert(readyHashes.has(a.sha256));return {total:ids.length};}};
  await prepareRoomWeapons({...opts,active:[a.id,a.id],carried:[a.id,b.id,c.id]});
  assert.deepEqual(order,[a.id,[b.id,c.id]]);
  order.length=0;
  await prepareRoomWeapons({...opts,active:[b.id,a.id],carried:[a.id,b.id,c.id]});
  assert.deepEqual(order,[b.id,[]]);
  const controller=new AbortController();
  const incomplete={hands:new Set(),files:new Set()};
  await assert.rejects(prepareRoomWeapons({...opts,active:[b.id,c.id],carried:[],prepared:incomplete,signal:controller.signal,warm:()=>controller.abort()}),{name:'AbortError'});
  assert.equal(incomplete.hands.size,0);
  assert.deepEqual(readRoomAppearance({skinIds:[a.id,'bad'],activeSkinIds:[b.id,'bad',a.id,a.id]}).activeSkinIds,[a.id]);
});

test('retired finishes always resolve to an approved Valve model on the original weapon',()=>{
  for(const [id,weapon] of [['ak47-studio-tideline','ak47'],['m4a1-studio-porcelain','m4a1'],['awp-studio-aurora','awp'],['pistol-studio-ember','pistol'],['usp-studio-inkwash','usp'],['m4a4-studio-gridlight','m4a4'],['mp9-studio-neon-mint','mp9'],['deagle-studio-sunstone','deagle']]){
    const skin=getSkin(id);
    assert.equal(skin.weapon,weapon);assert.ok(skin.paintkit>0);assert.ok(!skin.id.includes('-studio-'));
    assert.ok(SKINS.includes(skin));
  }
  assert.ok(SKINS.every(s=>!s.baseId&&!s.id.includes('-studio-')));
});

test('tolerant room skin preload & weapon preparation fall back cleanly when CDN skins fail or stall', async () => {
  const okA = getSkin('ak47-vulcan');
  const badB = getSkin('ak47-wild-lotus');
  const okC = getSkin('usp-printstream');
  const progress = [];
  const res = await preloadRoomSkins([okA.id, badB.id, okC.id], {
    pageURL: 'https://example.test/game/',
    tolerateFailures: true,
    timeoutMs: 5000,
    saved: async () => false,
    onProgress: (p) => progress.push({ done: p.done, total: p.total, failed: p.failed }),
    fetchAsset: async (_url, opts) => {
      assert.equal(opts.timeoutMs, 5000);
      if (opts.sha256 === badB.sha256) throw Object.assign(new Error('CDN timeout'), { name: 'TimeoutError', code: 'ASSET_TIMEOUT' });
      opts.onProgress({ fromCache: false, cached: true });
      return new Response();
    },
  });
  assert.equal(res.done, 3);
  assert.equal(res.total, 3);
  assert.equal(res.failed, 1);
  assert.ok(res.failedHashes.has(badB.sha256));
  assert.equal(progress.at(-1).done, 3);

  // User cancel still aborts immediately even with tolerateFailures: true
  const cancelled = AbortSignal.abort();
  await assert.rejects(preloadRoomSkins([okA.id], {
    pageURL: 'https://example.test/game/',
    tolerateFailures: true,
    signal: cancelled,
    saved: async () => false,
    fetchAsset: async () => new Response(),
  }), { name: 'AbortError' });

  // prepareRoomWeapons records fallback skins and skips carried remaining when CDN is degraded
  const prepared = { hands: new Set(), files: new Set() };
  let carriedCalled = false;
  const prepRes = await prepareRoomWeapons({
    active: [badB.id, okA.id],
    carried: [badB.id, okA.id, okC.id],
    prepared,
    signal: new AbortController().signal,
    tolerateFailures: true,
    skipRemainingOnFallback: true,
    warm: async (id) => id === badB.id ? { id: 'ak47-vanilla', requestedId: id, fallback: true } : { id, requestedId: id, fallback: false },
    preload: async () => { carriedCalled = true; return { done: 0, total: 0 }; },
  });
  assert.deepEqual(prepRes.fallbackSkins, [badB.id]);
  assert.equal(carriedCalled, false, 'should skip non-essential carried skins once CDN fallback triggered');
  assert.ok(prepared.hands.has(badB.id));
});

test('fallbackSkinCandidates prioritizes locally bundled Toy defaults over CDN skins', async () => {
  const prev = globalThis.__CS2_STATIC_RUNTIME__;
  try {
    globalThis.__CS2_STATIC_RUNTIME__ = {
      gameServerOrigin: 'https://ws.example.test',
      assetBaseURL: 'https://cdn.example.test/assets/',
      bundledAssets: [],
      bundledGzAssets: [
        getSkin('ak47-vanilla').model,
        getSkin('awp-vanilla').model,
        getSkin('ssg08-dragonfire').model,
        getSkin('default-ct-vanilla').model,
        getSkin('default-ct-vanilla').animation.model,
      ],
      bundledMaps: [],
    };
    const { fallbackSkinCandidates, resolveFallbackSkin, isSkinLocallyBundled } = await import('../client/skin-assets.js');
    assert.equal(isSkinLocallyBundled('ssg08-dragonfire'), true);
    assert.equal(isSkinLocallyBundled('ssg08-vanilla'), false);
    assert.equal(resolveFallbackSkin('ssg08-vanilla'), 'ssg08-dragonfire');
    assert.equal(resolveFallbackSkin('awp-dragon-lore'), 'awp-vanilla');
    assert.equal(resolveFallbackSkin('ak47-wild-lotus'), 'ak47-vanilla');
    assert.equal(resolveFallbackSkin('karambit-sapphire'), 'default-ct-vanilla');
    assert.ok(fallbackSkinCandidates('karambit-sapphire').includes('default-ct-vanilla'));
  } finally {
    if (prev === undefined) delete globalThis.__CS2_STATIC_RUNTIME__;
    else globalThis.__CS2_STATIC_RUNTIME__ = prev;
  }
});

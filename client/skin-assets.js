import { UTILITY_ASSETS } from '../shared/utility-assets.js';
import {gameGLTFLoader, renderAsset} from './gltf-loader.js';
import { DEFAULT_SKINS, getSkin } from '../shared/skins.js';
import { STARTER_SKINS } from '../shared/progression.js';
import { getStaticRuntime } from '../shared/static-runtime.js';
import { fetchCachedAsset,isAssetSaved } from './loading.js';
import { takePreloadedSkin } from './room-skin-preload.js';

const models=new Map(),pending=new Map(),references=new Map(),pinned=new Set();
const animations=new Map(),roomHands=new Set(),retries=new Map(),skinFallbacks=new Map();
async function skinAnimations(asset,options){
  let task=animations.get(asset.sha256);
  if(!task){
    task=(async()=>{
      const response=takePreloadedSkin(asset)||await fetchCachedAsset(new URL(asset.model,document.baseURI),{sha256:asset.sha256,bytes:asset.bytes,...options});
      if(!response.ok)throw new Error(`武器动作下载失败 (${response.status})`);
      return (await gameGLTFLoader(undefined,{signal:options.signal}).parseAsync(await response.arrayBuffer(),'')).animations;
    })();
    animations.set(asset.sha256,task);
    if(animations.size>6)animations.delete(animations.keys().next().value);
  }
  try{return await task;}catch(error){if(animations.get(asset.sha256)===task)animations.delete(asset.sha256);throw error;}
}
export function isSkinLocallyBundled(id){
  const skin=getSkin(id)||UTILITY_ASSETS[id];
  if(!skin)return false;
  const rt=getStaticRuntime();
  if(!rt)return false;
  const has=p=>rt.bundledAssetSet.has(p)||rt.bundledGzAssetSet.has(p)||rt.bundledZstAssetSet.has(p);
  return has(skin.model)&&(!skin.animation||has(skin.animation.model));
}
export function fallbackSkinCandidates(id,weaponId=null){
  const skin=getSkin(id);
  const weapon=weaponId||skin?.weapon||null;
  if(!weapon||UTILITY_ASSETS[id])return [];
  const raw=[];
  const push=cand=>{
    const resolved=getSkin(cand)?.id;
    if(resolved&&resolved!==skin?.id&&resolved!==id&&!raw.includes(resolved))raw.push(resolved);
  };
  if(STARTER_SKINS[weapon])push(STARTER_SKINS[weapon]);
  if(weapon==='knife'){push('default-ct-vanilla');push('default-t-vanilla');}
  if(DEFAULT_SKINS[weapon])push(DEFAULT_SKINS[weapon]);
  return raw.sort((a,b)=>{
    const score=x=>(models.has(x)?2:0)+(isSkinLocallyBundled(x)?1:0);
    return score(b)-score(a);
  });
}
export function resolveFallbackSkin(id,weaponId=null){
  const normalized=getSkin(id)?.id??id;
  const mapped=skinFallbacks.get(normalized);
  if(mapped&&models.has(mapped))return mapped;
  // A packaged starter needs no second network request while its GLB decodes.
  const weapon=weaponId||getSkin(normalized)?.weapon;
  if(STARTER_SKINS[weapon]===normalized&&isSkinLocallyBundled(normalized))return normalized;
  const candidates=fallbackSkinCandidates(normalized,weaponId);
  const ready=candidates.find(c=>models.has(c));
  if(ready)return ready;
  const bundled=candidates.find(c=>isSkinLocallyBundled(c));
  if(bundled)return bundled;
  return candidates[0]||STARTER_SKINS[weaponId]||DEFAULT_SKINS[weaponId]||null;
}
export function markSkinFailed(id,backoffMs=60000){
  const key=getSkin(id)?.id??id;
  if(key)retries.set(key,performance.now()+backoffMs);
}
export function isSkinBackedOff(id){
  const key=getSkin(id)?.id??id;
  return Boolean(key&&(retries.get(key)||0)>performance.now());
}
export function registerDefaultSkin(weapon,source){models.set(DEFAULT_SKINS[weapon],source);pinned.add(DEFAULT_SKINS[weapon]);}
export function loadedSkin(id){id=getSkin(id)?.id??id;const model=models.get(id);if(model){models.delete(id);models.set(id,model);}return model;}
export function retainSkin(id){id=getSkin(id)?.id??id;if(id)references.set(id,(references.get(id)||0)+1);}
export function releaseSkin(id){id=getSkin(id)?.id??id;if(id)references.set(id,Math.max(0,(references.get(id)||0)-1));trimSkins();}
function trimSkins(protect){
  const idle=[...models.keys()].filter(id=>id!==protect&&!pinned.has(id)&&!references.get(id));
  while(idle.length>6){const id=idle.shift(),model=models.get(id);models.delete(id);references.delete(id);
    const geometries=new Set(),materials=new Set(),textures=new Set(),skeletons=new Set();
    model?.scene.traverse(o=>{if(o.geometry)geometries.add(o.geometry);if(o.skeleton)skeletons.add(o.skeleton);for(const m of [].concat(o.material||[])){materials.add(m);for(const t of Object.values(m))if(t?.isTexture)textures.add(t);}});
    skeletons.forEach(s=>s.dispose());geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());textures.forEach(t=>{t.dispose();t.source?.data?.close?.();});
  }
}
export async function loadSkin(id,{onProgress,signal,timeoutMs=0,priority=false,streaming=false}={}){id=getSkin(id)?.id??id;
  if(models.has(id))return models.get(id);
  if(pending.has(id))return pending.get(id);
  const skin=getSkin(id)||UTILITY_ASSETS[id];if(!skin)throw new Error('未找到这款皮肤。');
  const task=(async()=>{
    const response=takePreloadedSkin(skin)||await fetchCachedAsset(new URL(skin.model,document.baseURI).href,{sha256:skin.sha256,bytes:skin.bytes,signal,onProgress,timeoutMs,priority,streaming});
    if(!response.ok)throw new Error(`皮肤下载失败 (${response.status})`);
    const buffer=await response.arrayBuffer();
    signal?.throwIfAborted();
    const clips=skin.animation?await skinAnimations(skin.animation,{signal,timeoutMs,priority,streaming}):null;
    const model=renderAsset(await gameGLTFLoader(undefined,{signal}).parseAsync(buffer,new URL('.',new URL(skin.model,document.baseURI)).href));
    if(clips)model.animations=clips;
    models.set(id,model);retries.delete(id);skinFallbacks.delete(id);trimSkins(id);return model;
  })();
  pending.set(id,task);
  try{return await task;}catch(error){signal?.throwIfAborted();throw error;}finally{pending.delete(id);}
}

function retainAndUploadRoomSkin(skinId,source,renderer){
  if(roomHands.has(skinId))return;
  retainSkin(skinId);roomHands.add(skinId);
  if(!renderer?.initTexture)return;
  const textures=new Set();
  source.scene.traverse(node=>{
    for(const material of [].concat(node.material||[])){
      for(const value of Object.values(material))if(value?.isTexture)textures.add(value);
    }
  });
  for(const texture of textures)renderer.initTexture(texture);
}
// Keep the visible sources alive until the first rendered snapshot has created
// its own actor/viewmodel references. Room changes and failures also release them.
export async function warmRoomSkin(id,signal,renderer,{fallbackToDefault=false,timeoutMs=0}={}){
  const normalized=getSkin(id)?.id??id;
  const skipPrimary=fallbackToDefault&&isSkinBackedOff(normalized)&&!models.has(normalized);
  if(!skipPrimary){
    try{
      const source=await loadSkin(normalized,{signal,timeoutMs});
      signal?.throwIfAborted();
      retainAndUploadRoomSkin(normalized,source,renderer);
      return {id:normalized,requestedId:normalized,fallback:false};
    }catch(error){
      if(signal?.aborted||!fallbackToDefault)throw error;
      markSkinFailed(normalized);
    }
  }
  for(const fbId of fallbackSkinCandidates(normalized)){
    try{
      const fbSource=await loadSkin(fbId,{signal,timeoutMs});
      signal?.throwIfAborted();
      retainAndUploadRoomSkin(fbId,fbSource,renderer);
      skinFallbacks.set(normalized,fbId);
      return {id:fbId,requestedId:normalized,fallback:true};
    }catch(fbError){
      if(signal?.aborted)throw fbError;
      markSkinFailed(fbId);
    }
  }
  return {id:null,requestedId:normalized,fallback:true,skipped:true};
}
export function releaseRoomHands(){
  for(const id of roomHands)releaseSkin(id);
  roomHands.clear();
}
export async function skinSaved(skin){
  if(isSkinLocallyBundled(skin.id))return true;
  return await isAssetSaved(skin.sha256,skin.bytes,skin.model)&&(!skin.animation||await isAssetSaved(skin.animation.sha256,skin.animation.bytes,skin.animation.model));
}
export async function downloadSkin(skin,options={}){
  for(const item of [skin,...(skin.animation?[skin.animation]:[])])await fetchCachedAsset(new URL(item.model,document.baseURI),{...options,sha256:item.sha256,bytes:item.bytes});
  return skinSaved(skin);
}

// Remote players fetch only the cosmetic on their currently equipped weapon.
// Failures keep the already loaded default and retry after a bounded delay.
let backgroundLoad=false;
export function requestSkin(id,{priority=false}={}){id=getSkin(id)?.id??id;
  if(!(getSkin(id)||UTILITY_ASSETS[id])||models.has(id)||pending.has(id)||(retries.get(id)||0)>performance.now())return;
  if(priority){
    loadSkin(id,{timeoutMs:8000,priority,streaming:true}).catch(error=>{if(error.name!=='AbortError')markSkinFailed(id,30000);});
    return;
  }
  if(backgroundLoad)return;
  backgroundLoad=true;
  loadSkin(id,{timeoutMs:8000,priority,streaming:true}).catch(error=>{if(error.name!=='AbortError')markSkinFailed(id,30000);}).finally(()=>{backgroundLoad=false;});
}

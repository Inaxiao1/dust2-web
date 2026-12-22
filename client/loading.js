import {getCacheStorage} from './cache-storage.js';
import {bundled,bundledEntry,bundledManifest,remoteAsset} from './bundled-assets.js';
import {cutoutImagePaths,flatMatchManifest} from './flat-map-materials.js';
import {assetManifestName} from './device-profile.js';
import { DefaultLoadingManager } from 'three';
import {clientAssetManifest} from './private-game-config.js';
import {createDownloadQueue} from './download-queue.js';
import {assetDownloadURL,fetchAssetDownload,getDownloadOrigin,initDownloadOrigin} from './download-origin.js';
import {publicPoolAssetCacheBase,toyAppRootPathname} from '../shared/public-map-paths.js';
import {getStaticRuntime,getBundledAssetMeta,getCdnGunMeta,maybeGunzipResponse} from '../shared/static-runtime.js';
import {sha256Hex} from '../shared/sha256.js';
const caches=getCacheStorage();
const blobs=new Map(),inflight=new Map(),recentAccess=new Map(),rawManifestIndex=new Map();
let manifestMemory=null,manifestChecked=false,persistRequested=false,orphanPruneStarted=false,budgetTrimRunning=false;
const MAPS_CACHE_NAME='dust2-maps-v1';
const CACHE_SOFT_CAP_BYTES=260*1024*1024; // 260 MiB soft budget before proactive LRU trim
const MAX_CONCURRENT_NET_DOWNLOADS=3;
const CACHE_READ_WORKERS=8;
const acquireNetSlot=createDownloadQueue(MAX_CONCURRENT_NET_DOWNLOADS);
let background=new AbortController();
const cdn={waiting:0,active:0,completed:0,failed:0,timedOut:0,canceled:0,maxWaitMs:0};
export const downloadMetrics=()=>({...cdn});
export function cancelBackgroundDownloads(){
  background.abort();
  background=new AbortController();
}
function requestPersistentStorage(){
  if(persistRequested)return;
  persistRequested=true;
  try{globalThis.navigator?.storage?.persist?.().catch?.(()=>{});}catch{}
}
const base=()=>new URL('.',document.baseURI),absolute=value=>new URL(value,document.baseURI);
const canonical=value=>{const u=absolute(value);return u.origin+u.pathname;};
const cacheBase=()=>publicPoolAssetCacheBase(document.baseURI,{installed:bundled||!!globalThis.__DUST2_PORTABLE__});
const cacheNames=()=>({assets:`dust2-assets-v1:${cacheBase().pathname}`,meta:`dust2-meta-v1:${cacheBase().pathname}`});
const privateMapCacheName=()=>globalThis.__DUST2_PRIVATE_MAP__?.renderUrl?'dust2-private-transport-v1:'+new URL('../../',globalThis.__DUST2_PRIVATE_MAP__.renderUrl).pathname:null;
const normalizedAssetURL=value=>{
  const u=absolute(value);u.hash='';
  const b=base(),cb=cacheBase();
  if(cb.href!==b.href&&u.origin===b.origin&&u.pathname.startsWith(b.pathname)){
    const mapped=new URL(u.pathname.slice(b.pathname.length),cb);
    mapped.search=u.search;
    return mapped;
  }
  return u;
};
const hashKey=hash=>new URL(`__asset_cache__/sha256/${hash}`,cacheBase()).href;
const indexKey=url=>new URL(`__asset_cache__/url/${encodeURIComponent(normalizedAssetURL(url).href)}`,cacheBase()).href;
const manifestURL=()=>new URL('assets/'+assetManifestName(),base()).href;
const manifestCacheKey=()=>normalizedAssetURL(manifestURL()).href;
const check=signal=>{if(signal?.aborted)throw signal.reason||new DOMException('已取消','AbortError');};
const digest=data=>sha256Hex(data);
const changed=()=>{if(typeof window!=='undefined'&&typeof CustomEvent!=='undefined')window.dispatchEvent(new CustomEvent('dust2-cache-change'));};
async function pruneOrphanedToyCaches(){
  if(orphanPruneStarted||!caches?.keys)return;
  orphanPruneStarted=true;
  try{
    const toyRoot=toyAppRootPathname(base().pathname);
    if(!toyRoot||cacheBase().pathname!==toyRoot)return;
    const active=cacheNames();
    const allNames=await caches.keys();
    const stale=allNames.filter(name=>{
      if(name===active.assets||name===active.meta)return false;
      for(const prefix of ['dust2-assets-v1:','dust2-meta-v1:']){
        if(name.startsWith(prefix+toyRoot)&&name.length>(prefix+toyRoot).length)return true;
      }
      return false;
    });
    if(stale.length)await Promise.all(stale.map(name=>caches.delete(name).catch(()=>false)));
  }catch{}
}
async function evictLruEntries(targetFreeBytes,protectKeys=new Set(),{includeBase=false}={}){
  if(!caches)return 0;
  let freed=0;
  const active=cacheNames();
  const candidates=[];
  const collect=async(storeName,tierBias)=>{
    try{
      const store=await caches.open(storeName);
      if(!store?.keys||!store?.delete)return;
      const keys=await store.keys();
      for(const req of keys){
        const url=typeof req==='string'?req:req.url;
        if(protectKeys.has(url))continue;
        const res=await store.match(req).catch(()=>null);
        if(!res)continue;
        const bytes=Number(res.headers.get('x-dust2-bytes')||res.headers.get('content-length'))||0;
        const headerTime=Number(res.headers.get('x-dust2-atime'))||0;
        const atime=Math.max(headerTime,recentAccess.get(url)||0);
        const tier=res.headers.get('x-dust2-tier')||(tierBias==='map'?'map':'optional');
        if(tier==='base'&&!includeBase)continue;
        // Evict optional skins/textured assets & old maps first; protect core base assets unless explicitly allowed.
        const priority=tier==='base'?2:(tier==='map'?1:0);
        candidates.push({store,req,url,bytes,atime,priority});
      }
    }catch{}
  };
  await collect(active.assets,'asset');
  await collect(MAPS_CACHE_NAME,'map');
  candidates.sort((a,b)=>(a.priority-b.priority)||(a.atime-b.atime)||(b.bytes-a.bytes));
  for(const item of candidates){
    if(freed>=targetFreeBytes)break;
    try{
      const deleted=await item.store.delete(item.req);
      if(deleted){
        freed+=Math.max(item.bytes,1024);
        recentAccess.delete(item.url);
      }
    }catch{}
  }
  return freed;
}
async function enforceCacheBudget(protectKeys=new Set()){
  if(budgetTrimRunning||!caches)return;
  budgetTrimRunning=true;
  try{
    let cap=CACHE_SOFT_CAP_BYTES;
    try{
      const est=await globalThis.navigator?.storage?.estimate?.();
      if(est?.quota&&Number.isFinite(est.quota)&&est.quota>0){
        cap=Math.min(cap,Math.max(64*1024*1024,Math.floor(est.quota*0.65)));
      }
    }catch{}
    const active=cacheNames();
    let totalBytes=0;
    for(const name of [active.assets,MAPS_CACHE_NAME]){
      try{
        const store=await caches.open(name);
        for(const req of await store.keys()){
          const res=await store.match(req).catch(()=>null);
          totalBytes+=Number(res?.headers.get('x-dust2-bytes')||res?.headers.get('content-length'))||0;
        }
      }catch{}
    }
    if(totalBytes>cap){
      await evictLruEntries(totalBytes-Math.floor(cap*0.8),protectKeys);
    }
  }catch{}finally{budgetTrimRunning=false;}
}
async function ensureDownloadOrigin(signal){
  check(signal);const configured=getDownloadOrigin();if(configured)return configured;
  const render=globalThis.__DUST2_PRIVATE_MAP__?.renderUrl;
  const installed=bundled&&base().origin==='https://cs2.duskrain.cn'&&base().pathname.startsWith('/__installed__/');
  const configURL=render?new URL('../../../download-config.json',render):new URL(installed?'/download-config.json':'download-config.json',base());
  return initDownloadOrigin({configURL,pageURL:document.baseURI,signal});
}
async function stores(){try{if(!caches)return null;const n=cacheNames();const result={assets:await caches.open(n.assets),meta:await caches.open(n.meta)};void pruneOrphanedToyCaches();return result;}catch{return null;}}
export function assetURL(value){return blobs.get(canonical(value))||value;}
export function releaseDownloads(){for(const b of blobs.values())URL.revokeObjectURL(b);blobs.clear();}
export function useDownloadedAssets(manager=DefaultLoadingManager){manager.setURLModifier(assetURL);}
export async function isAssetSaved(sha256,bytes,assetPath=null){
  const rel=typeof assetPath==='string'?assetPath.replace(/^\/+/,''):'';
  const opt=rel?getBundledAssetMeta(rel)||getCdnGunMeta(rel):null;
  const expectedSha=(opt?.sha256||sha256||'').toLowerCase();
  const expectedBytes=opt?opt.bytes:bytes;
  if(bundled&&(await bundledManifest()).files.some(f=>f.sha256===sha256&&f.bytes===bytes))return true;
  const cache=await stores();
  if(!cache||!expectedSha)return false;
  const hit=await cache.assets.match(hashKey(expectedSha));
  if(hit&&Number(hit.headers.get('x-dust2-bytes'))===expectedBytes)return true;
  if(opt&&sha256&&sha256.toLowerCase()!==expectedSha){
    const origHit=await cache.assets.match(hashKey(sha256.toLowerCase()));
    if(origHit&&Number(origHit.headers.get('x-dust2-bytes'))===bytes)return true;
  }
  return false;
}

// Inventory badges scan keys once. Open responses only for catalog hashes
// actually present, using the same byte-count check as individual equips.
export async function savedCatalogAssets(resources, signal){
  const expected=new Map(resources.map(item=>[item.sha256,item.bytes]));
  const saved=new Set(),aliases=new Map();
  const rt=getStaticRuntime();
  if(rt){
    for(const item of resources){
      const rel=typeof item?.model==='string'?item.model.replace(/^\/+/,''):(typeof item?.path==='string'?item.path.replace(/^\/+/,''):'');
      if(rel&&(rt.bundledAssetSet.has(rel)||rt.bundledGzAssetSet.has(rel)||rt.bundledZstAssetSet.has(rel))){
        saved.add(item.sha256);
      }else{
        const variant=getCdnGunMeta(rel);
        if(variant){
          aliases.set(variant.sha256,item.sha256);
          expected.set(variant.sha256,variant.bytes);
        }
      }
    }
  }
  if(bundled){
    for(const file of (await bundledManifest()).files)
      if(expected.get(file.sha256)===file.bytes)saved.add(file.sha256);
  }
  if(!caches||signal?.aborted)return saved;
  let cache,keys;
  try{
    cache=await caches.open(cacheNames().assets);
    keys=await cache.keys();
  }catch{return saved;}
  const prefix=hashKey('');
  const candidates=keys.filter(key=>{
    if(!key.url.startsWith(prefix))return false;
    const hash=key.url.slice(prefix.length);
    return expected.has(hash)&&!saved.has(hash);
  }).values();
  const checkNext=async()=>{
    for(const key of candidates){
      if(signal?.aborted)return;
      const hash=key.url.slice(prefix.length);
      const hit=await cache.match(key).catch(()=>null);
      if(hit&&Number(hit.headers.get('x-dust2-bytes'))===expected.get(hash))saved.add(aliases.get(hash)||hash);
    }
  };
  await Promise.all(Array.from({length:4},checkNext));
  return saved;
}

/** SHA-keyed immutable assets. Without a supplied hash, the computed SHA is
 * indexed by URL; use sha256 or a versioned URL when optional content changes.
 * onProgress receives {loaded,total,fromCache,cached}, in decoded bytes. */
function pendingResult(promise,signal){
  if(!signal)return promise;
  return new Promise((resolve,reject)=>{const abort=()=>reject(signal.reason||new DOMException('已取消','AbortError'));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
}
function createTimedSignal(parentSignal,timeoutMs,streaming=false){
  if(!(timeoutMs>0))return {signal:parentSignal,reset:()=>{},cleanup:()=>{},isTimedOut:()=>false};
  const controller=new AbortController();
  let timedOut=false,idleTimer=null,maxTimer=null;
  const makeTimeoutError=()=>{
    const err=new Error('资源下载超时，请重试');
    err.name='TimeoutError';
    err.code='ASSET_TIMEOUT';
    return err;
  };
  const onParentAbort=()=>controller.abort(parentSignal.reason||new DOMException('已取消','AbortError'));
  const onTimeout=()=>{
    if(controller.signal.aborted)return;
    timedOut=true;
    controller.abort(makeTimeoutError());
  };
  const reset=()=>{
    if(idleTimer)clearTimeout(idleTimer);
    idleTimer=setTimeout(onTimeout,timeoutMs);
  };
  const cleanup=()=>{
    if(idleTimer){clearTimeout(idleTimer);idleTimer=null;}
    if(maxTimer){clearTimeout(maxTimer);maxTimer=null;}
    parentSignal?.removeEventListener('abort',onParentAbort);
  };
  if(parentSignal?.aborted)onParentAbort();
  else{
    parentSignal?.addEventListener('abort',onParentAbort,{once:true});
    reset();
    // A visible in-match weapon already has a playable fallback. Allow a slow
    // transfer to finish while bytes keep arriving, with the same idle limit.
    maxTimer=setTimeout(onTimeout,streaming?45000:Math.max(Math.round(timeoutMs*2.5),18000));
  }
  return {signal:controller.signal,reset,cleanup,isTimedOut:()=>timedOut};
}
// Old mirrors may have only the original model. Avoid re-probing the same
// missing object during a match. Never double the load on timeout or 429.
const missingVariants=new Set();
class UnusableAsset extends Error {}
export async function fetchCachedAsset(value,options={}){
  check(options.signal);
  const url=absolute(value),prefix=new URL('assets/',base());
  if(url.origin===prefix.origin&&url.pathname.startsWith(prefix.pathname)){
    const variant=getCdnGunMeta('assets/'+url.pathname.slice(prefix.pathname.length));
    if(variant&&!missingVariants.has(variant.sha256)){
      // Players upgrading from a release that stored the original can use
      // that verified copy offline, without fetching an alternate encoding.
      if(options.sha256&&/^[a-f\d]{64}$/i.test(options.sha256)){
        const original=await cachedByHash(await stores(),options.sha256.toLowerCase(),options);
        if(original)return original;
      }
      const target=new URL('assets/optimized/'+variant.sha256+'.zst.glb',base());
      let response;
      try{
        response=await fetchStoredAsset(target,{...options,...variant});
      }catch(error){
        check(options.signal);
        if(!(error instanceof UnusableAsset))throw error;
      }
      if(response){
        try{return await maybeGunzipResponse(response);}
        catch{check(options.signal);}
      }
      missingVariants.add(variant.sha256);
    }
  }
  return fetchStoredAsset(value,options);
}
async function fetchStoredAsset(value,options){
  check(options.signal);const installed=await bundledEntry(value);
  if(installed&&(!options.sha256||options.sha256===installed.sha256)&&(!options.bytes||options.bytes===installed.bytes)){
    const response=await fetch(absolute(value),{signal:options.signal});if(!response.ok)throw Error('本地资源损坏，请重新安装客户端。');
    options.onProgress?.({loaded:installed.bytes,total:installed.bytes,fromCache:true,cached:true});return response;
  }
  const settings={...options};
  if(!settings.sha256){
    const manifest=manifestChecked?manifestMemory:await loadManifest({signal:settings.signal}).catch(error=>{check(settings.signal);return null;});
    const file=manifest?.files.find(f=>canonical(f.path)===canonical(value))||rawManifestIndex.get(normalizedAssetURL(value).pathname);
    if(file){settings.sha256=file.sha256;settings.bytes??=file.bytes;}
  }
  {
    const u=absolute(value),prefix=new URL('assets/',base());
    if(u.origin===base().origin&&u.pathname.startsWith(prefix.pathname)){
      const optMeta=getBundledAssetMeta('assets/'+u.pathname.slice(prefix.pathname.length));
      if(optMeta){settings.bytes=optMeta.bytes;settings.sha256=optMeta.sha256;}
    }
  }
  const key=canonical(value),existing=inflight.get(key);
  if(existing){
    const waitTimed=createTimedSignal(settings.signal,settings.timeoutMs);
    try{const response=await pendingResult(existing,waitTimed.signal);check(settings.signal);
      if((!settings.sha256||response.headers.get('x-dust2-sha256')===settings.sha256.toLowerCase())&&(!Number.isFinite(settings.bytes)||Number(response.headers.get('x-dust2-bytes'))===settings.bytes)){
        const n=Number(response.headers.get('x-dust2-bytes'));settings.onProgress?.({loaded:n,total:n,fromCache:true,cached:true});return response.clone();}}
    catch(error){check(settings.signal);if(waitTimed.isTimedOut())throw error;}
    finally{waitTimed.cleanup();}
  }
  const promise=readCachedAsset(value,settings);inflight.set(key,promise);
  try{return(await promise).clone();}finally{if(inflight.get(key)===promise)inflight.delete(key);}
}
async function cachedByHash(cache,hash,{bytes,signal,onProgress}){
  if(!cache||!hash)return null;
  const key=hashKey(hash),hit=await cache.assets.match(key);
  const length=Number(hit?.headers.get('x-dust2-bytes'));
  if(!hit||(Number.isFinite(bytes)&&length!==bytes))return null;
  recentAccess.set(key,Date.now());
  check(signal);
  onProgress?.({loaded:length,total:length,fromCache:true,cached:true});
  return hit;
}
async function readCachedAsset(value,{sha256,bytes,signal,onProgress,timeoutMs,tier='optional',priority=false,streaming=false}={}){
  const sessionSignal=background.signal;
  check(signal);const url=absolute(value);url.hash='';
  if(sha256&&!/^[a-f\d]{64}$/i.test(sha256))throw new Error('无效的资源 SHA-256');
  sha256=sha256?.toLowerCase();if(sha256)url.searchParams.set('v',sha256.slice(0,12));
  const cache=await stores();let expected=sha256;
  if(!expected&&cache){const hit=await cache.meta.match(indexKey(url));if(hit)expected=(await hit.json()).sha256;}
  const cached=await cachedByHash(cache,expected,{bytes,signal,onProgress});
  if(cached)return cached;
  await ensureDownloadOrigin(signal);
  const external=tier==='optional' && assetDownloadURL(url).origin!==url.origin;
  if(external&&!signal)signal=sessionSignal;
  const queuedAt=performance.now();
  if(external)cdn.waiting++;
  let release;
  try{release=await acquireNetSlot(signal,external,priority);}
  catch(error){if(external)cdn.canceled++;throw error;}
  finally{if(external)cdn.waiting--;}
  if(external){
    cdn.active++;
    cdn.maxWaitMs=Math.max(cdn.maxWaitMs,Math.round(performance.now()-queuedAt));
  }
  const timed=createTimedSignal(signal,timeoutMs || (external?8000:0),external&&streaming);
  const activeSignal=timed.signal;
  try{
    const response=await fetchAssetDownload(url,{pageURL:document.baseURI,signal:activeSignal,cache:sha256?'force-cache':'default',fetcher:(target,request)=>fetch(remoteAsset(target),request)});
    timed.reset();
    if(!response.ok||response.type==='opaque'){
      const Failure=response.status===404||response.status===410?UnusableAsset:Error;
      throw new Failure(`资源下载失败 (${response.status})：${url.pathname.split('/').pop()}`);
    }
    if(response.headers.get('content-type')?.includes('text/html')&&!url.pathname.endsWith('.html'))throw new UnusableAsset(`资源地址返回了网页：${url.pathname.split('/').pop()}`);
    const chunks=[];let received=0;const reader=response.body?.getReader();
    try{if(reader){while(true){check(activeSignal);const {done,value}=await reader.read();if(done)break;timed.reset();chunks.push(value);received+=value.byteLength;onProgress?.({loaded:received,total:bytes||received,fromCache:false,cached:false});}}
      else{const value=new Uint8Array(await response.arrayBuffer());timed.reset();chunks.push(value);received=value.byteLength;}}
    catch(error){await reader?.cancel(error).catch(()=>{});throw error;}
    check(activeSignal);if(Number.isFinite(bytes)&&received!==bytes)throw new UnusableAsset(`资源不完整：${url.pathname.split('/').pop()}，请重试`);
    const rawBlob=new Blob(chunks);
    const rawBuf=await rawBlob.arrayBuffer();
    const head=new Uint8Array(rawBuf,0,Math.min(12,rawBuf.byteLength));
    const isMp4Audio=head.length>=8&&head[4]===0x66&&head[5]===0x74&&head[6]===0x79&&head[7]===0x70;
    const contentType=isMp4Audio?'audio/mp4':(response.headers.get('content-type')||'application/octet-stream');
    const blob=new Blob([rawBuf],{type:contentType}),actual=await digest(rawBuf);
    check(activeSignal);if(sha256&&actual!==sha256)throw new UnusableAsset(`资源校验失败：${url.pathname.split('/').pop()}，请重试`);
    const nowTs=Date.now();
    const headers=new Headers(response.headers);headers.delete('content-encoding');headers.delete('transfer-encoding');headers.set('content-length',String(received));if(isMp4Audio)headers.set('content-type','audio/mp4');
    headers.set('x-dust2-sha256',actual);headers.set('x-dust2-bytes',String(received));headers.set('x-dust2-asset-url',normalizedAssetURL(url).href);
    headers.set('x-dust2-atime',String(nowTs));headers.set('x-dust2-tier',tier);
    const result=new Response(blob,{status:200,headers});let cached=false;
    if(cache){
      const assetKey=hashKey(actual),metaKey=indexKey(url);
      const writePair=async()=>{
        await cache.assets.put(assetKey,result.clone());
        await cache.meta.put(metaKey,new Response(JSON.stringify({sha256:actual,bytes:received}),{headers:{'content-type':'application/json'}}));
      };
      try{
        await writePair();
        cached=true;
      }catch(error){
        try{
          const freed=await evictLruEntries(Math.max(received*2,16*1024*1024),new Set([assetKey]),{includeBase:tier==='base'});
          if(freed>0){await writePair();cached=true;}
        }catch{}
        if(!cached)console.warn('资源已加载，但浏览器未保存持久缓存：',error.name||error.message);
      }
      if(cached){
        recentAccess.set(assetKey,nowTs);
        requestPersistentStorage();
        changed();
        if(received>=256*1024)void enforceCacheBudget(new Set([assetKey]));
      }
    }
    check(signal);onProgress?.({loaded:received,total:bytes||received,fromCache:false,cached});
    if(external)cdn.completed++;
    return result;
  }catch(error){
    if(external){
      if(signal?.aborted)cdn.canceled++;
      else if(timed.isTimedOut())cdn.timedOut++;
      else cdn.failed++;
    }
    check(signal);
    if(timed.isTimedOut()){
      const err=new Error(`资源下载超时：${url.pathname.split('/').pop()}`);
      err.name='TimeoutError';
      err.code='ASSET_TIMEOUT';
      throw err;
    }
    throw error;
  }finally{if(external)cdn.active--;timed.cleanup();release();}
}

function indexRawManifest(manifest){
  if(!Array.isArray(manifest?.files))return;
  for(const f of manifest.files){
    if(typeof f?.path==='string'&&typeof f?.sha256==='string'){
      rawManifestIndex.set(normalizedAssetURL(f.path).pathname,{sha256:f.sha256.toLowerCase(),bytes:f.bytes});
    }
  }
}

async function loadManifest({signal,refresh=true}={}){
  check(signal);if(!refresh&&manifestMemory)return manifestMemory;const cache=await stores();
  const mKey=manifestCacheKey();
  if(!refresh&&cache){const hit=await cache.meta.match(mKey);if(hit){const raw=await hit.json();indexRawManifest(raw);manifestMemory=clientAssetManifest(raw,!!globalThis.__DUST2_PRIVATE_MAP__);return manifestMemory;}}
  try{if(!bundled)await ensureDownloadOrigin(signal);
    const manifestCacheMode=getStaticRuntime()?'force-cache':'no-cache';
    const response=bundled?await fetch(manifestURL(),{cache:'no-cache',signal}):await fetchAssetDownload(manifestURL(),{pageURL:document.baseURI,cache:manifestCacheMode,signal});if(!response.ok)throw new Error(`资源清单加载失败 (${response.status})`);
    const manifest=await response.clone().json();
    if(!Array.isArray(manifest.files)||!manifest.files.every(f=>typeof f.path==='string'&&Number.isSafeInteger(f.bytes)&&f.bytes>=0&&/^[a-f\d]{64}$/i.test(f.sha256)))throw new Error('资源清单格式错误');
    indexRawManifest(manifest);
    manifestMemory=clientAssetManifest(manifest,!!globalThis.__DUST2_PRIVATE_MAP__);manifestChecked=true;try{await cache?.meta.put(mKey,response.clone());}catch{}return manifestMemory;
  }catch(error){check(signal);const hit=await cache?.meta.match(mKey);if(hit){const raw=await hit.json();indexRawManifest(raw);manifestMemory=clientAssetManifest(raw,!!globalThis.__DUST2_PRIVATE_MAP__);manifestChecked=true;return manifestMemory;}throw error;}
}

async function matchManifest(manifest, flat, signal) {
  if (!flat) return manifest;
  const sceneFile = manifest.files.find(file => /\/dust2-(web|clear)\.gltf$/.test(file.path));
  if (!sceneFile) return flatMatchManifest(manifest);
  const response = await fetchCachedAsset(sceneFile.path, {...sceneFile, signal});
  return flatMatchManifest(manifest, cutoutImagePaths(await response.json(), sceneFile.path));
}

async function collectAssets({signal,onProgress,makeBlobs=false,flat=false}={}){
  if(makeBlobs)releaseDownloads();const controller=new AbortController(),parent=signal,abort=()=>controller.abort(parent?.reason);
  parent?.addEventListener('abort',abort,{once:true});if(parent?.aborted)abort();signal=controller.signal;let workers=[];
  try{const manifest=await matchManifest(await loadManifest({signal}),flat,signal),total=manifest.files.reduce((n,f)=>n+(getBundledAssetMeta(f.path)?.bytes??f.bytes),0);
    let next=0,complete=0,bytes=0,lastBytes=0,lastTime=performance.now(),rate=0,cachedFiles=0;
    const tick=current=>{const now=performance.now(),elapsed=(now-lastTime)/1000;if(elapsed>.35){rate=(bytes-lastBytes)/elapsed;lastTime=now;lastBytes=bytes;}onProgress?.({bytes,total,complete,count:manifest.files.length,rate,current,cachedFiles});};tick('准备地图资源');
    workers=Array.from({length:CACHE_READ_WORKERS},async()=>{while(next<manifest.files.length){check(signal);const file=manifest.files[next++],url=absolute(file.path);url.searchParams.set('v',file.sha256.slice(0,12));let seen=0,fromCache=false;
      const response=await fetchCachedAsset(url,{sha256:file.sha256,bytes:file.bytes,tier:'base',signal,onProgress:p=>{bytes+=p.loaded-seen;seen=p.loaded;fromCache=p.fromCache;tick(file.group);}});
      if(makeBlobs)blobs.set(canonical(url),URL.createObjectURL(await response.blob()));if(fromCache)cachedFiles++;complete++;tick(file.group);
    }});await Promise.all(workers);if(makeBlobs)useDownloadedAssets();return manifest;
  }catch(error){controller.abort();await Promise.allSettled(workers);if(makeBlobs)releaseDownloads();throw error;}
  finally{parent?.removeEventListener('abort',abort);}
}
export async function downloadAssets(options={}){
  if(bundled){const manifest=await matchManifest(await loadManifest({signal:options.signal}),options.flat,options.signal);const installed=await bundledManifest();const files=new Map(installed.files.map(f=>[f.path,f]));if(!manifest.files.every(f=>files.get(f.path)?.sha256===f.sha256))throw Error('基础资源不完整，请下载完整客户端。');options.onProgress?.({bytes:manifest.totalBytes,total:manifest.totalBytes,complete:manifest.files.length,count:manifest.files.length,rate:0,current:'读取已安装资源'});return manifest;}
  // A worker serves verified asset entries only in its own document directory.
  // The root worker deliberately passes /play/ through; those map pages need
  // Blob URLs so GLTF/texture readers reuse the bytes just fetched from CDN.
  let worker;
  if(!globalThis.__DUST2_PRIVATE_MAP__){
    try{worker=globalThis.navigator?.serviceWorker?.controller;}
    catch(error){if(error?.name!=='SecurityError')throw error;}
  }
  const controlled=!!worker?.scriptURL&&new URL('.',worker.scriptURL).href===base().href;
  return collectAssets({...options,makeBlobs:!controlled});
}
export async function saveBaseAssets(options={}){
  if(!await stores())throw new Error('此浏览器无法使用离线缓存，请使用 HTTPS 或本机地址');await collectAssets({...options,makeBlobs:false});
  const stats=await getAssetCacheStats();if(!stats.complete)throw new Error('浏览器存储空间不足或缓存未能保存，请释放空间后重试');return stats;
}
export async function getAssetCacheStats(){
  const cache=await stores(),manifest=await loadManifest({refresh:false}).catch(()=>null);
  const stats={supported:!!cache,bytes:0,count:0,baseBytes:0,baseCount:0,totalBytes:manifest?.files.reduce((n,f)=>n+(getBundledAssetMeta(f.path)?.bytes??f.bytes),0)||0,totalCount:manifest?.files.length||0,complete:false,persisted:false,usage:null,quota:null};
  if(cache){for(const key of await cache.assets.keys()){const r=await cache.assets.match(key);stats.bytes+=Number(r?.headers.get('x-dust2-bytes'))||0;stats.count++;}
    for(const file of manifest?.files||[]){
      const opt=getBundledAssetMeta(file.path);
      const expectedSha=(opt?.sha256||file.sha256).toLowerCase();
      const expectedBytes=opt?opt.bytes:file.bytes;
      let r=await cache.assets.match(hashKey(expectedSha));
      let matchedBytes=r&&Number(r.headers.get('x-dust2-bytes'))===expectedBytes?expectedBytes:0;
      if(!matchedBytes&&opt&&file.sha256.toLowerCase()!==expectedSha){
        r=await cache.assets.match(hashKey(file.sha256.toLowerCase()));
        if(r&&Number(r.headers.get('x-dust2-bytes'))===file.bytes)matchedBytes=file.bytes;
      }
      if(matchedBytes){stats.baseCount++;stats.baseBytes+=matchedBytes;}
    }
    stats.complete=stats.totalCount>0&&stats.baseCount===stats.totalCount;}
  const privateName=privateMapCacheName();stats.privateMapBytes=0;
  for(const mapStore of [privateName,MAPS_CACHE_NAME].filter(Boolean)){
    if(caches){try{const maps=await caches.open(mapStore);for(const key of await maps.keys()){const response=await maps.match(key),bytes=Number(response?.headers.get('x-dust2-bytes')||response?.headers.get('Content-Length'))||0;stats.privateMapBytes+=bytes;stats.bytes+=bytes;stats.count++;}}catch{}}
  }
  try{stats.persisted=await navigator.storage?.persisted?.()||false;const e=await navigator.storage?.estimate?.();stats.usage=e?.usage??null;stats.quota=e?.quota??null;}catch{}return stats;
}
export async function clearAssetCache(){const n=cacheNames(),privateName=privateMapCacheName();if(caches)await Promise.all([caches.delete(n.assets),caches.delete(n.meta),caches.delete(MAPS_CACHE_NAME),...(privateName?[caches.delete(privateName)]:[])]);manifestMemory=null;manifestChecked=false;rawManifestIndex.clear();recentAccess.clear();changed();return getAssetCacheStats();}

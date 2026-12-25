import { infectionMaps } from '../shared/match-modes.js';
import '../shared/compat-polyfill.js';
import {replaceRoomUrl} from './room-history.js';
import './style.css';
import {laddersForMap,PRIVATE_MOVEMENT_MODEL} from '../shared/ladder-movement.js';
import {configurePrivateMap} from '../shared/private-map-context.js';
import {privateConfig,routeSockets} from './private-game-config.js';
import {MIRAGE_JUMP_LINKS} from '../shared/private-map-jump-links.js';
import {sha256Hex} from '../shared/sha256.js';
import {initDownloadOrigin} from './download-origin.js';
import {hydrateHomeImages} from './image-asset-url.js';
import {privateMapDownloads,privateMapFetcher} from './private-map-download.js';
import {mountPortalRoom} from './portal-room.js';
import {consumeDirectoryJoin} from '../scripts/maps/mode-ui/room-directory.js';
import {getStaticRuntime,getGameServerOrigins,fetchGameApi,lobbyHref,parseMatchRoute,setDynamicCdnConfig,getEffectiveCdnBases} from '../shared/static-runtime.js';

// Single-lobby flow: /perf/ (or Toy ./) is the only lobby & armory/settings homepage.
// /perf/play/<map>/ (or Toy play.html?map=<map>) is strictly the match runtime.
const parsedMatchRoute=parseMatchRoute(location.href);
const directoryRoute=parsedMatchRoute?[null,parsedMatchRoute.quality?'quality/':'',parsedMatchRoute.mapId]:null;
const initialParams=new URLSearchParams(location.search);
const isOfflineMode=initialParams.get('offline')==='1';
const hasDirectMatchIntent=Boolean(initialParams.get('room')||initialParams.get('autostart')==='1'||isOfflineMode);
if(isOfflineMode)globalThis.__DUST2_OFFLINE_MODE__=true;
let redirectedToLobby=false;
if(!directoryRoute && getStaticRuntime()){
 redirectedToLobby=true;
 location.replace(lobbyHref());
}else if(directoryRoute){
 if(!hasDirectMatchIntent){
  redirectedToLobby=true;
  location.replace(lobbyHref('?map='+encodeURIComponent(directoryRoute[2])));
 }else{
  mountPortalRoom(directoryRoute[2],directoryRoute[1]?'quality':'performance');
  const menuEl=document.getElementById('menu');
  const loadingEl=document.getElementById('loading-screen');
  if(menuEl)menuEl.hidden=true;
  if(loadingEl)loadingEl.hidden=false;
  const loadLabel=document.getElementById('load-label');
  if(loadLabel)loadLabel.textContent=isOfflineMode?'正在初始化本地人机引擎与地图资源…':'正在进入战局并载入地图资源…';
 }
}

async function syncCdn(usedApiOrigin){
   // Dynamically sync live CDN bases from the active healthy game server (falls back to baked-in runtime-config.js).
   try{
    const dlRes=await fetch(new URL('/perf/download-config.json',usedApiOrigin).href,{cache:'no-store',signal:AbortSignal.timeout(2000)});
    if(dlRes.ok)setDynamicCdnConfig(await dlRes.json());
   }catch{}
}

async function configureMatch(){
 const rt=getStaticRuntime();
  const configQuery=new URLSearchParams();
  const hintNode=initialParams.get('node');
  const hintRoom=initialParams.get('room');
  if(hintNode&&/^[a-zA-Z0-9_-]{1,32}$/.test(hintNode))configQuery.set('node',hintNode);
  if(hintRoom&&/^[A-Za-z0-9]{4,12}$/.test(hintRoom))configQuery.set('room',hintRoom.toUpperCase());
  const configSuffix=configQuery.toString()?('?'+configQuery.toString()):'';
 if(Object.hasOwn(infectionMaps,parsedMatchRoute?.mapId)){
  if(isOfflineMode || initialParams.get('matchMode')!=='infection')throw Error('该地图仅支持生化联机');
  document.body.classList.add('infection','portal-room');
  document.getElementById('menu').hidden=true;
  const pulse=document.createElement('div');
  pulse.id='pulse';
  document.getElementById('game-canvas').after(pulse);
  const mapId=parsedMatchRoute.mapId;
  let origin=rt?.gameServerOrigin||location.origin, origins=[];
  if(rt){
   // Older gateways can still serve the match over the baked-in endpoints.
   try{
    const route=await fetchGameApi('/perf/play/'+mapId+'/private-map.json'+configSuffix,{cache:'no-store',timeoutMs:2500});
    origin=route.origin||origin;
    if(route.response.ok){
     const config=await route.response.json();
     if(config.mapId===mapId&&Array.isArray(config.wsOrigins)&&config.wsOrigins.length)origins=config.wsOrigins;
    }
   }catch{}
   await syncCdn(origin);
  }
  const base=rt?new URL('/perf/play/'+mapId+'/',origin):new URL(location.href);
  const endpoint=new URL('ws',base);
  endpoint.protocol=base.protocol==='https:'?'wss:':'ws:';
  // Transport tries the preferred list first and the base socket last.
  // Keep the API-selected node ahead of other baked-in gateways.
  const preferred=routeSockets(origins,endpoint,base,true);
  const candidates=preferred.length ? preferred :
    [endpoint.href,...routeSockets(getGameServerOrigins(),endpoint,base)];
  globalThis.__DUST2_PRIVATE_MAP__={mapId,id:mapId,mode:'infection',socketURL:endpoint.href,wsFallbackUrls:candidates};
  return;
 }
 const request=async url=>{const r=await fetch(url,{cache:'no-store'});if(!r.ok)throw Error('私有地图配置暂不可用 ('+r.status+')');return r.json();};
 let originalConfig,delivery;
 if(isOfflineMode&&parsedMatchRoute){
  const manifestUrl=rt?new URL(rt.offlineMapsPath||'./offline-maps.json',document.baseURI):new URL('/perf/offline-maps.json',location.href);
  const manifestRes=await fetch(manifestUrl,{cache:'default'});
  if(!manifestRes.ok)throw Error('本地人机地图清单暂不可用 ('+manifestRes.status+')');
  const manifestData=await manifestRes.json();
  const rawOfflineCfg=manifestData?.maps?.[parsedMatchRoute.mapId];
  if(!rawOfflineCfg)throw Error('该地图暂不支持本地人机模式');
  originalConfig=privateConfig(rawOfflineCfg,location.href,{apiOrigin:location.origin});
  delivery={schemaVersion:1,assetBaseURL:rt?.assetBaseURL||null,mapBaseURL:rt?.mapBaseURL||null,fallbackToGameServer:false};
 }else{
  let rawConfig,usedApiOrigin=rt?.gameServerOrigin||null;
  if(rt&&parsedMatchRoute){
   const apiPath='/perf/play/'+parsedMatchRoute.mapId+'/private-map.json'+configSuffix;
   const {response,origin}=await fetchGameApi(apiPath,{cache:'no-store',timeoutMs:4500});
   if(!response.ok)throw Error('私有地图配置暂不可用 ('+response.status+')');
   rawConfig=await response.json();
   usedApiOrigin=origin||usedApiOrigin;
   await syncCdn(usedApiOrigin);
  }else{
   rawConfig=await request(new URL('private-map.json'+configSuffix,location.href));
  }
  originalConfig=privateConfig(rawConfig,location.href,{apiOrigin:usedApiOrigin});
  delivery=await initDownloadOrigin({configURL:new URL('../../../download-config.json',originalConfig.renderUrl),pageURL:location.href});
 }
 hydrateHomeImages();
 const config=privateMapDownloads(originalConfig,delivery),mapFetch=privateMapFetcher(config);
 const jumpLinks=config.id==='de_mirage'?MIRAGE_JUMP_LINKS:[];
 const jumpDigest=await sha256Hex(JSON.stringify(jumpLinks));
 if(config.jumpLinksSha256!==jumpDigest)throw Error('私有地图跳点与服务器版本不同');
 const verifiedJSON=async(url,expected,label)=>{const r=await mapFetch(url,{cache:'no-store'});if(!r.ok)throw Error(label+'暂不可用');const bytes=await r.arrayBuffer();const hash=await sha256Hex(bytes);if(hash!==expected)throw Error(label+'与服务器版本不同');return JSON.parse(new TextDecoder().decode(bytes));};
 const navAuditPromise=isOfflineMode&&config.navAudit?.url?verifiedJSON(config.navAudit.url,config.navAudit.sha256,'导航校验数据').catch(()=>null):Promise.resolve(null);
 const [meta,nav,navAudit]=await Promise.all([verifiedJSON(config.metadataUrl,config.metadataSha256,'出生与包点信息'),verifiedJSON(config.navUrl,config.navigationSha256,'导航'),navAuditPromise]);
 if(meta.id!==config.id||meta.public!==false||meta.sourceSha256!==config.sourceSha256)throw Error('原始地图版本与服务器不一致');
 if(config.movementModel===PRIVATE_MOVEMENT_MODEL){
  const ladderHash=await sha256Hex(JSON.stringify(laddersForMap(meta)));
  if(ladderHash!==config.laddersSha256)throw Error('梯子数据与服务器版本不同');
 }
 const map=configurePrivateMap(meta,nav,config);
 if(isOfflineMode)globalThis.__DUST2_OFFLINE_MAP_DATA__={meta,nav,navAudit};
 // Resolve radars & covers from Toy-local static dir (or CDN mapBaseURL) so zero static bytes hit the game server!
 const radarBase=rt
  ? new URL('./radars/',document.baseURI)
  : delivery.mapBaseURL
    ? new URL('../radars/',delivery.mapBaseURL)
    : new URL('../../../radars/',config.renderUrl);
 const transforms=await fetch(new URL('transforms.json',radarBase),{cache:rt?'force-cache':'default'}).then(r=>{if(!r.ok)throw Error('地图雷达标定暂不可用 ('+r.status+')');return r.json();});
 const radar=transforms[map.id];if(!radar||![radar.pos_x,radar.pos_y,radar.scale].every(Number.isFinite))throw Error('地图雷达标定缺失');
 map.overview={...radar,size:1024,image:new URL(map.id+'.png',radarBase).href};
 map.version='CS2 private '+meta.sourceBuild+' / '+config.mapSignature.slice(0,12);
 map.labels=[...Object.entries(map.sites).map(([text,p])=>({...p,text})),...['CT','T'].map(team=>({...map.spawns[team][0],text:team+' SPAWN'}))];
 globalThis.__DUST2_PRIVATE_MAP__=config;
 document.body.classList.add('private-game');document.title=map.nameZh+' · 随时随地CS';
 for(const card of document.querySelectorAll('[data-map-id]')){const selected=card.dataset.mapId===map.id;card.classList.toggle('selected',selected);card.setAttribute('aria-pressed',String(selected));}
 for(const label of document.querySelectorAll('.selected-map-name'))label.textContent=map.name.toUpperCase();
 for(const el of document.querySelectorAll('.hero-copy h1,.loading-map-title h1'))el.textContent=map.name.toUpperCase();
 for(const el of document.querySelectorAll('.map-subtitle,.loading-location'))el.textContent=map.nameZh;
 const mapLabel=document.querySelector('.play-bar>span:nth-child(2)');if(mapLabel)mapLabel.textContent=map.name.toUpperCase()+' · '+map.nameZh;
 const region=document.querySelector('.match-heading .region');if(region)region.textContent=map.name.toUpperCase();
 const pauseHeading=document.querySelector('#pause-menu .eyebrow');if(pauseHeading)pauseHeading.textContent=map.name.toUpperCase()+' / IN MATCH';
 const boardHeading=document.querySelector('#scoreboard .board-heading h2');if(boardHeading){boardHeading.replaceChildren(document.createTextNode(map.name.toUpperCase()+' '));const label=document.createElement('small');label.textContent='战况';boardHeading.append(label);}
 for(const el of document.querySelectorAll('.map-emblem img,.loading-tactical img')){el.src=map.overview.image;el.alt=map.name+' 战术地图';}
 const banner=document.querySelector('.loading-map-title>p');if(banner)banner.textContent=isOfflineMode?map.nameZh+' · 离线人机练习（纯本地运行）':map.nameZh+' · 5v5 联网战术对战';
 const cover=rt
  ? new URL('./mode-previews/'+map.id+'-performance.webp',document.baseURI).href
  : delivery.mapBaseURL
    ? new URL('../mode-previews/'+map.id+'-performance.webp',delivery.mapBaseURL).href
    : new URL('../../../mode-previews/'+map.id+'-performance.webp',config.renderUrl).href;
 if(!directoryRoute&&!config.publicPool)document.documentElement.style.setProperty('--loading-map-cover',`url(${JSON.stringify(cover)})`);
 if(!directoryRoute){const style=document.createElement('style');style.textContent=`body.private-game .loading-image,body.private-game .menu-photo{background-image:url(${JSON.stringify(cover)})}body.private-game .map-showcase{background-image:none}
 body.private-game .private-map-switch{display:inline-flex;gap:12px;align-items:center;justify-content:center;min-height:40px;padding:9px 16px;border:1px solid #8e7950;background:#26332d;color:#f3d995;text-decoration:none;font-size:12px;white-space:nowrap;font-weight:650}
 body.private-game .play-bar>.private-map-switch{margin-left:auto}body.private-game .private-map-switch:hover{background:#35443a}body.private-game .private-map-switch:focus-visible{outline:2px solid #f3d995;outline-offset:3px}body.private-game .private-map-switch span{font-size:10px;font-weight:400;color:#cbd2bd}
 body.private-game .pause-map-switch{width:100%;min-height:42px;margin-top:5px}body.private-game .pause-actions{flex-wrap:wrap}
 @media(max-width:760px){body.private-game .private-map-switch{min-height:36px;padding:7px 11px;font-size:11px}body.private-game .play-bar>.private-map-switch span{display:none}body.private-game .play-bar{gap:12px;flex-wrap:wrap}body.private-game .play-bar>span:nth-child(2){max-width:42vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}}
 `;document.head.append(style);}
 const modeLibrary=config.flatOnly||config.graphicsMode==='quality';
 if(!directoryRoute)for(const back of document.querySelectorAll('[data-map-library]'))back.href=modeLibrary?lobbyHref():new URL('../../',location.href).href;
 if(modeLibrary){
  document.title=map.nameZh+' · 随时随地CS';
  const cards=document.querySelector('.home-map-grid');
  if(cards){const link=document.createElement('a');link.className='private-map-switch';link.href=lobbyHref();link.textContent='更换地图';cards.replaceChildren(link);}
  const promo=document.querySelector('.menu-profile span');if(promo)promo.textContent='ONLINE';
 }
}
async function bootstrap(){
 if(redirectedToLobby)return null;
 await configureMatch();
 return import('./main.js');
}
export const ready=bootstrap().then(async module=>{
 if(!module)return null;
 for(const button of document.querySelectorAll('[data-enable-after-map]'))button.disabled=false;
 if(directoryRoute){
  const isInfection=globalThis.__DUST2_PRIVATE_MAP__?.mode==='infection';
  const target=consumeDirectoryJoin(new URL(location.href),isInfection?()=>{}:replaceRoomUrl);
  if(target){
   await module.joinDirectoryRoom({...target,autoSwitch:true},true);
  }else{
   const currentUrl=new URL(location.href);
   const rawRoom=(currentUrl.searchParams.get('room')||'').replace(/[^A-Za-z0-9]/g,'').slice(0,12);
   const isAutostartCreate=currentUrl.searchParams.get('autostart')==='1'||isOfflineMode;
   if(rawRoom&&!isAutostartCreate){
    const requestedMode=currentUrl.searchParams.get('matchMode')||'defuse';
    await module.joinDirectoryRoom({code:rawRoom,mode:requestedMode,autoSwitch:false},true);
   }else{
    const requestedMode=currentUrl.searchParams.get('matchMode')||'defuse';
    const requestedBots=currentUrl.searchParams.get('bots');
    const requestedTeam=currentUrl.searchParams.get('team')||'auto';
    const requestedDifficulty=currentUrl.searchParams.get('difficulty')||null;
    const requestedWinTarget=currentUrl.searchParams.get('winTarget');
    if(globalThis.__DUST2_PRIVATE_MAP__?.mode!=='infection'){
     currentUrl.searchParams.delete('autostart');
     currentUrl.searchParams.delete('matchMode');
     currentUrl.searchParams.delete('bots');
     currentUrl.searchParams.delete('team');
     currentUrl.searchParams.delete('difficulty');
     currentUrl.searchParams.delete('winTarget');
     replaceRoomUrl(currentUrl);
    }
    await module.quickStartRoom({mode:requestedMode,bots:requestedBots,team:requestedTeam,difficulty:requestedDifficulty,winTarget:requestedWinTarget});
   }
  }
 }
 return module;
}).catch(error=>{
 console.error(error);
 if(directoryRoute){
  const loadingEl=document.getElementById('loading-screen');
  const errBox=document.getElementById('loading-error');
  const errText=document.getElementById('loading-error-text');
  const spinner=document.getElementById('loading-spinner');
  const backBtn=document.getElementById('back-load');
  const retryBtn=document.getElementById('retry-load');
  if(loadingEl)loadingEl.hidden=false;
  if(errBox)errBox.hidden=false;
  if(errText)errText.textContent='无法进入战局：'+error.message;
  if(spinner)spinner.hidden=true;
  if(retryBtn)retryBtn.onclick=()=>location.reload();
  if(backBtn){backBtn.textContent='返回大厅';backBtn.onclick=()=>location.assign(lobbyHref());}
 }else{
  const status=document.getElementById('menu-status');if(status)status.textContent='无法启动地图：'+error.message;
  for(const id of ['start-button','join-button']){const button=document.getElementById(id);if(button)button.disabled=true;}
 }
 throw error;
});
// Private HTML uses this module directly; keep its rejection handled as well.
ready.catch(()=>{});

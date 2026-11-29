import {isPerformanceMap} from './performance-map-pool.js';
import {MAP} from './map-data.js';

export function normalizePrivateSpawnYaw(yaw, convention) {
 if(!Number.isFinite(yaw))return 0;
 // schemaVersion 1 compiled map.json stored yaw = -radians(sourceYaw) - PI/2,
 // mirroring Z relative to Three.js/physics forward (-sin(yaw), -cos(yaw)).
 // Exact recovery of Source forward (cos a, -sin a): yaw = a - PI/2 = -storedYaw - PI.
 const corrected=convention==='three'?yaw:-yaw-Math.PI;
 return Math.atan2(Math.sin(corrected),Math.cos(corrected));
}

function zoneExitWaypoints(navHull0, center, targetNavIds, minDist = 14) {
 if(!navHull0?.length||!targetNavIds?.length)return [];
 const byId=new Map();
 let start=null,bestD=Infinity;
 for(const n of navHull0){
  byId.set(n.id,n);
  const d=Math.hypot(n.x-center.x,n.z-center.z)+Math.abs((n.y||0)-(center.y||0))*2;
  if(d<bestD){bestD=d;start=n;}
 }
 if(!start)return [];
 const exits=[];
 for(const targetId of targetNavIds){
  if(!byId.has(targetId))continue;
  const prev=new Map([[start.id,null]]);
  const queue=[start.id];
  let qi=0,found=false;
  while(qi<queue.length){
   const cur=queue[qi++];
   if(cur===targetId){found=true;break;}
   const node=byId.get(cur);
   for(const nb of node?.neighbors||[]){
    if(!prev.has(nb)&&byId.has(nb)){prev.set(nb,cur);queue.push(nb);}
   }
  }
  if(!found)continue;
  const path=[];
  for(let c=targetId;c!==null;c=prev.get(c))path.push(byId.get(c));
  path.reverse();
  const wp=path.find(n=>Math.hypot(n.x-center.x,n.z-center.z)>=minDist)||path[path.length-1];
  if(!wp)continue;
  const dx=wp.x-center.x,dz=wp.z-center.z,len=Math.hypot(dx,dz);
  if(len>1e-3)exits.push({x:dx/len,z:dz/len,wp,steps:path.length});
 }
 return exits;
}

export function normalizePrivateSpawns(spawns, convention) {
 const fix=list=>list.map(s=>({...s,yaw:normalizePrivateSpawnYaw(s.yaw,convention)}));
 return {CT:fix(spawns.CT),T:fix(spawns.T)};
}

/**
 * After physics BVH is initialized, redirect any CS2 buy-circle spawn whose
 * authored yaw faces backwards away from all map exits (>78 deg away, e.g.
 * Vertigo CT roof edge or Dust2 CT back crate/fence) or into a close wall
 * (<3 m), choosing the clearest walkable exit ray verified against real collision.
 */
export function refinePrivateSpawnsWithPhysics(map, {raycast,floor}={}) {
 if(!map?.private||!map.spawns?.CT?.length||!map.spawns?.T?.length||!map.nav?.length||!map.sites?.A||!map.sites?.B||!raycast)return;
 const targetNavIds=[map.sites.A?.navId,map.sites.B?.navId].filter(Number.isFinite);
 if(!targetNavIds.length)return;
 for(const team of ['CT','T']){
  const list=map.spawns[team];
  const center=list.reduce((a,s)=>({x:a.x+s.x/list.length,y:a.y+(s.y||0)/list.length,z:a.z+s.z/list.length}),{x:0,y:0,z:0});
  const exits=zoneExitWaypoints(map.nav,center,targetNavIds,14);
  if(!exits.length)continue;
  const sameWay=exits.length>=2&&(exits[0].x*exits[1].x+exits[0].z*exits[1].z)>0.1;
  for(const s of list){
   const fx=-Math.sin(s.yaw),fz=-Math.cos(s.yaw);
   const fy=floor?floor(s.x,s.z,s.y+1.5,5):null;
   const eye={x:s.x,y:(fy??s.y)+1.55,z:s.z};
   const curClear=raycast(eye,{x:fx,y:0,z:fz},40)??40;
   const maxDot=Math.max(...exits.map(e=>fx*e.x+fz*e.z));
   if(maxDot>=0.20&&curClear>=3.0)continue;
   const candidates=[];
   if(sameWay){
    const bx=exits[0].x+exits[1].x,bz=exits[0].z+exits[1].z;
    if(Math.hypot(bx,bz)>1e-3)candidates.push(Math.atan2(-bx,-bz));
    const mx=(exits[0].wp.x+exits[1].wp.x)*0.5-s.x,mz=(exits[0].wp.z+exits[1].wp.z)*0.5-s.z;
    if(Math.hypot(mx,mz)>1e-3)candidates.push(Math.atan2(-mx,-mz));
   }
   for(const e of exits){
    candidates.push(Math.atan2(-e.x,-e.z));
    const dx=e.wp.x-s.x,dz=e.wp.z-s.z;
    if(Math.hypot(dx,dz)>1e-3)candidates.push(Math.atan2(-dx,-dz));
   }
   // Also probe ±20°/±40°/±60° around each exit to skirt nearby spawn pillars/alcoves cleanly.
   const baseCount=candidates.length;
   for(let i=0;i<baseCount;i++){
    for(const off of [0.35,-0.35,0.70,-0.70,1.05,-1.05])candidates.push(candidates[i]+off);
   }
   let bestYaw=s.yaw,bestScore=-Infinity;
   for(const raw of candidates){
    const cy=Math.atan2(Math.sin(raw),Math.cos(raw));
    const cx=-Math.sin(cy),cz=-Math.cos(cy);
    const cDot=Math.max(...exits.map(e=>cx*e.x+cz*e.z));
    if(cDot<0.05)continue;
    const clear=raycast(eye,{x:cx,y:0,z:cz},40)??40;
    const score=(clear>=3.5?100:clear*20)+Math.min(clear,18)*1.5+cDot*16;
    if(score>bestScore){bestScore=score;bestYaw=cy;}
   }
   if(bestScore>-Infinity)s.yaw=bestYaw;
  }
 }
}

/** Bootstrap only: a process/tab owns exactly one fixed map. Existing imports
 * retain the MAP object reference; production never calls this function. */
export function configurePrivateMap(meta,nav,{mapSignature,physicsSha256,sourceSha256}={}) {
 if(!isPerformanceMap(meta?.id)||!Array.isArray(nav)||!meta.spawns?.T?.length||!meta.spawns?.CT?.length||!meta.sites?.A||!meta.sites?.B)throw Error('Invalid private map context');
 if(!/^[a-f0-9]{64}$/.test(mapSignature||'')||!physicsSha256||meta.sourceSha256!==sourceSha256)throw Error('Private map identity is not verified');
 if(MAP.private&&MAP.mapSignature!==mapSignature)throw Error('A running private process cannot change maps');
 const bounds={...meta.bounds};for(const axis of ['x','y','z']){if(!Number.isFinite(bounds.min?.[axis])||!Number.isFinite(bounds.max?.[axis]))throw Error('Invalid map bounds');bounds['min'+axis.toUpperCase()]=bounds.min[axis];bounds['max'+axis.toUpperCase()]=bounds.max[axis];}
 const spawns=normalizePrivateSpawns(meta.spawns,meta.spawnYawConvention);
 // Erase Dust II-only labels, coordinates and overview from the shared object.
 for(const key of Object.keys(MAP))delete MAP[key];
 Object.assign(MAP,meta,{private:true,mapSignature,physicsSha256,bounds,spawns,spawnYawConvention:'three',metersPerSourceUnit:.0254,nav:nav.filter(n=>n.hull===0||n.hull===undefined),labels:[],geometryUrl:null,collisionUrl:null,overview:null});
 return MAP;
}

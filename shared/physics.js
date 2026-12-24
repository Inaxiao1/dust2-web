import { BufferGeometry, BufferAttribute, Float32BufferAttribute, Vector3, Ray, Box3, Triangle, DoubleSide } from 'three';
import { MeshBVH, CENTER } from 'three-mesh-bvh';
import {HullContact} from './hull-collision.js';
import {patchMapCollision} from './map-collision-patch.js';
import {laddersForMap,stepLadder} from './ladder-movement.js';
import {MAP} from './map-data.js';
import {refinePrivateSpawnsWithPhysics} from './private-map-context.js';

export const PLAYER_RADIUS = 0.30;
export const STAND_HEIGHT = 1.80;
export const CROUCH_HEIGHT = 1.10;
// Source units are converted with the same 0.0254 scale as the map. These are
// the CS jump impulse and gravity, not world-space metres copied as units.
export const GRAVITY = 800 * .0254;
export const JUMP_SPEED = 301.993378 * .0254;
export const STEP_HEIGHT = .46;
export const JUMP_BUFFER_TIME = .05;
// Keep the existing prototype hitbox heights, but cap aerial leg retraction at
// CS's 18-unit standing/crouched hull difference rather than granting 0.70 m.
export const CROUCH_JUMP_LIFT = 18 * .0254;
export const AIR_WISH_SPEED = 30 * .0254;
export const AIR_ACCELERATION = 12;
// Cap airborne horizontal speed to 1.20x weapon max run speed (7.2 m/s ≈ 283 u/s
// with knife) to preserve normal air-strafe jumps while preventing uncapped bhop.
export const AIR_MAX_SPEED_FACTOR = 1.2;
let world = null;
let ladders=[];
const ladderIO={radius:PLAYER_RADIUS,landings:new Map(),floor:floorHeight,clear:isHullClear,
  move(p,dx,dy,dz){
    const hull=hullFor(p);
    hull.translate(motion.set(dx,dy,dz));collide(hull,p);
    p.x=(hull.min.x+hull.max.x)/2;p.y=hull.min.y;p.z=(hull.min.z+hull.max.z)/2;
  }};
let bulletWorld = null, grenadeWorld = null;
let sourceAirMovement = false;
let worldBounds = new Box3();
const axis = new Vector3();
const motion = new Vector3();
const ray = new Ray();
const stepHull = new Box3();
const stepBefore = new Box3();
const stepUpHull = new Box3();
const stepSupportHull = new Box3();
const stepUpVec = new Vector3();
const crouchLiftVec = new Vector3(0, .0002, 0);

// Broadphase BVH with a flat, axis-aligned player hull. Render meshes are not
// used as the character collider; both peers use this same collision geometry.
class MapCollision {
  constructor(geometry,enabled=null,{bvh=null,channelMask=null,channelBit=0}={}){
    this.bvh=bvh||new MeshBVH(geometry,{strategy:CENTER,targetLeafSize:16,maxDepth:32});
    this.geometry=geometry;this.contact=new HullContact();this.enabled=enabled;
    this.channelMask=channelMask;this.channelBit=channelBit;
    this.indexArray=geometry.index?.array||null;
    this.posArray=geometry.attributes.position?.array||null;
    this._resolved=new Box3();this._tri=new Triangle();
  }
  origEnabled(orig){return (!this.channelMask||(this.channelMask[orig]&this.channelBit)!==0)&&(!this.enabled||this.enabled(orig));}
  triangleEnabled(index){
    const mask=this.channelMask,en=this.enabled;
    if(!mask&&!en)return true;
    const orig=((this.indexArray?this.indexArray[index*3]:this.geometry.index.getX(index*3))/3)|0;
    return (!mask||(mask[orig]&this.channelBit)!==0)&&(!en||en(orig));
  }
  hitEnabled(hit){return this.origEnabled(Math.floor(hit.face.a/3));}
  /**
   * Zero-allocation, channel-filtered early-exit ray occlusion test for [0, maxDist].
   * Avoids MeshBVH full-map `raycast()` fallback whenever a player-clip/non-bullet
   * triangle sits in front of solid geometry.
   */
  rayBlocked(ox,oy,oz,dx,dy,dz,maxDist,transparentTriangle){
    const idxArr=this.indexArray,posArr=this.posArray;
    if(!idxArr||!posArr){
      ray.origin.set(ox,oy,oz);ray.direction.set(dx,dy,dz);
      const opaque=hit=>this.hitEnabled(hit)&&(!transparentTriangle||!transparentTriangle(Math.floor(hit.face.a/3)));
      const first=this.bvh.raycastFirst(ray,DoubleSide,0,maxDist);
      if(!first)return false;
      if(opaque(first))return true;
      return this.bvh.raycast(ray,DoubleSide,0,maxDist).some(opaque);
    }
    const invX=dx!==0?1/dx:0,invY=dy!==0?1/dy:0,invZ=dz!==0?1/dz:0;
    const mask=this.channelMask,bit=this.channelBit,en=this.enabled,trans=transparentTriangle;
    const checkMask=Boolean(mask),checkEn=Boolean(en),checkTrans=Boolean(trans);
    let blocked=false;
    this.bvh.shapecast({
      intersectsBounds:box=>{
        let tmin=0,tmax=maxDist;
        if(dx!==0){
          let t1=(box.min.x-ox)*invX,t2=(box.max.x-ox)*invX;
          if(t1>t2){const s=t1;t1=t2;t2=s;}
          if(t1>tmin)tmin=t1;
          if(t2<tmax)tmax=t2;
          if(tmin>tmax+1e-7)return false;
        }else if(ox<box.min.x-1e-7||ox>box.max.x+1e-7){return false;}
        if(dy!==0){
          let t1=(box.min.y-oy)*invY,t2=(box.max.y-oy)*invY;
          if(t1>t2){const s=t1;t1=t2;t2=s;}
          if(t1>tmin)tmin=t1;
          if(t2<tmax)tmax=t2;
          if(tmin>tmax+1e-7)return false;
        }else if(oy<box.min.y-1e-7||oy>box.max.y+1e-7){return false;}
        if(dz!==0){
          let t1=(box.min.z-oz)*invZ,t2=(box.max.z-oz)*invZ;
          if(t1>t2){const s=t1;t1=t2;t2=s;}
          if(t1>tmin)tmin=t1;
          if(t2<tmax)tmax=t2;
          if(tmin>tmax+1e-7)return false;
        }else if(oz<box.min.z-1e-7||oz>box.max.z+1e-7){return false;}
        return true;
      },
      intersectsRange:(offset,count)=>{
        for(let t=offset,end=offset+count;t<end;t++){
          const i3=t*3,ia=idxArr[i3];
          if(checkMask||checkEn||checkTrans){
            const orig=(ia/3)|0;
            if(checkMask&&(mask[orig]&bit)===0)continue;
            if(checkEn&&!en(orig))continue;
            if(checkTrans&&trans(orig))continue;
          }
          const a3=ia*3,b3=idxArr[i3+1]*3,c3=idxArr[i3+2]*3;
          const ax=posArr[a3],ay=posArr[a3+1],az=posArr[a3+2];
          const e1x=posArr[b3]-ax,e1y=posArr[b3+1]-ay,e1z=posArr[b3+2]-az;
          const e2x=posArr[c3]-ax,e2y=posArr[c3+1]-ay,e2z=posArr[c3+2]-az;
          const px=dy*e2z-dz*e2y,py=dz*e2x-dx*e2z,pz=dx*e2y-dy*e2x;
          const det=e1x*px+e1y*py+e1z*pz;
          if(det>-1e-12&&det<1e-12)continue;
          const invDet=1/det;
          const tx=ox-ax,ty=oy-ay,tz=oz-az;
          const u=(tx*px+ty*py+tz*pz)*invDet;
          if(u<0||u>1)continue;
          const qx=ty*e1z-tz*e1y,qy=tz*e1x-tx*e1z,qz=tx*e1y-ty*e1x;
          const v=(dx*qx+dy*qy+dz*qz)*invDet;
          if(v<0||u+v>1)continue;
          const hitT=(e2x*qx+e2y*qy+e2z*qz)*invDet;
          if(hitT>=0&&hitT<=maxDist){blocked=true;return true;}
        }
        return false;
      }
    });
    return blocked;
  }
  /**
   * Channel-filtered closest-hit ray intersection bounded by `maxDistance`.
   * Tightens `bestDist` during traversal so farther BVH branches are pruned immediately.
   */
  rayIntersect(r,maxDistance=Infinity){
    const idxArr=this.indexArray,posArr=this.posArray;
    if(!idxArr||!posArr){
      const first=this.bvh.raycastFirst(r,DoubleSide,0,maxDistance);
      if(!first||this.hitEnabled(first))return first;
      return this.bvh.raycast(r,DoubleSide,0,maxDistance).filter(h=>this.hitEnabled(h)).sort((a,b)=>a.distance-b.distance)[0]||null;
    }
    const ox=r.origin.x,oy=r.origin.y,oz=r.origin.z;
    const dx=r.direction.x,dy=r.direction.y,dz=r.direction.z;
    const invX=dx!==0?1/dx:0,invY=dy!==0?1/dy:0,invZ=dz!==0?1/dz:0;
    const mask=this.channelMask,bit=this.channelBit,en=this.enabled;
    const checkMask=Boolean(mask),checkEn=Boolean(en);
    let bestDist=maxDistance,bestIa=-1,bestIb=-1,bestIc=-1;
    let bestNx=0,bestNy=0,bestNz=0;
    this.bvh.shapecast({
      intersectsBounds:box=>{
        let tmin=0,tmax=bestDist;
        if(dx!==0){
          let t1=(box.min.x-ox)*invX,t2=(box.max.x-ox)*invX;
          if(t1>t2){const s=t1;t1=t2;t2=s;}
          if(t1>tmin)tmin=t1;
          if(t2<tmax)tmax=t2;
          if(tmin>tmax+1e-7)return false;
        }else if(ox<box.min.x-1e-7||ox>box.max.x+1e-7){return false;}
        if(dy!==0){
          let t1=(box.min.y-oy)*invY,t2=(box.max.y-oy)*invY;
          if(t1>t2){const s=t1;t1=t2;t2=s;}
          if(t1>tmin)tmin=t1;
          if(t2<tmax)tmax=t2;
          if(tmin>tmax+1e-7)return false;
        }else if(oy<box.min.y-1e-7||oy>box.max.y+1e-7){return false;}
        if(dz!==0){
          let t1=(box.min.z-oz)*invZ,t2=(box.max.z-oz)*invZ;
          if(t1>t2){const s=t1;t1=t2;t2=s;}
          if(t1>tmin)tmin=t1;
          if(t2<tmax)tmax=t2;
          if(tmin>tmax+1e-7)return false;
        }else if(oz<box.min.z-1e-7||oz>box.max.z+1e-7){return false;}
        return true;
      },
      intersectsRange:(offset,count)=>{
        for(let t=offset,end=offset+count;t<end;t++){
          const i3=t*3,ia=idxArr[i3];
          if(checkMask||checkEn){
            const orig=(ia/3)|0;
            if(checkMask&&(mask[orig]&bit)===0)continue;
            if(checkEn&&!en(orig))continue;
          }
          const ib=idxArr[i3+1],ic=idxArr[i3+2];
          const a3=ia*3,b3=ib*3,c3=ic*3;
          const ax=posArr[a3],ay=posArr[a3+1],az=posArr[a3+2];
          const e1x=posArr[b3]-ax,e1y=posArr[b3+1]-ay,e1z=posArr[b3+2]-az;
          const e2x=posArr[c3]-ax,e2y=posArr[c3+1]-ay,e2z=posArr[c3+2]-az;
          const px=dy*e2z-dz*e2y,py=dz*e2x-dx*e2z,pz=dx*e2y-dy*e2x;
          const det=e1x*px+e1y*py+e1z*pz;
          if(det>-1e-12&&det<1e-12)continue;
          const invDet=1/det;
          const tx=ox-ax,ty=oy-ay,tz=oz-az;
          const u=(tx*px+ty*py+tz*pz)*invDet;
          if(u<0||u>1)continue;
          const qx=ty*e1z-tz*e1y,qy=tz*e1x-tx*e1z,qz=tx*e1y-ty*e1x;
          const v=(dx*qx+dy*qy+dz*qz)*invDet;
          if(v<0||u+v>1)continue;
          const hitT=(e2x*qx+e2y*qy+e2z*qz)*invDet;
          if(hitT>=0&&hitT<bestDist){
            bestDist=hitT;bestIa=ia;bestIb=ib;bestIc=ic;
            bestNx=e1y*e2z-e1z*e2y;bestNy=e1z*e2x-e1x*e2z;bestNz=e1x*e2y-e1y*e2x;
          }
        }
        return false;
      }
    });
    if(bestIa<0)return null;
    const nLen=Math.hypot(bestNx,bestNy,bestNz)||1;
    return {
      distance:bestDist,
      point:new Vector3(ox+dx*bestDist,oy+dy*bestDist,oz+dz*bestDist),
      face:{a:bestIa,b:bestIb,c:bestIc,normal:new Vector3(bestNx/nLen,bestNy/nLen,bestNz/nLen)},
    };
  }
  sweepDown(c,maxDrop){
    const cMinX=c.min.x,cMinY=c.min.y,cMinZ=c.min.z;
    const cMaxX=c.max.x,cMaxY=c.max.y,cMaxZ=c.max.z;
    const bMinY=cMinY-maxDrop;
    const mask=this.channelMask,bit=this.channelBit,en=this.enabled,idxArr=this.indexArray,posArr=this.posArray,contact=this.contact,tri=this._tri;
    const checkTri=mask||en;
    let distance=Infinity,walkable=false;
    this.bvh.shapecast({
      intersectsBounds:box=>!(box.max.x<cMinX||box.min.x>cMaxX||box.max.y<bMinY||box.min.y>cMaxY||box.max.z<cMinZ||box.min.z>cMaxZ),
      intersectsRange:(offset,count)=>{
        for(let t=offset,end=offset+count;t<end;t++){
          const i3=t*3,ia=idxArr[i3];
          if(checkTri){
            const orig=(ia/3)|0;
            if((mask&&(mask[orig]&bit)===0)||(en&&!en(orig)))continue;
          }
          const a3=ia*3,b3=idxArr[i3+1]*3,c3=idxArr[i3+2]*3;
          const ax=posArr[a3],bx=posArr[b3],cx=posArr[c3];
          const minX=ax<bx?(ax<cx?ax:cx):(bx<cx?bx:cx);
          const maxX=ax>bx?(ax>cx?ax:cx):(bx>cx?bx:cx);
          if(minX>=cMaxX-1e-8||maxX<=cMinX+1e-8)continue;
          const az=posArr[a3+2],bz=posArr[b3+2],cz=posArr[c3+2];
          const minZ=az<bz?(az<cz?az:cz):(bz<cz?bz:cz);
          const maxZ=az>bz?(az>cz?az:cz):(bz>cz?bz:cz);
          if(minZ>=cMaxZ-1e-8||maxZ<=cMinZ+1e-8)continue;
          const ay=posArr[a3+1],by=posArr[b3+1],cy=posArr[c3+1];
          const minY=ay<by?(ay<cy?ay:cy):(by<cy?by:cy);
          const maxY=ay>by?(ay>cy?ay:cy):(by>cy?by:cy);
          if(maxY<bMinY-1e-8||minY>cMaxY+1e-8)continue;
          tri.a.set(ax,ay,az);tri.b.set(bx,by,bz);tri.c.set(cx,cy,cz);
          const hit=contact.sweepDown(tri,c,maxDrop);if(!hit)continue;
          if(hit.distance<distance-.00001){distance=hit.distance;walkable=hit.walkable;}
          else if(Math.abs(hit.distance-distance)<=.00001)walkable||=hit.walkable;
        }
        return false;
      }
    });
    return Number.isFinite(distance)&&walkable?distance:null;
  }
  hullIntersect(c){
    const resolved=this._resolved.copy(c),contacts=[],tri=this._tri;
    const cMinX=c.min.x,cMinY=c.min.y,cMinZ=c.min.z,cMaxX=c.max.x,cMaxY=c.max.y,cMaxZ=c.max.z;
    let rMinX=cMinX,rMinY=cMinY,rMinZ=cMinZ,rMaxX=cMaxX,rMaxY=cMaxY,rMaxZ=cMaxZ;
    let bMinX=cMinX-.002,bMinY=cMinY-.002,bMinZ=cMinZ-.002;
    let bMaxX=cMaxX+.002,bMaxY=cMaxY+.002,bMaxZ=cMaxZ+.002;
    const mask=this.channelMask,bit=this.channelBit,en=this.enabled,idxArr=this.indexArray,posArr=this.posArray,contactHelper=this.contact;
    const checkTri=mask||en;
    this.bvh.shapecast({
      intersectsBounds:box=>!(box.max.x<bMinX||box.min.x>bMaxX||box.max.y<bMinY||box.min.y>bMaxY||box.max.z<bMinZ||box.min.z>bMaxZ),
      intersectsRange:(offset,count)=>{
        for(let t=offset,end=offset+count;t<end;t++){
          const i3=t*3,ia=idxArr[i3];
          if(checkTri){
            const orig=(ia/3)|0;
            if((mask&&(mask[orig]&bit)===0)||(en&&!en(orig)))continue;
          }
          const a3=ia*3,b3=idxArr[i3+1]*3,c3=idxArr[i3+2]*3;
          const ax=posArr[a3],bx=posArr[b3],cx=posArr[c3];
          const minX=ax<bx?(ax<cx?ax:cx):(bx<cx?bx:cx);
          const maxX=ax>bx?(ax>cx?ax:cx):(bx>cx?bx:cx);
          const inResX=maxX>rMinX+1e-8&&minX<rMaxX-1e-8;
          const inOrigX=contacts.length>0&&maxX>cMinX+1e-8&&minX<cMaxX-1e-8;
          if(!inResX&&!inOrigX)continue;
          const ay=posArr[a3+1],by=posArr[b3+1],cy=posArr[c3+1];
          const minY=ay<by?(ay<cy?ay:cy):(by<cy?by:cy);
          const maxY=ay>by?(ay>cy?ay:cy):(by>cy?by:cy);
          const inResY=inResX&&maxY>rMinY+1e-8&&minY<rMaxY-1e-8;
          const inOrigY=inOrigX&&maxY>cMinY+1e-8&&minY<cMaxY-1e-8;
          if(!inResY&&!inOrigY)continue;
          const az=posArr[a3+2],bz=posArr[b3+2],cz=posArr[c3+2];
          const minZ=az<bz?(az<cz?az:cz):(bz<cz?bz:cz);
          const maxZ=az>bz?(az>cz?az:cz):(bz>cz?bz:cz);
          const inRes=inResY&&maxZ>rMinZ+1e-8&&minZ<rMaxZ-1e-8;
          const inOrig=inOrigY&&maxZ>cMinZ+1e-8&&minZ<cMaxZ-1e-8;
          if(!inRes&&!inOrig)continue;
          tri.a.set(ax,ay,az);tri.b.set(bx,by,bz);tri.c.set(cx,cy,cz);
          const contact=inRes?contactHelper.intersect(tri,resolved):null;
          if(contact){
            contacts.push(contact);
            const scale=contact.depth+.00001;
            const dx=contact.normal.x*scale,dy=contact.normal.y*scale,dz=contact.normal.z*scale;
            rMinX+=dx;rMinY+=dy;rMinZ+=dz;rMaxX+=dx;rMaxY+=dy;rMaxZ+=dz;
            resolved.min.set(rMinX,rMinY,rMinZ);resolved.max.set(rMaxX,rMaxY,rMaxZ);
            bMinX=rMinX-.002;bMinY=rMinY-.002;bMinZ=rMinZ-.002;
            bMaxX=rMaxX+.002;bMaxY=rMaxY+.002;bMaxZ=rMaxZ+.002;
          }else if(inOrig){
            // A vertical side's top edge may resolve upward before its adjacent
            // tread is visited. Retain the tread's original support contact too.
            const support=contactHelper.intersect(tri,c);
            if(support?.walkable)contacts.push({...support,depth:0});
          }
        }
        return false;
      }
    });
    const dx=rMinX-cMinX,dy=rMinY-cMinY,dz=rMinZ-cMinZ;
    const depth=Math.hypot(dx,dy,dz);
    if(depth<=1e-7)return false;
    const inv=1/depth;
    let walkable=false;
    for(let i=0;i<contacts.length;i++)if(contacts[i].walkable){walkable=true;break;}
    return {normal:new Vector3(dx*inv,dy*inv,dz*inv),depth,contacts,walkable};
  }
}

export function disposePhysics(){
  for(const old of new Set([world?.geometry,bulletWorld?.geometry,grenadeWorld?.geometry]))old?.dispose();
  world=bulletWorld=grenadeWorld=null;
}

export function initPhysics(positions, surfaceMaterials = null, {mapPatches=true,bulletPositions=null,grenadePositions=null,sharedChannelMask=null,copyPositions=true,airMovement='legacy',triangleEnabled=null,map=null,collisionKey=null,customLadders=null}={}) {
  ladders=customLadders??(map?laddersForMap(map):[]);ladderIO.landings.clear();
  ladderIO.collisionKey=collisionKey;
  sourceAirMovement=airMovement==='source';
  if(mapPatches){const patched=patchMapCollision(positions,surfaceMaterials);positions=patched.positions;surfaceMaterials=patched.materials;}
  disposePhysics();
  const attribute=source=>!copyPositions&&source instanceof Float32Array?new BufferAttribute(source,3):new Float32BufferAttribute(source,3);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', attribute(positions));
  geometry.computeBoundingBox();
  worldBounds.copy(geometry.boundingBox);
  if(sharedChannelMask){
    // Single shared BufferGeometry + single MeshBVH for player (1), bullet (2) and grenade (4):
    // cuts collision RAM and BVH build time by ~67% while preserving exact per-channel filtering.
    const sharedBvh=new MeshBVH(geometry,{strategy:CENTER,targetLeafSize:16,maxDepth:32});
    world=new MapCollision(geometry,triangleEnabled?i=>triangleEnabled(1,i):null,{bvh:sharedBvh,channelMask:sharedChannelMask,channelBit:1});
    world.surfaceMaterials=surfaceMaterials;
    bulletWorld=new MapCollision(geometry,triangleEnabled?i=>triangleEnabled(2,i):null,{bvh:sharedBvh,channelMask:sharedChannelMask,channelBit:2});
    grenadeWorld=new MapCollision(geometry,triangleEnabled?i=>triangleEnabled(4,i):null,{bvh:sharedBvh,channelMask:sharedChannelMask,channelBit:4});
    if(MAP.private&&(!map||map.id===MAP.id))refinePrivateSpawnsWithPhysics(MAP,{raycast:raycastWorld,floor:floorHeight});
    return world;
  }
  world = new MapCollision(geometry,triangleEnabled?i=>triangleEnabled(1,i):null);
  world.surfaceMaterials = surfaceMaterials;
  const channel=(source,id)=>{if(!source||source===positions)return world;const g=new BufferGeometry();g.setAttribute('position',attribute(source));return new MapCollision(g,triangleEnabled?i=>triangleEnabled(id,i):null);};
  bulletWorld=channel(bulletPositions,2);grenadeWorld=grenadePositions===bulletPositions?bulletWorld:channel(grenadePositions,4);
  if(MAP.private&&(!map||map.id===MAP.id))refinePrivateSpawnsWithPhysics(MAP,{raycast:raycastWorld,floor:floorHeight});
  return world;
}

export function createPlayerState(spawn = {}) {
  return { x:spawn.x||0, y:spawn.y||0, z:spawn.z||0, vx:0,vy:0,vz:0,
    yaw:spawn.yaw||0,pitch:0,grounded:false,crouch:false,height:STAND_HEIGHT,
    lastJump:false,lastJumpId:0,jumpBufferRemaining:0,stepDistance:0,ladderId:0,ladderCooldown:0,ladderExit:0 };
}

export function hullFor(p, height=p.crouch?CROUCH_HEIGHT:STAND_HEIGHT) {
  return new Box3(new Vector3(p.x-PLAYER_RADIUS,p.y,p.z-PLAYER_RADIUS),
    new Vector3(p.x+PLAYER_RADIUS,p.y+height,p.z+PLAYER_RADIUS));
}

export function isHullClear(p,height=STAND_HEIGHT){const hit=world?.hullIntersect(hullFor(p,height));return !hit||hit.depth<.025;}

export function raycastWorld(origin, direction, maxDistance=300) {
  return raycastChannel(bulletWorld||world,origin,direction,maxDistance);
}
export function sightBlocked(origin,direction,distance,transparentTriangle){
  const collision=bulletWorld||world;
  if(!collision||distance<=0)return false;
  const len=Math.hypot(direction.x,direction.y,direction.z);
  if(len<=1e-12)return false;
  const inv=1/len;
  return collision.rayBlocked(origin.x,origin.y,origin.z,direction.x*inv,direction.y*inv,direction.z*inv,distance,transparentTriangle);
}
/** First enabled bullet collider, retaining its original channel triangle ID. */
export function raycastWorldHit(origin,direction,maxDistance=300){
  const collision=bulletWorld||world;if(!collision)return null;
  const r=new Ray(new Vector3(origin.x,origin.y,origin.z),new Vector3(direction.x,direction.y,direction.z).normalize()),hit=collision.rayIntersect(r,maxDistance);
  if(!hit||hit.distance>maxDistance)return null;
  return {distance:hit.distance,triangle:Math.floor(hit.face.a/3),point:{x:hit.point.x,y:hit.point.y,z:hit.point.z}};
}
function raycastChannel(collision,origin,direction,maxDistance){
  if (!collision) return null;
  ray.origin.set(origin.x,origin.y,origin.z);
  ray.direction.set(direction.x,direction.y,direction.z).normalize();
  const hit=collision.rayIntersect(ray,maxDistance);
  return hit && hit.distance<=maxDistance ? hit.distance : null;
}

/** Sorted physical crossings, retaining source triangle material after BVH reordering. */
export function raycastWorldSurfaces(origin,direction,maxDistance=300) {
  const collision=bulletWorld||world;if(!collision)return [];
  const r=new Ray(new Vector3(origin.x,origin.y,origin.z),new Vector3(direction.x,direction.y,direction.z).normalize());
  const hits=collision.bvh.raycast(r,DoubleSide).filter(h=>h.distance<=maxDistance&&collision.hitEnabled(h)).sort((a,b)=>a.distance-b.distance);
  const result=[];
  for(const h of hits){
    if(result.length&&h.distance-result.at(-1).distance<.002)continue;
    const triangle=Math.floor(h.face.a/3);
    result.push({distance:h.distance,point:{x:h.point.x,y:h.point.y,z:h.point.z},normal:{x:h.face.normal.x,y:h.face.normal.y,z:h.face.normal.z},material:collision.surfaceMaterials?.[triangle]||0,triangle});
    if(result.length===48)break;
  }
  return result;
}

export function floorHeight(x,z,fromY=80,maxDistance=200) {
  const d=raycastChannel(world,{x,y:fromY,z},{x:0,y:-1,z:0},maxDistance);
  return d === null ? null : fromY-d;
}

function collide(hull,p,firstHit=undefined) {
  let grounded=false;
  for (let i=0;i<3;i++) {
    const hit=i===0&&firstHit!==undefined?firstHit:world?.hullIntersect(hull);
    if (!hit) break;
    if(hit.walkable&&p.vy<=.1){grounded=true;p.vy=0;}
    for(const contact of hit.contacts){
      if(contact.walkable&&p.vy<=.1){
        grounded=true;
        // Projecting a landing's downward speed along a ramp gave players a
        // free horizontal kick. A walkable floor cancels fall speed instead.
        p.vy=0;
      }else{
        const normal=contact.walkable?contact.surface:contact.normal;
        const dot=p.vx*normal.x+p.vy*normal.y+p.vz*normal.z;
        if(dot<0){p.vx-=normal.x*dot;p.vy-=normal.y*dot;p.vz-=normal.z*dot;}
      }
    }
    hull.translate(axis.copy(hit.normal).multiplyScalar(hit.depth+0.0001));
  }
  return grounded;
}

// Sweep the whole hull, including its leading edge, down onto a tread or
// ramp. A centre ray misses support at the edge of the real Dust2 stairs.
function sweepDown(hull,maxDrop){
  // Test the continuous downward sweep before resolving any individual face.
  // Previously a riser pushed the probe sideways before its tread was tested,
  // hiding valid support and permanently blocking even a 12 cm step.
  const distance=world.sweepDown(hull,maxDrop);
  if(distance===null)return null;
  const dy=-Math.max(0,distance-.0001);
  stepSupportHull.copy(hull);
  stepSupportHull.min.y+=dy;stepSupportHull.max.y+=dy;
  return stepSupportHull;
}

/** First collision with an outward-facing surface normal for projectile reflection. */
export function raycastWorldContact(origin,direction,maxDistance=300){
  const collision=grenadeWorld||world;if(!collision)return null;
  ray.origin.set(origin.x,origin.y,origin.z);ray.direction.set(direction.x,direction.y,direction.z).normalize();
  const hit=collision.rayIntersect(ray,maxDistance);if(!hit||hit.distance>maxDistance)return null;
  const normal=hit.face.normal.clone();if(normal.dot(ray.direction)>0)normal.negate();
  return {distance:hit.distance,normal:{x:normal.x,y:normal.y,z:normal.z}};
}
export function raycastGrenadeWorld(origin,direction,maxDistance=300){return raycastChannel(grenadeWorld||world,origin,direction,maxDistance);}

function updateCrouch(p,wanted){
  if(Boolean(wanted)===p.crouch)return;
  const oldHeight=p.crouch?CROUCH_HEIGHT:STAND_HEIGHT,newHeight=wanted?CROUCH_HEIGHT:STAND_HEIGHT;
  const lift=Math.sign(oldHeight-newHeight)*Math.min(Math.abs(oldHeight-newHeight),CROUCH_JUMP_LIFT);
  const y=p.y+(p.grounded||p.ladderId?0:lift);
  const candidate={...p,y,crouch:Boolean(wanted)};
  const test=hullFor(candidate,newHeight);
  // Raising feet in air retracts the legs. Releasing crouch performs the
  // inverse motion only if the full hull fits; it cannot teleport through a
  // ceiling or the box on which the player is about to land.
  if(!wanted){
    test.translate(new Vector3(0,.0002,0));
    const hit=world.hullIntersect(test);
    if(hit&&hit.contacts.some(c=>c.depth>.0003))return;
  }
  p.y=y;p.crouch=Boolean(wanted);p.height=newHeight;
}

export function stepPlayer(p,input={},dt=1/60) {
  if(!world) return p;
  dt=Math.min(.05,Math.max(.001,dt));
  p.vx=Number.isFinite(p.vx)?p.vx:0;p.vy=Number.isFinite(p.vy)?p.vy:0;p.vz=Number.isFinite(p.vz)?p.vz:0;
  p.yaw=Number.isFinite(input.yaw)?input.yaw:p.yaw;
  p.pitch=Math.max(-1.48,Math.min(1.48,Number.isFinite(input.pitch)?input.pitch:p.pitch));
  if(p.objectiveLocked){
    p.vx=p.vy=p.vz=0;p.crouch=true;p.height=CROUCH_HEIGHT;p.jumpBufferRemaining=0;p.lastJump=!!input.jump;
    p.lastJumpId=Math.max(p.lastJumpId||0,input.jumpId||0);return p;
  }
  if(p.vy>.1)p.grounded=false;
  const jumpId=Number.isSafeInteger(input.jumpId)&&input.jumpId>=0?input.jumpId:null;
  const newId=jumpId!==null&&jumpId>(p.lastJumpId||0);
  if(newId)p.lastJumpId=jumpId;
  if(newId||(input.jump&&!p.lastJump))p.jumpBufferRemaining=JUMP_BUFFER_TIME;
  p.lastJump=Boolean(input.jump);
  p.jumpBufferRemaining=Math.max(0,p.jumpBufferRemaining||0);
  let jumped=false;
  const tryJump=()=>{
    if(p.grounded&&p.jumpBufferRemaining>0){p.vy=JUMP_SPEED;p.grounded=false;p.jumpBufferRemaining=0;jumped=true;return true;}
    return false;
  };
  if(!p.ladderId)tryJump();
  updateCrouch(p,input.crouch);
  p.height=p.crouch?CROUCH_HEIGHT:STAND_HEIGHT;
  const forward=Math.max(-1,Math.min(1,Number(input.forward)||0));
  const right=Math.max(-1,Math.min(1,Number(input.right)||0));
  const len=Math.max(1,Math.hypot(forward,right));
  const mx=(-Math.sin(p.yaw)*forward+Math.cos(p.yaw)*right)/len;
  const mz=(-Math.cos(p.yaw)*forward-Math.sin(p.yaw)*right)/len;
  if(stepLadder(p,input,dt,ladders,ladderIO,mx,mz))return p;
  tryJump();
  const speed=(p.crouch?2.15:input.walk?2.7:6.0)*(input.speedScale||1);
  if(p.grounded){
    const t=Math.min(1,12*dt);
    p.vx+=(mx*speed-p.vx)*t;p.vz+=(mz*speed-p.vz)*t;
  }else if(sourceAirMovement){
    // Source-style air acceleration adds only the missing velocity projected
    // onto the requested direction. Ducking, releasing W or turning the view
    // must not apply ground friction to an already airborne player's momentum.
    // Total horizontal speed is hard-capped to prevent uncapped bunny-hop acceleration.
    const speedScale=input.speedScale||1;
    const magnitude=Math.hypot(mx,mz);
    if(magnitude>0){
      const dx=mx/magnitude,dz=mz/magnitude,wishSpeed=6.0*speedScale*magnitude;
      const add=Math.min(wishSpeed,AIR_WISH_SPEED)-(p.vx*dx+p.vz*dz);
      if(add>0){const amount=Math.min(add,AIR_ACCELERATION*wishSpeed*dt);p.vx+=dx*amount;p.vz+=dz*amount;}
    }
    const maxAirSpeed=6.0*speedScale*AIR_MAX_SPEED_FACTOR;
    const airSpeed=Math.hypot(p.vx,p.vz);
    if(airSpeed>maxAirSpeed&&airSpeed>0){const scale=maxAirSpeed/airSpeed;p.vx*=scale;p.vz*=scale;}
  }else{
    const t=Math.min(1,2.2*dt);
    p.vx+=(mx*speed-p.vx)*t;p.vz+=(mz*speed-p.vz)*t;
  }
  if(p.grounded&&!forward&&!right){const friction=Math.max(0,1-14*dt);p.vx*=friction;p.vz*=friction;}
  const substeps=Math.max(3,Math.ceil(dt*180)),h=dt/substeps;
  const beforeX=p.x,beforeZ=p.z;
  const incomingHorizontalSpeed=Math.hypot(p.vx,p.vz);
  const height=p.height;
  for(let i=0;i<substeps;i++) {
    tryJump();
    const wasGrounded=p.grounded;
    const horizontalSpeed=Math.hypot(p.vx,p.vz);
    p.vy-=GRAVITY*h*.5;
    const c=stepHull;
    c.min.set(p.x-PLAYER_RADIUS,p.y,p.z-PLAYER_RADIUS);
    c.max.set(p.x+PLAYER_RADIUS,p.y+height,p.z+PLAYER_RADIUS);
    stepBefore.copy(c);
    motion.set(p.vx,p.vy,p.vz).multiplyScalar(h);
    c.translate(motion);
    const hit=world.hullIntersect(c);
    // Source stairs have 0.2–0.4 m risers. Try stepping only from grounded movement.
    let ground=false,steppedUp=false;
    if(hit&&hit.depth*Math.hypot(hit.normal.x,hit.normal.z)>.0001&&wasGrounded&&!jumped&&Math.hypot(motion.x,motion.z)>.001) {
      stepUpHull.copy(stepBefore).translate(stepUpVec.set(motion.x,STEP_HEIGHT,motion.z));
      if(!world.hullIntersect(stepUpHull)) {
        const support=sweepDown(stepUpHull,STEP_HEIGHT+.06);
        if(support){c.copy(support);p.vy=0;ground=true;steppedUp=true;}
      }
    }
    if(steppedUp)ground=collide(c,p)||ground;
    else if(hit)ground=collide(c,p,hit)||ground;
    if(!ground&&wasGrounded&&!jumped&&p.vy<=0){
      const support=sweepDown(c,STEP_HEIGHT);
      if(support){c.copy(support);ground=true;}
    }
    p.x=(c.min.x+c.max.x)/2;p.y=c.min.y;p.z=(c.min.z+c.max.z)/2;
    p.grounded=ground;
    if(ground){
      p.vy=0;
      // At seams a hull can touch a steep decorative triangle immediately
      // before the supporting floor. Its tiny gravity projection must not add
      // horizontal energy even when those contacts arrive in separate passes.
      const afterSpeed=Math.hypot(p.vx,p.vz);
      if(afterSpeed>horizontalSpeed&&afterSpeed>0){const scale=horizontalSpeed/afterSpeed;p.vx*=scale;p.vz*=scale;}
    }else p.vy-=GRAVITY*h*.5;
    p.jumpBufferRemaining=Math.max(0,p.jumpBufferRemaining-h);
  }
  if(p.grounded){
    const speed=Math.hypot(p.vx,p.vz);
    if(speed>incomingHorizontalSpeed&&speed>0){const scale=incomingHorizontalSpeed/speed;p.vx*=scale;p.vz*=scale;}
  }
  p.stepDistance=(p.stepDistance||0)+Math.hypot(p.x-beforeX,p.z-beforeZ);
  p.outOfWorld=p.y<worldBounds.min.y-12 || p.x<worldBounds.min.x-20 || p.x>worldBounds.max.x+20 || p.z<worldBounds.min.z-20 || p.z>worldBounds.max.z+20;
  return p;
}

const CORPSE_HEIGHT = 0.45;
const CORPSE_FALL_BACK_DIST = 1.05;
const CORPSE_MID_BACK_DIST = 0.60;
const CORPSE_YAW_OFFSETS = [
  Math.PI / 4, -Math.PI / 4,
  Math.PI / 2, -Math.PI / 2,
  (3 * Math.PI) / 4, -(3 * Math.PI) / 4,
  Math.PI,
];

function isCorpseDirectionSupported(x, baseY, z, yaw) {
  const bx = Math.sin(yaw), bz = Math.cos(yaw);
  const yMid = floorHeight(x + bx * CORPSE_MID_BACK_DIST, z + bz * CORPSE_MID_BACK_DIST, baseY + 0.65, 2.5);
  const yTorso = floorHeight(x + bx * CORPSE_FALL_BACK_DIST, z + bz * CORPSE_FALL_BACK_DIST, baseY + 0.65, 2.5);
  if (yMid === null || yTorso === null) return false;
  if (baseY - yMid > 0.55 || baseY - yTorso > 0.65 || yTorso - baseY > 0.45) return false;
  const wallDist = raycastChannel(world, { x, y: baseY + 0.55, z }, { x: bx, y: 0, z: bz }, 1.25);
  return wallDist === null || wallDist >= 0.85;
}

/**
 * Inspect whether a grounded corpse's backward fall (1.05 m along +sin/+cos yaw)
 * overhangs a sheer drop (box/crate/railing edge). Returns 'keep' on normal
 * ground/ramps, 'rotate' to collapse onto adjacent supported floor, or 'slide'
 * when perched on a narrow rail/post with no supported fall direction.
 */
export function resolveCorpseFallSupport(p) {
  if (!world || !p || !p.grounded) return { action: 'keep' };
  const baseY = floorHeight(p.x, p.z, p.y + 0.55, 1.5);
  if (baseY === null) return { action: 'keep' };
  const yaw = Number.isFinite(p.yaw) ? p.yaw : 0;
  const bx = Math.sin(yaw), bz = Math.cos(yaw);
  const yTorso = floorHeight(p.x + bx * CORPSE_FALL_BACK_DIST, p.z + bz * CORPSE_FALL_BACK_DIST, baseY + 0.65, 2.5);
  // Keep original death yaw whenever the ground behind is continuous (flat or ramp/stairs).
  if (yTorso !== null && baseY - yTorso <= 0.65) return { action: 'keep' };
  for (const delta of CORPSE_YAW_OFFSETS) {
    const candidate = Math.atan2(Math.sin(yaw + delta), Math.cos(yaw + delta));
    if (isCorpseDirectionSupported(p.x, baseY, p.z, candidate)) {
      return { action: 'rotate', yaw: candidate };
    }
  }
  // Perched on a narrow railing/box with drops all around: nudge off an unobstructed side so gravity settles it.
  for (const delta of [0, ...CORPSE_YAW_OFFSETS]) {
    const candidate = yaw + delta;
    const dx = Math.sin(candidate), dz = Math.cos(candidate);
    const wallDist = raycastChannel(world, { x: p.x, y: baseY + 0.55, z: p.z }, { x: dx, y: 0, z: dz }, 1.0);
    if (wallDist === null || wallDist >= 0.75) {
      return { action: 'slide', dx, dz };
    }
  }
  return { action: 'keep' };
}

/**
 * Settle a dead player onto real map collision under gravity so mid-air, jump,
 * ladder, and ledge deaths never freeze floating in thin air.
 */
export function stepCorpse(p, dt = 1 / 60) {
  if (!world || !p || p.corpseSettled) return p;
  dt = Math.min(0.05, Math.max(0.001, dt));
  p.vx = Number.isFinite(p.vx) ? p.vx : 0;
  p.vy = Number.isFinite(p.vy) ? p.vy : 0;
  p.vz = Number.isFinite(p.vz) ? p.vz : 0;
  p.ladderId = 0;
  p.crouch = false;
  p.height = CORPSE_HEIGHT;
  p.corpseFallSeconds = (p.corpseFallSeconds || 0) + dt;

  const c = stepHull;
  c.min.set(p.x - PLAYER_RADIUS, p.y, p.z - PLAYER_RADIUS);
  c.max.set(p.x + PLAYER_RADIUS, p.y + CORPSE_HEIGHT, p.z + PLAYER_RADIUS);
  if (p.vy <= 0 && Math.hypot(p.vx, p.vz) < 0.08) {
    const drop = world.sweepDown(c, 0.05);
    if (drop !== null) {
      p.y -= Math.max(0, drop - 0.0001);
      p.vx = 0; p.vy = 0; p.vz = 0;
      p.grounded = true;
      p.corpseSettled = true;
      return p;
    }
  }

  const substeps = Math.max(3, Math.ceil(dt * 180)), h = dt / substeps;
  for (let i = 0; i < substeps; i++) {
    const drag = p.grounded ? (p.corpseSliding ? 1.8 : 9) : 1.5;
    const damp = Math.exp(-drag * h);
    p.vx *= damp;
    p.vz *= damp;
    p.vy = Math.max(-24, p.vy - GRAVITY * h * 0.5);
    c.min.set(p.x - PLAYER_RADIUS, p.y, p.z - PLAYER_RADIUS);
    c.max.set(p.x + PLAYER_RADIUS, p.y + CORPSE_HEIGHT, p.z + PLAYER_RADIUS);
    motion.set(p.vx, p.vy, p.vz).multiplyScalar(h);
    c.translate(motion);
    const hit = world.hullIntersect(c);
    let ground = false;
    if (hit) ground = collide(c, p, hit);
    if (!ground && p.vy <= 0) {
      const support = sweepDown(c, 0.04);
      if (support) { c.copy(support); ground = true; }
    }
    p.x = (c.min.x + c.max.x) / 2;
    p.y = c.min.y;
    p.z = (c.min.z + c.max.z) / 2;
    p.grounded = ground;
    if (ground) {
      p.vy = 0;
    } else {
      p.corpseSliding = false;
      p.vy = Math.max(-24, p.vy - GRAVITY * h * 0.5);
    }
  }

  const out = !Number.isFinite(p.x + p.y + p.z)
    || p.y < worldBounds.min.y - 12
    || p.x < worldBounds.min.x - 20 || p.x > worldBounds.max.x + 20
    || p.z < worldBounds.min.z - 20 || p.z > worldBounds.max.z + 20;
  if (out) {
    p.vx = 0; p.vy = 0; p.vz = 0;
    p.corpseSettled = true;
    return p;
  }
  if ((p.grounded && Math.hypot(p.vx, p.vz) < 0.06) || p.corpseFallSeconds >= 4.0) {
    p.vx = 0; p.vy = 0; p.vz = 0;
    if (p.grounded) {
      const support = resolveCorpseFallSupport(p);
      if (support.action === 'rotate') p.yaw = support.yaw;
    }
    p.corpseSettled = true;
  }
  return p;
}

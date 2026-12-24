import {playerAnimationClips} from './player-animation-clips.js';
import {alignC4Viewmodel} from './c4-display.js';
import * as THREE from 'three';
import { gameGLTFLoader } from './gltf-loader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { loadPlayerAssets, choosePlayerAnimation, loadedPlayerAsset } from './player-assets.js';
import { loadViewModels } from './viewmodel.js';
import { UTILITY_IDS } from '../shared/equipment.js';
import { getWeapon, WEAPONS } from '../shared/weapons.js';
import { DEFAULT_SKINS, getSkin } from '../shared/skins.js';
import { STARTER_SKINS } from '../shared/progression.js';
import { registerDefaultSkin, loadedSkin, requestSkin, resolveFallbackSkin, retainSkin, releaseSkin } from './skin-assets.js';
import { disposeInstanceAnimation, disposeInstanceSkeletons } from './resource-lifecycle.js';
import { prepareWeaponBounds } from './weapon-bounds.js';
import { floorHeight } from '../shared/physics.js';
export { ViewWeapon } from './viewmodel.js';

const loader=gameGLTFLoader();
const library={};
const sourceBasisInverse=new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(-.5,-.5,-.5,.5)).invert();
export async function loadModels(){
  const agents=await loadPlayerAssets(loader);library.swat=agents.CT;library.hoodie=agents.T;
  await loadViewModels(library);
}

function box(w,h,d,color){return new THREE.Mesh(new THREE.BoxGeometry(w,h,d),new THREE.MeshStandardMaterial({color,roughness:.8}));}

// The two dagger blades occupy a shared bind pose and follow separate hands.
function worldGripBindings(visual,arms){
  const bindings=[];
  visual.traverse(bone=>{
    const grip=bone.userData.cs2WorldGrip;
    const hand=grip&&arms[grip.hand]?.Wrist;
    if(hand)bindings.push({bone,hand,offset:new THREE.Matrix4().fromArray(grip.offset),local:new THREE.Matrix4()});
  });
  return bindings;
}

function updateWorldGrips(bindings){
  for(const {bone,hand,offset,local} of bindings){
    hand.updateWorldMatrix(true,false);
    bone.parent.updateWorldMatrix(true,false);
    local.copy(bone.parent.matrixWorld).invert().multiply(hand.matrixWorld).multiply(offset);
    local.decompose(bone.position,bone.quaternion,bone.scale);
    bone.updateWorldMatrix(false,true);
  }
}

export class PlayerModel{
  constructor(team,scene,agentId,{weaponId,skinId,source}={}){
    this.group=new THREE.Group();this.team=team;scene?.add(this.group);this.current='';this.dead=false;this.ownedResources=new Set();this.disposed=false;
    this.fadingActions=new Set();
    this.agentId=agentId||(team==='CT'?'ct-sas':'t-phoenix');source??=loadedPlayerAsset(this.agentId)||library[team==='CT'?'swat':'hoodie'];
    if(source){this.model=clone(source.scene);this.nativeAgent=!!source.scene.userData.cs2DefaultAgent;this.model.rotation.y=Math.PI;this.group.add(this.model);this.mixer=new THREE.AnimationMixer(this.model);this.clips=playerAnimationClips(source);this.actions={};this.model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}if(/pistol/i.test(o.name))o.visible=false;});this.animate(this.nativeAgent?'rifle/idle':'Idle_Gun_Pointing');}
    else{this.model=new THREE.Group();this.group.add(this.model);const torso=box(.55,.7,.33,team==='CT'?0x3c5662:0x967746);torso.position.y=1.04;this.model.add(torso);const head=new THREE.Mesh(new THREE.SphereGeometry(.2,12,10),new THREE.MeshStandardMaterial({color:0xa78b70}));head.position.y=1.61;this.model.add(head);for(const x of [-.15,.15]){const leg=box(.2,.7,.2,0x344036);leg.position.set(x,.35,0);this.model.add(leg);}this.model.traverse(o=>{if(o.isMesh){this.ownedResources.add(o.geometry);for(const material of [].concat(o.material))this.ownedResources.add(material);}});}
    const ring=new THREE.Mesh(new THREE.RingGeometry(.32,.37,24),new THREE.MeshBasicMaterial({color:team==='CT'?0x82bac9:0xdcbf77,side:THREE.DoubleSide,transparent:true,opacity:.45,depthWrite:false}));ring.rotation.x=-Math.PI/2;ring.position.y=.025;this.group.add(ring);this.ring=ring;this.ownedResources.add(ring.geometry);this.ownedResources.add(ring.material);
    this.gun=new THREE.Group();this.group.add(this.gun);this.weaponCache=new Map();this.weaponId='';
    this.nativeWeaponAnchor=this.model.getObjectByName('wpn');this.nativeAimBone=this.model.getObjectByName('spine_3');
    this.upperActions={};
    this.arms={};const bones=new Map();this.model.traverse(o=>{if(o.isBone){const name=o.name.replace(/[^a-z0-9]/gi,'').toLowerCase();bones.set(name,o);for(const side of ['L','R'])for(const key of ['UpperArm','LowerArm','Wrist'])if(name===(key+side).toLowerCase()||name===({UpperArm:'armupper',LowerArm:'armlower',Wrist:'hand'}[key]+side).toLowerCase()){this.arms[side]??={};this.arms[side][key]=o;}}});
    this.supportFingers=[];for(const [name,bone] of bones){if(/^(index|middle|ring|pinky|thumb)\dr$/.test(name)){const left=bones.get(name.slice(0,-1)+'l');if(left)this.supportFingers.push([left,bone]);}}
    // The original pistol aiming pose provides a stable hand orientation. Arm IK is applied after each animation update.
    this.mixer?.update(.2);this.group.updateMatrixWorld(true);this.handReference={};
    if(this.arms.R?.Wrist){const q=this.arms.R.Wrist.getWorldQuaternion(new THREE.Quaternion());this.handReference.R=q;this.handReference.L=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),Math.PI).multiply(q);}
    if(weaponId!==null)this.setWeapon(weaponId||(team==='CT'?'m4a1':'ak47'),skinId);
  }
  setWeapon(id,skinId,inventory){
    id=WEAPONS[id]||UTILITY_IDS.includes(id)||id==='c4'?id:'knife';
    if(UTILITY_IDS.includes(id)||id==='c4')skinId=id;else if(getSkin(skinId)?.weapon!==id)skinId=STARTER_SKINS[id]||DEFAULT_SKINS[id];
    if(this.weaponSpec&&id===this.weaponId&&skinId===this.skinId)return;
    requestSkin(skinId);
    const fallbackSkin=resolveFallbackSkin(skinId,id);
    if(!loadedSkin(skinId)&&!UTILITY_IDS.includes(id)&&id!=='c4'&&fallbackSkin&&!loadedSkin(fallbackSkin))requestSkin(fallbackSkin,{priority:true});
    const visibleSkin=loadedSkin(skinId)?skinId:UTILITY_IDS.includes(id)||id==='c4'?id:fallbackSkin,cacheKey=id+':'+visibleSkin;
    if(!loadedSkin(visibleSkin)){this.gun.visible=false;return;}
    if(id===this.weaponId&&this.skinId===visibleSkin)return;this.weaponId=id;this.skinId=visibleSkin;this.gun.clear();
    if(!this.weaponCache.has(cacheKey)){
      const spec={ak47:{key:'rifle',length:.72,grip:[0,-.065,.125],support:[0,.090,-.235]},m4a1:{key:'m4a1',length:.75,grip:[0,-.067,.18],support:[0,.085,-.255]},awp:{key:'sniper',length:1,grip:[0,-.045,.22],support:[0,.025,-.28]},pistol:{key:'pistol',length:.23,grip:[0,-.045,.08]},usp:{key:'usp',length:.36,grip:[0,-.045,.085]},knife:{key:'knife',length:.24,grip:[0,0,.065]}}[id]||{key:id,length:getWeapon(id).slot===4?.13:getWeapon(id).slot===2?.25:getWeapon(id).category==='mid'?.6:.88,grip:[0,-.05,.12],...(getWeapon(id).slot===1?{support:[0,.055,-.24]}:{})};
      const visual=new THREE.Group(),resources=[];const source=loadedSkin(visibleSkin)||library[spec.key];
      if(source){const content=clone(source.scene);if(this.nativeAgent){const normalization=content.getObjectByName('normalization');if(normalization){normalization.matrixAutoUpdate=true;normalization.position.set(0,0,0);normalization.quaternion.identity();normalization.scale.set(1,1,1);normalization.updateMatrix();}const weaponJoint=content.getObjectByName('weapon');if(weaponJoint){weaponJoint.position.set(0,0,0);weaponJoint.updateMatrix();if(id==='elite'){const leftGrip=content.getObjectByName('weapon_hand_l');if(leftGrip){leftGrip.position.set(0,.075,.005);leftGrip.updateMatrix();}}}else if(id==='c4'){alignC4Viewmodel(content);}visual.add(content);}else{content.updateMatrixWorld(true);const bounds=new THREE.Box3().setFromObject(content),size=bounds.getSize(new THREE.Vector3());content.position.sub(bounds.getCenter(new THREE.Vector3()));const normalized=new THREE.Group();normalized.add(content);normalized.scale.setScalar(spec.length/Math.max(.001,size.z));visual.add(normalized);}}
      else{
        const part=(w,h,d,color,x,y,z)=>{const m=box(w,h,d,color);m.position.set(x,y,z);resources.push(m.geometry,m.material);visual.add(m);};
        if(id==='knife'){part(.033,.014,.19,0xb8bfb5,0,0,-.045);part(.045,.032,.09,0x30392e,0,0,.095);part(.085,.021,.015,0x65705b,0,0,.045);}
        else{part(.055,.065,spec.length*.48,0x31382f,0,0,.01);part(.022,.022,spec.length*.36,0x222923,0,.017,-spec.length*.32);part(.035,.10,.045,0x383d31,...spec.grip);}
      }
      prepareWeaponBounds(visual);
      if(!this.nativeAgent)visual.position.set(...spec.grip).multiplyScalar(-1);visual.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});retainSkin(visibleSkin);this.weaponCache.set(cacheKey,{...spec,visual,resources,weaponId:id,skinId:visibleSkin,worldGrips:worldGripBindings(visual,this.arms)});
    }
    this.weaponSpec=this.weaponCache.get(cacheKey);this.gun.add(this.weaponSpec.visual);
    this.weaponCache.delete(cacheKey);this.weaponCache.set(cacheKey,this.weaponSpec);
    this.pruneWeapons(inventory);
  }
  pruneWeapons(inventory){
    // A replacement gun can share the slot or even the model of a dropped
    // one. Keep the held instance and real reserves, not every prior finish.
    for(const [key,item] of this.weaponCache){
      if(item===this.weaponSpec)continue;
      if(item.weaponId===this.weaponId||(Array.isArray(inventory)&&!inventory.includes(item.weaponId)))this.removeWeapon(key,item);
    }
    while(this.weaponCache.size>4){
      const [key,item]=this.weaponCache.entries().next().value;
      this.removeWeapon(key,item);
    }
  }
  removeWeapon(key,item,skeletons){
    this.weaponCache.delete(key);
    disposeInstanceSkeletons(item.visual,skeletons);
    item.visual.removeFromParent();
    item.resources.forEach(r=>r.dispose());
    releaseSkin(item.skinId);
  }
  solveArm(side,target,handQuaternion){
    const arm=this.arms[side];if(!arm?.UpperArm||!arm.LowerArm||!arm.Wrist)return;
    const upper=arm.UpperArm,lower=arm.LowerArm,wrist=arm.Wrist;
    const a=upper.getWorldPosition(new THREE.Vector3()),b=lower.getWorldPosition(new THREE.Vector3()),c=wrist.getWorldPosition(new THREE.Vector3());
    const l1=a.distanceTo(b),l2=b.distanceTo(c);if(l1<.001||l2<.001)return;
    const direction=target.clone().sub(a),distance=THREE.MathUtils.clamp(direction.length(),Math.abs(l1-l2)+.001,l1+l2-.001);direction.normalize();
    const bend=new THREE.Vector3(side==='R'?.75:-.75,-1,.20).applyQuaternion(this.group.getWorldQuaternion(new THREE.Quaternion()));bend.addScaledVector(direction,-bend.dot(direction)).normalize();
    const along=(l1*l1+distance*distance-l2*l2)/(2*distance),height=Math.sqrt(Math.max(0,l1*l1-along*along));
    const elbow=a.clone().addScaledVector(direction,along).addScaledVector(bend,height),end=a.clone().addScaledVector(direction,distance);
    const rotate=(bone,from,to)=>{const correction=new THREE.Quaternion().setFromUnitVectors(from.normalize(),to.normalize()),world=bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(correction);bone.quaternion.copy(bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));bone.updateWorldMatrix(false,true);};
    rotate(upper,b.clone().sub(a),elbow.clone().sub(a));
    const actualElbow=lower.getWorldPosition(new THREE.Vector3()),actualHand=wrist.getWorldPosition(new THREE.Vector3());rotate(lower,actualHand.sub(actualElbow),end.sub(actualElbow));
    if(handQuaternion)wrist.quaternion.copy(wrist.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(handQuaternion));wrist.updateWorldMatrix(false,true);
  }
  updateWeapon(p){
    this.gun.visible=Boolean(p.alive);if(!p.alive)return;this.setWeapon(p.weapon||'ak47',p.skinId,p.inventory);if(!this.gun.visible||!this.weaponSpec)return;
    if(this.nativeAgent&&this.nativeWeaponAnchor){
      this.group.updateWorldMatrix(true,true);
      const anchor=this.nativeWeaponAnchor.matrixWorld.clone();
      if(this.nativeAimBone){
        const pitch=THREE.MathUtils.clamp(Number(p.pitch)||0,-1.48,1.48),axis=new THREE.Vector3(1,0,0).applyQuaternion(this.group.getWorldQuaternion(new THREE.Quaternion())),rotation=new THREE.Quaternion().setFromAxisAngle(axis,pitch),pivot=this.nativeAimBone.getWorldPosition(new THREE.Vector3());
        // Rotate the authored shoulder/hand pose and the weapon about the same
        // upper-body pivot. Guessed hand IK used to detach the wrists whenever
        // an agent crouched, changed weapon family, or aimed away from level.
        this.aimRestQuaternion=this.nativeAimBone.quaternion.clone();
        const world=this.nativeAimBone.getWorldQuaternion(new THREE.Quaternion()).premultiply(rotation);
        this.nativeAimBone.quaternion.copy(this.nativeAimBone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
        this.nativeAimBone.updateWorldMatrix(false,true);
        const aimMatrix=new THREE.Matrix4().makeTranslation(...pivot).multiply(new THREE.Matrix4().makeRotationFromQuaternion(rotation)).multiply(new THREE.Matrix4().makeTranslation(-pivot.x,-pivot.y,-pivot.z));
        anchor.premultiply(aimMatrix);
      }
      new THREE.Matrix4().copy(this.group.matrixWorld).invert().multiply(anchor).multiply(sourceBasisInverse).decompose(this.gun.position,this.gun.quaternion,this.gun.scale);
      this.gun.updateWorldMatrix(false,true);updateWorldGrips(this.weaponSpec.worldGrips);return;
    }
    const pitch=Number.isFinite(p.pitch)?p.pitch:0,aim=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),pitch);this.gun.quaternion.copy(aim);
    const scale=this.nativeAgent?(p.crouch?.66:1):this.model.scale.y,pistol=getWeapon(this.weaponId).slot===2,knife=this.weaponId==='knife',pivot=new THREE.Vector3(0,1.35*scale,0);
    const grip=new THREE.Vector3(knife?.18:pistol?.15:.10,(knife?1.06:pistol?1.36:1.30)*scale,knife?-.18:pistol?-.46:-.13).sub(pivot).applyQuaternion(aim).add(pivot);
    this.group.updateMatrixWorld(true);
    if(this.handReference.R&&this.arms.R?.Wrist){
      const groupQuaternion=this.group.getWorldQuaternion(new THREE.Quaternion()),rightQ=groupQuaternion.clone().multiply(aim).multiply(this.handReference.R),palm=new THREE.Vector3(0,.07,0).applyQuaternion(rightQ);
      const worldGrip=this.group.localToWorld(grip.clone());this.solveArm('R',worldGrip.sub(palm),rightQ);
      this.gun.position.copy(this.group.worldToLocal(this.arms.R.Wrist.getWorldPosition(new THREE.Vector3()).add(palm)));
      this.gun.updateWorldMatrix(false,true);
      if(this.weaponSpec.support&&this.arms.L?.Wrist){for(const [left,right] of this.supportFingers){const q=right.quaternion;left.quaternion.set(q.x,-q.y,-q.z,q.w);}const leftQ=groupQuaternion.multiply(aim).multiply(this.handReference.L),leftPalm=new THREE.Vector3(0,.07,0).applyQuaternion(leftQ);const support=this.gun.localToWorld(new THREE.Vector3(...this.weaponSpec.support));this.solveArm('L',support.sub(leftPalm),leftQ);}
    }else this.gun.position.copy(grip);
    updateWorldGrips(this.weaponSpec.worldGrips);
  }
  transitionPose(previous,action,duration){
    // fadeOut disables an action, but Three keeps scheduling it until stop().
    // Only fade the outgoing pose. Rapid turns can reuse a still-fading pose.
    if(previous&&previous!==action){
      const weight=previous.getEffectiveWeight();
      if(previous.enabled&&weight>0){
        previous.stopFading().setEffectiveWeight(weight).fadeOut(duration);
        this.fadingActions.add(previous);
      }else previous.stop();
    }
    this.fadingActions.delete(action);
    action.reset().setEffectiveWeight(1).fadeIn(duration);
  }
  advanceAnimations(dt){
    this.mixer.update(dt);
    // Stop after mixer.update, never mutate the active list during iteration.
    for(const action of this.fadingActions){
      if(action.enabled&&action.getEffectiveWeight()>0)continue;
      action.stop();
      this.fadingActions.delete(action);
    }
  }
  animate(name){
    if(!this.actions||this.current===name)return;
    const clip=this.clips.body.get(name)||this.clips.body.get('Idle_Gun')||this.clips.body.values().next().value;
    if(!clip)return;
    const action=this.actions[clip.name]??=this.mixer.clipAction(clip);
    this.transitionPose(this.bodyAction,action,.16);
    const death=name==='Death'||name==='death';
    action.setLoop(death?THREE.LoopOnce:THREE.LoopRepeat,death?1:Infinity);
    action.clampWhenFinished=death;action.play();
    this.bodyAction=action;this.current=name;
  }
  playUpperPose(name,once=false,force=false){
    const clip=this.clips?.upper.get(name);if(!clip||this.upperName===name&&!force)return;const action=this.upperActions[name]??=this.mixer.clipAction(clip);
    this.transitionPose(this.upperActions[this.upperName],action,.08);
    action.setEffectiveTimeScale(1).setLoop(once?THREE.LoopOnce:THREE.LoopRepeat,once?1:Infinity);action.clampWhenFinished=once;action.play();this.upperName=name;
  }
  grenadePose(name,once=false,force=false){
    this.playUpperPose(name,once,force);
  }
  shoot(weapon,now=performance.now()){
    if(!this.nativeAgent||this.disposed)return;
    this.recentShot={weapon,at:now};
  }
  // Keep running and crouching on the lower body. The upper body follows
  // server reload progress or a recent shot, even after a visibility change.
  weaponGesture(p,animation,now=performance.now()){
    const shot=this.recentShot;
    if(shot && (shot.weapon!==p.weapon || !p.alive || p.reloadRemaining>0))this.recentShot=null;
    if(!p.alive || !this.clips?.body.has('lower/'+animation) || UTILITY_IDS.includes(p.weapon) || p.weapon==='c4')return false;
    const reload=p.reloadRemaining>0;
    if(!reload && !this.recentShot)return false;
    const family=animation.split('/')[0],name=family+(reload?'/reload':'/shoot');
    const clip=this.clips.upper.get(name);
    if(!clip)return false;
    const duration=reload?(p.reloadDuration||getWeapon(p.weapon).reloadTime):clip.duration;
    const elapsed=reload?Math.max(0,duration-p.reloadRemaining):(now-shot.at)/1000;
    if(elapsed>=duration){this.recentShot=null;return false;}
    this.throwRemaining=0;
    this.crouched=!!p.crouch;
    this.playUpperPose(name,true);
    const action=this.upperActions[name];
    const progress=elapsed/duration*clip.duration;
    // If another shot arrives during recoil, restart the clip at full weight.
    if(!reload && this.lastGestureShot!==shot){
      this.lastGestureShot=shot;
      action.paused=false;
      action.time=progress;
    }else if(Math.abs(action.time-progress)>.11){
      action.paused=false;
      action.time=progress;
    }
    action.setEffectiveTimeScale(clip.duration/duration);
    return true;
  }
  throwGrenade(mode='full',{weapon=this.weaponId,crouch=this.crouched}={}){
    if(!UTILITY_IDS.includes(weapon))return;
    const name=crouch?(mode==='drop'?'crouchThrowUnderhand':'crouchThrow'):(mode==='drop'?'throwUnderhand':'throw');this.grenadePose(name,true,true);this.throwRemaining=this.upperActions[name]?.getClip().duration||.5;
  }
  updateGrenadePose(p,dt){
    this.crouched=!!p.crouch;
    if(!p.alive||!UTILITY_IDS.includes(p.weapon)){
      if(this.upperName)for(const action of Object.values(this.upperActions)){
        this.fadingActions.delete(action);action.stop();
      }
      this.upperName='';this.throwRemaining=0;return;
    }
    this.throwRemaining=Math.max(0,(this.throwRemaining||0)-dt);if(this.throwRemaining)return;
    const primed=p.grenadeState?.state==='primed';this.grenadePose(p.crouch?(primed?'crouchPullpin':'crouchIdle'):(primed?'pullpin':'idle'),primed);
  }
  update(p,dt,{exactPosition=false,animationRate=60}={}){
    const target=new THREE.Vector3(p.x,p.y,p.z);if(exactPosition||!this.placed||this.group.position.distanceTo(target)>9){this.group.position.copy(target);this.placed=true;}else this.group.position.lerp(target,Math.min(1,dt*15));
    let delta=p.yaw-this.group.rotation.y;delta=Math.atan2(Math.sin(delta),Math.cos(delta));this.group.rotation.y+=delta*(exactPosition?1:Math.min(1,dt*18));
    this.animationElapsed=(this.animationElapsed||0)+dt;
    const stateChanged=this.dead===p.alive||this.weaponId!==p.weapon||this.crouched!==!!p.crouch;
    if(!stateChanged&&this.animationElapsed<1/animationRate)return;
    dt=this.animationElapsed;this.animationElapsed=0;
    this.updatePose(p,dt);
  }
  // Mode adapters can supply interpolated transforms and opt out of the full
  // held model at distance without duplicating rig, animation or aim logic.
  updatePose(p,dt,{showWeapon=true}={}){
    if(this.aimRestQuaternion&&this.nativeAimBone){this.nativeAimBone.quaternion.copy(this.aimRestQuaternion);this.aimRestQuaternion=null;}
    this.dead=!p.alive;
    const moving=Math.hypot(p.vx,p.vz)>.7;
    let animation=this.nativeAgent?choosePlayerAnimation(p,getWeapon(p.weapon)):!p.alive?'Death':moving?(p.weapon==='knife'?'Run':'Run_Shoot'):(p.weapon==='knife'?'Idle_Sword':'Idle_Gun_Pointing');
    const gesture=this.nativeAgent&&this.weaponGesture(p,animation);
    if(gesture||(this.nativeAgent&&p.alive&&UTILITY_IDS.includes(p.weapon)&&(p.grenadeState?.state==='primed'||this.throwRemaining>0)))animation='lower/'+animation;
    this.animate(animation);
    if(!gesture)this.updateGrenadePose(p,dt);
    if(this.mixer)this.advanceAnimations(dt);
    this.updateCorpseGroundFit(p,dt);
    if(!this.nativeAgent)this.model.scale.y=THREE.MathUtils.lerp(this.model.scale.y,p.crouch?.66:1,Math.min(1,dt*16));
    this.ring.visible=p.alive;
    if(showWeapon)this.updateWeapon(p);
    else this.gun.visible=false;
  }
  updateCorpseGroundFit(p,dt){
    if(!this.nativeAgent)return;
    if(p.alive){
      if(this.deathElapsed||this.corpsePitch||this.corpseYOffset){
        this.deathElapsed=0;this.corpsePitch=0;this.corpseYOffset=0;this.corpseSampleKey='';
        this.model.rotation.x=0;this.model.position.y=0;
      }
      return;
    }
    this.deathElapsed=Math.min(2.5,(this.deathElapsed||0)+dt);
    if(p.grounded!==false){
      const key=`${Math.round(p.x*10)},${Math.round(p.y*10)},${Math.round(p.z*10)},${Math.round((p.yaw||0)*10)}`;
      if(this.corpseSampleKey!==key){
        this.corpseSampleKey=key;
        const yFeet=floorHeight(p.x,p.z,p.y+.55,1.5);
        if(yFeet!==null){
          const drop=p.y-yFeet;
          this.corpseYOffset=drop>.015&&drop<.45?-drop:0;
          const yaw=Number.isFinite(p.yaw)?p.yaw:0;
          const yBack=floorHeight(p.x+Math.sin(yaw)*1.05,p.z+Math.cos(yaw)*1.05,p.y+.85,2.2);
          if(yBack!==null){
            const dy=yBack-yFeet;
            this.corpsePitch=Math.abs(dy)<=.80?THREE.MathUtils.clamp(-Math.atan2(dy,1.05),-.60,.60):0;
          }else this.corpsePitch=0;
        }else{this.corpseYOffset=0;this.corpsePitch=0;}
      }
    }else{
      this.corpseSampleKey='';
      this.corpseYOffset=0;
      this.corpsePitch=0;
    }
    const blend=THREE.MathUtils.smoothstep(this.deathElapsed,.45,1.75);
    this.model.rotation.x=this.corpsePitch*blend;
    this.model.position.y=this.corpseYOffset*blend;
  }
  dispose(){
    if(this.disposed)return;this.disposed=true;this.group.removeFromParent();
    disposeInstanceAnimation(this.mixer,this.model);
    this.fadingActions.clear();this.bodyAction=null;
    const skeletons=disposeInstanceSkeletons(this.model);
    for(const [key,item] of this.weaponCache)this.removeWeapon(key,item,skeletons);
    this.weaponSpec=null;
    for(const resource of this.ownedResources)resource.dispose();
    this.ownedResources.clear();this.group.clear();this.gun.clear();
    this.actions={};this.upperActions={};this.upperName='';this.arms={};this.supportFingers=[];this.mixer=null;
  }
}

export class Effects{
  constructor(scene){this.scene=scene;this.items=[];this.impactGeo=new THREE.SphereGeometry(.018,5,4);}
  shot(origin,end,own=false){const a=new THREE.Vector3(origin.x,origin.y,origin.z),b=new THREE.Vector3(end.x,end.y,end.z);const delta=b.clone().sub(a);if(own)a.addScaledVector(delta.clone().normalize(),.6);const geom=new THREE.BufferGeometry().setFromPoints([a,b]);const material=new THREE.LineBasicMaterial({color:0xffdfa1,transparent:true,opacity:.38});const line=new THREE.Line(geom,material);this.scene.add(line);this.items.push({obj:line,life:.07,max:.07,dispose:true});const hit=new THREE.Mesh(this.impactGeo,new THREE.MeshBasicMaterial({color:0xffd39a}));hit.position.copy(b);this.scene.add(hit);this.items.push({obj:hit,life:.16,max:.16,dispose:false});}
  update(dt){for(let i=this.items.length-1;i>=0;i--){const e=this.items[i];e.life-=dt;if(e.life<=0){this.scene.remove(e.obj);if(e.dispose)e.obj.geometry.dispose();e.obj.material.dispose();this.items.splice(i,1);}else if(e.obj.material.transparent)e.obj.material.opacity=.4*e.life/e.max;}}
  clear(){for(const e of this.items){e.obj.removeFromParent();if(e.dispose)e.obj.geometry.dispose();e.obj.material.dispose();}this.items.length=0;}
  dispose(){this.clear();this.impactGeo.dispose();}
}

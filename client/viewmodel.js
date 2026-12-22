import {alignC4Viewmodel,c4Display,c4KeypadText} from './c4-display.js';
import * as THREE from 'three';
import {gameGLTFLoader} from './gltf-loader.js';
import {fetchCachedAsset} from './loading.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { UTILITY_IDS } from '../shared/equipment.js';
import { WEAPONS, getWeapon } from '../shared/weapons.js';
import {cs2FovToVertical} from '../shared/cs2-settings.js';
import { DEFAULT_SKINS, getSkin } from '../shared/skins.js';
import { STARTER_SKINS } from '../shared/progression.js';
import { loadedSkin, requestSkin, resolveFallbackSkin, retainSkin, releaseSkin } from './skin-assets.js';
import { disposeInstanceAnimation, disposeInstanceSkeletons } from './resource-lifecycle.js';
import {DEFAULT_AGENT_IDS,getAgent} from '../shared/agents.js';
import {loadAgentArms,loadedAgentArms,requestAgentArms,retainAgentArms,releaseAgentArms} from './agent-arms.js';
import {DEFAULT_GLOVE_ID,normalizeGloveId} from '../shared/gloves.js';
import {loadedGlove,requestGlove,applyGloveToArms} from './glove-assets.js';
import {playWeaponAction,beginWeaponInspect,cancelWeaponInspect} from './viewmodel-animation.js';
import {muzzleOffset,prepareWeaponBounds} from './weapon-bounds.js';

const loader = gameGLTFLoader();
let animationSource;
const weaponSources = {};
const sourceBasisInverse = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(-.5, -.5, -.5, .5)).invert();
const weaponKeys = { ak47:'rifle', m4a1:'m4a1', awp:'sniper', pistol:'pistol', usp:'usp', knife:'knife' };

export async function loadViewModels(library) {
  Object.assign(weaponSources, library);
  const animUrl = new URL('assets/viewmodel/animations.glb', document.baseURI).href;
  const loadAnim = async () => {
    const resp = await fetchCachedAsset(animUrl);
    if (!resp.ok) throw new Error(`视图动作加载失败 (${resp.status})`);
    const {animations} = await loader.parseAsync(await resp.arrayBuffer(), new URL('.', animUrl).href);
    return {animations};
  };
  const results=await Promise.all([loadAnim(),loadAgentArms('ct-sas'),loadAgentArms('t-phoenix')]);
  animationSource=results[0];
}

const BASE_VIEWMODEL_FOV = cs2FovToVertical(68);
const AIMED_VIEWMODEL_FOV = cs2FovToVertical(45);

/** The original CS2 viewmodel skeleton and .vnmclip poses, in metres.
 * Source 2 Viewer exports the arm and weapon skeletons independently. The
 * weapon is attached to the animated `wpn` joint, cancelling the duplicate
 * Source-to-glTF basis. Skin inverse bind matrices and authored local tracks
 * remain intact: hands, fingers, magazine, slide and bolt share the same pose.
 */
export class ViewWeapon {
  constructor(camera) {
    this.camera = camera;
    camera.fov = BASE_VIEWMODEL_FOV;
    camera.updateProjectionMatrix();
    this.group = new THREE.Group();
    camera.add(this.group);
    this.rig = new THREE.Group();
    this.rig.rotation.y = Math.PI; // glTF weapon forward +Z -> camera forward -Z.
    this.group.add(this.rig);
    this.clock = 0;
    this.aimBlend=0;
    this.id = '';
    this.gloveId = DEFAULT_GLOVE_ID;
    this.cache = new Map();
    this.inverseRig = new THREE.Matrix4();
    this.attachmentMatrix = new THREE.Matrix4();
    this.flashTime = 0;
    this.slash = 0;
    this.reloadActive = false;
    if (!animationSource) throw new Error('The original CS2 viewmodel assets have not loaded.');

  }

  build(id,skinId,agentId,gloveId=DEFAULT_GLOVE_ID) {
    const source = loadedSkin(skinId)||weaponSources[weaponKeys[id]];
    if (!source) throw new Error(`Missing original viewmodel weapon: ${id}`);
    const armSource=loadedAgentArms(agentId);
    if(!armSource)throw new Error(`Missing original first-person agent arms: ${agentId}`);
    const root = new THREE.Group(), arms = clone(armSource.scene), weapon = clone(source.scene), mount = new THREE.Group();
    const disposeGlove = applyGloveToArms(arms, gloveId);
    prepareWeaponBounds(weapon);
    // World models have a convenience wrapper. First-person animation needs
    // the unmodified authored coordinates inside it, never a Box3 recenter.
    const normalization = weapon.getObjectByName('normalization');
    if (normalization) {
      normalization.matrixAutoUpdate = true;
      normalization.position.set(0,0,0);
      normalization.quaternion.identity();
      normalization.scale.set(1,1,1);
      normalization.updateMatrix();
    }
    if(id==='c4')alignC4Viewmodel(weapon);
    root.add(arms, mount); mount.add(weapon);
    const names = new Set();
    root.traverse(o => {
      names.add(o.name);
      if (o.isMesh) {
        o.frustumCulled = false;
        o.castShadow = false;
        o.receiveShadow = false;
        for (const material of [].concat(o.material)) {
          if (material.map) material.map.anisotropy = 4;
        }
      }
    });
    const mixer = new THREE.AnimationMixer(root), actions = {};
    const family=getSkin(skinId)?.animationFamily||id;
    for (const original of (getSkin(skinId)?.animation?source:family===id?animationSource:source).animations) {
      if (!original.name.startsWith(`${family}/`)) continue;
      // Each mixer owns its playback state. The authored keyframe arrays are
      // read-only and can be shared when switching spectator targets.
      const tracks = original.tracks.filter(track => names.has(THREE.PropertyBinding.parseTrackName(track.name).nodeName));
      // Authored static idle poses have a single frame; Three's repeat loop
      // requires a positive duration, otherwise modulo zero produces NaN.
      const clip = new THREE.AnimationClip(original.name,Math.max(.1,original.duration),tracks,original.blendMode);
      actions[original.name.split('/')[1]] = mixer.clipAction(clip);
    }
    const wpn = arms.getObjectByName('wpn');
    retainSkin(skinId);retainAgentArms(agentId);
    const item = { root, arms, weapon, mount, mixer, actions, wpn, current:null, actionName:'',skinId,agentId,gloveId,disposeGlove };
    mixer.addEventListener('finished', event => {
      if (item.current !== event.action) return;
      if (item.actionName === 'plant' && this.planting) return; // Hold the lowered pose until the server resolves the action.
      if(item.actionName==='prepare'&&this.revolverPreparing)return;
      if(item.actionName==='pullpin'&&this.utilityPrimed){this.playOn(item,this.utilityHoldName(),.055);return;}
      this.playOn(item, this.opticActive&&['sg553','aug'].includes(id)?'aimIdle':'idle', .055);
    });

    // The flash lives on the weapon's original bone so it follows recoil and
    // equip motion. It adds no substitute geometry to the real arms or gun.
    const anchor = weapon.getObjectByName('weapon') || weapon;
    const muzzle = muzzleOffset(source,weapon,anchor);
    const flash = new THREE.Mesh(new THREE.ConeGeometry(.014,.075,7), new THREE.MeshBasicMaterial({color:0xffd99a,transparent:true,opacity:.9,depthWrite:false}));
    flash.position.copy(muzzle); flash.rotation.z = -Math.PI/2; flash.visible = false;
    anchor.add(flash);
    const light = new THREE.PointLight(0xffbf78,0,1.5); light.position.copy(muzzle); anchor.add(light);
    Object.assign(item,{flash,light,display:id==='c4'?c4Display(weapon):null});
    this.playOn(item,'idle',0);
    mixer.update(0);
    return item;
  }

  playOn(item, name, fade=.035, duration=0) {
    return playWeaponAction(item,name,fade,duration);
  }

  set(id,skinId,agentId=this.agentId||'ct-sas',gloveId=this.gloveId||DEFAULT_GLOVE_ID) {
    if (!WEAPONS[id]&&!UTILITY_IDS.includes(id)&&id!=='c4') {this.group.visible=false;return;}
    if(UTILITY_IDS.includes(id)||id==='c4')skinId=id;else if(getSkin(skinId)?.weapon!==id)skinId=STARTER_SKINS[id]||DEFAULT_SKINS[id];
    if(!getAgent(agentId))agentId='ct-sas';
    const wantedGlove=normalizeGloveId(gloveId);
    if(this.active&&id===this.id&&skinId===this.skinId&&agentId===this.agentId&&wantedGlove===this.gloveId){
      this.waiting=false;this.rig.visible=true;return;
    }
    requestAgentArms(agentId);
    const fallback=DEFAULT_AGENT_IDS[getAgent(agentId).team];requestAgentArms(fallback);
    const visibleAgent=loadedAgentArms(agentId)?agentId:fallback;
    requestGlove(wantedGlove);
    const visibleGlove=loadedGlove(wantedGlove)?wantedGlove:DEFAULT_GLOVE_ID;
    requestSkin(skinId,{priority:true});
    const fallbackSkin=resolveFallbackSkin(skinId,id);
    if(!loadedSkin(skinId)&&!UTILITY_IDS.includes(id)&&id!=='c4'&&fallbackSkin&&!loadedSkin(fallbackSkin))requestSkin(fallbackSkin,{priority:true});
    const visibleSkin=loadedSkin(skinId)?skinId:UTILITY_IDS.includes(id)||id==='c4'?id:fallbackSkin,cacheKey=id+':'+visibleSkin+':'+visibleAgent+':'+visibleGlove;
    if(!loadedSkin(visibleSkin)||!loadedAgentArms(visibleAgent)){this.waiting=true;this.rig.visible=false;return;}this.waiting=false;this.rig.visible=true;
    if (id === this.id && this.skinId===visibleSkin && this.agentId===visibleAgent && this.gloveId===visibleGlove) return;
    // A cosmetic finishing in the background must not cancel a reload, shot,
    // inspect or grenade hold. Swap at rest without replaying weapon draw.
    const sameWeapon = this.active && id === this.id;
    const nextAction = sameWeapon ? this.active.actionName : 'draw';
    if (sameWeapon && nextAction !== 'idle' && nextAction !== 'aimIdle') return;
    if (this.active) { this.rig.remove(this.active.root); this.active.flash.visible=false; this.active.light.intensity=0; }
    this.id=id;this.skinId=visibleSkin;this.agentId=visibleAgent;this.gloveId=visibleGlove;
    if (!this.cache.has(cacheKey)) this.cache.set(cacheKey,this.build(id,visibleSkin,visibleAgent,visibleGlove));
    this.active=this.cache.get(cacheKey); this.rig.add(this.active.root);
    this.cache.delete(cacheKey);this.cache.set(cacheKey,this.active);
    while(this.cache.size>4){const key=this.cache.keys().next().value,item=this.cache.get(key);this.cache.delete(key);disposeInstanceAnimation(item.mixer,item.root);disposeInstanceSkeletons(item.root);item.disposeGlove?.();item.display?.dispose();item.flash.geometry.dispose();item.flash.material.dispose();item.root.removeFromParent();releaseSkin(item.skinId);releaseAgentArms(item.agentId);}
    this.active.mixer.stopAllAction();
    this.playOn(this.active,nextAction,0);
    this.active.mixer.update(0);
    this.flashTime=0; this.planting=false;this.reloadActive=false;this.utilityPrimed=false;this.utilityReleased=false;this.revolverPreparing=false;
    this.syncAttachment();
  }

  shoot(options={}) {
    if (!this.active) return;
    const heavy=options === true || options?.heavy;
    const mode=options?.mode||this.utilityMode;
    const name=UTILITY_IDS.includes(this.id)?(['underhand','under','low','drop'].includes(mode)?'throwUnderhand':'throw'):this.id==='knife' ? (heavy ? 'heavy' : (this.slash++%2 ? 'shoot2':'shoot')) : this.id==='revolver'&&options?.fireMode==='secondary'?'shoot2':this.id==='elite' ? (this.slash++%2?'shoot2':'shoot') : this.opticActive&&['sg553','aug'].includes(this.id)?'aimShoot':'shoot';
    this.revolverPreparing=false;
    this.utilityPrimed=false;this.utilityReleased=UTILITY_IDS.includes(this.id);
    this.playOn(this.active,name,.025,getWeapon(this.id).unzoomsAfterShot?getWeapon(this.id).fireInterval:0);
    this.flashTime=UTILITY_IDS.includes(this.id)||this.id==='knife'||this.id==='m4a1'||this.id==='usp' ? 0 : .045;
  }

  inspect() {
    return beginWeaponInspect(this.active,{blocked:this.waiting||this.reloadActive||this.utilityPrimed||this.planting||this.revolverPreparing});
  }

  prepareRevolver(preparing,duration=.25){
    if(this.id!=='revolver'||!this.active)return;
    if(preparing&&!this.revolverPreparing)this.playOn(this.active,'prepare',.025,duration);
    else if(!preparing&&this.revolverPreparing&&this.active.actionName==='prepare')this.playOn(this.active,'idle',.025);
    this.revolverPreparing=preparing;
  }

  cancelInspect() {
    return cancelWeaponInspect(this.active,{optic:this.opticActive});
  }

  primeUtility(state){
    if(state?.state!=='primed')this.utilityReleased=false;
    const primed=!this.utilityReleased&&UTILITY_IDS.includes(this.id)&&state?.state==='primed'&&(!state.weapon||state.weapon===this.id);
    const changedMode=this.utilityMode!==state?.mode;this.utilityMode=state?.mode;
    if(primed&&!this.utilityPrimed)this.playOn(this.active,'pullpin',.04);
    else if(primed&&changedMode&&this.active?.actionName.startsWith('hold'))this.playOn(this.active,this.utilityHoldName(),.07);
    if(!primed&&this.utilityPrimed&&(this.active?.actionName==='pullpin'||this.active?.actionName.startsWith('hold')))this.playOn(this.active,'idle',.05);
    this.utilityPrimed=primed;
  }

  utilityHoldName(){return this.utilityMode==='drop'?'holdLow':this.utilityMode==='lob'?'holdMid':'holdHigh';}

  getMuzzleWorldPosition(target=new THREE.Vector3(),worldCamera=this.camera){
    if(!this.active||this.waiting)return null;
    this.syncAttachment();this.active.flash.getWorldPosition(target);
    // The weapon scene has its own origin. Map its camera-space muzzle into
    // the supplied gameplay camera's world, including spectator orientation.
    this.camera.worldToLocal(target);worldCamera.localToWorld(target);return target;
  }

  syncAttachment() {
    const item=this.active;
    if (!item?.wpn) return;
    this.rig.updateWorldMatrix(true,true);
    this.inverseRig.copy(item.root.matrixWorld).invert();
    this.attachmentMatrix.copy(this.inverseRig).multiply(item.wpn.matrixWorld).multiply(sourceBasisInverse);
    this.attachmentMatrix.decompose(item.mount.position,item.mount.quaternion,item.mount.scale);
    item.mount.updateWorldMatrix(false,true);
  }

  update(dt,p,scoped,{optic=false,gloveId=null}={}) {
    dt=Math.min(.1,Math.max(0,dt||0));this.clock+=dt;
    if(p?.weapon)this.set(p.weapon,p.skinId,p.agentId||DEFAULT_AGENT_IDS[p.team]||'ct-sas',gloveId||p.gloveId||this.gloveId||DEFAULT_GLOVE_ID);
    this.group.visible=Boolean(p?.alive&&!scoped&&!this.waiting&&this.id===p?.weapon);
    if(!p||!this.active)return;
    if(this.opticActive!==optic){this.opticActive=optic;if(['sg553','aug'].includes(this.id))this.playOn(this.active,optic?'aimIdle':'idle',.1);}
    this.aimBlend=THREE.MathUtils.lerp(this.aimBlend,optic?1:0,1-Math.exp(-(optic?10:8)*dt));
    const gunFov=THREE.MathUtils.lerp(BASE_VIEWMODEL_FOV,AIMED_VIEWMODEL_FOV,this.aimBlend);
    if(Math.abs(this.camera.fov-gunFov)>.01){this.camera.fov=gunFov;this.camera.updateProjectionMatrix();}
    this.primeUtility(p.grenadeState);
    const planting=this.id==='c4'&&p.bombAction==='plant';
    if(planting){
      if(!this.planting)this.playOn(this.active,'plant',.04,p.bombActionDuration||3);
      // Catch up after delayed frames or joining a spectator view mid-action.
      // A repeated snapshot must not rewind the fingers between key presses.
      const action=this.active.current,progress=THREE.MathUtils.clamp(p.bombProgress||0,0,1);
      action.time=Math.max(action.time,progress*action.getClip().duration);
    }else if(this.planting&&this.active.actionName==='plant')this.playOn(this.active,'idle',.06);
    this.planting=planting;
    const reloading=p.reloadRemaining>0;
    if(reloading&&(!this.reloadActive||getWeapon(p.weapon).reloadStyle==='shell'&&p.reloadRemaining>this.lastReload+.1)){
      const duration=p.reloadDuration||p.reloadRemaining,name=p.reloadEmpty&&this.active.actions.reloadEmpty?'reloadEmpty':'reload';
      this.playOn(this.active,name,.06,duration);this.active.current.time=Math.max(0,p.reloadElapsed||0)*this.active.current.getClip().duration/duration;
    }else if(!reloading&&this.reloadActive&&this.active.actionName.startsWith('reload'))this.playOn(this.active,'idle',.06);
    this.reloadActive=reloading;this.lastReload=p.reloadRemaining;
    this.active.mixer.update(dt);
    if(this.active.display){
      const clip=this.active.current;
      this.active.display.update(planting?c4KeypadText(clip.time/clip.getClip().duration):'');
    }
    const moving=Math.min(1,Math.hypot(p.vx||0,p.vz||0)/5),narrow=Math.max(0,1.35-(this.camera.aspect||1));
    // A subtle locomotion layer leaves the authored wrist/finger poses intact.
    this.group.position.set((Math.sin(this.clock*9)*.0025*moving-narrow*.045)*(1-this.aimBlend),Math.abs(Math.cos(this.clock*9))*.003*moving*(1-this.aimBlend),-narrow*.10*(1-this.aimBlend)+.2032*this.aimBlend);
    this.group.rotation.set(0,Math.sin(this.clock*4.5)*.0015*moving,Math.sin(this.clock*9)*.002*moving);
    this.syncAttachment();
    this.flashTime=Math.max(0,this.flashTime-dt);
    this.active.flash.visible=this.group.visible&&this.flashTime>0;
    this.active.light.intensity=this.active.flash.visible?1.4:0;
  }

  dispose() {
    this.camera.remove(this.group);
    const skeletons=new Set();
    for(const item of this.cache.values()){
      disposeInstanceAnimation(item.mixer,item.root);
      disposeInstanceSkeletons(item.root,skeletons);
      item.disposeGlove?.();
      item.display?.dispose();item.flash.geometry.dispose();item.flash.material.dispose();
      item.root.removeFromParent();
      releaseSkin(item.skinId);
      releaseAgentArms(item.agentId);
    }
    this.cache.clear();
    this.group.clear();this.rig.clear();this.active=null;
  }
}

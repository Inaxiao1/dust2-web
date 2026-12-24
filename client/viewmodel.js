import {WeaponView} from './weapon-view.js';
import {gameGLTFLoader} from './gltf-loader.js';
import {fetchCachedAsset} from './loading.js';
import { UTILITY_IDS } from '../shared/equipment.js';
import { WEAPONS } from '../shared/weapons.js';
import {cs2FovToVertical} from '../shared/cs2-settings.js';
import { DEFAULT_SKINS, getSkin } from '../shared/skins.js';
import { STARTER_SKINS } from '../shared/progression.js';
import { loadedSkin, requestSkin, resolveFallbackSkin, retainSkin, releaseSkin } from './skin-assets.js';
import {DEFAULT_AGENT_IDS,getAgent} from '../shared/agents.js';
import {loadAgentArms,loadedAgentArms,requestAgentArms,retainAgentArms,releaseAgentArms} from './agent-arms.js';
import {DEFAULT_GLOVE_ID,normalizeGloveId} from '../shared/gloves.js';
import {loadedGlove,requestGlove,applyGloveToArms} from './glove-assets.js';

const loader = gameGLTFLoader();
let animationSource;
const weaponSources = {};
const weaponKeys = { ak47:'rifle', m4a1:'m4a1', awp:'sniper', pistol:'pistol', usp:'usp', knife:'knife' };

export async function loadWeaponAnimations(signal) {
  const url = new URL('assets/viewmodel/animations.glb', document.baseURI);
  const response = await fetchCachedAsset(url.href, { signal });
  if (!response.ok) throw new Error('视图动作加载失败 (' + response.status + ')');
  const bytes = await response.arrayBuffer();
  signal?.throwIfAborted?.();
  const { animations } = await loader.parseAsync(bytes, new URL('.', url).href);
  signal?.throwIfAborted?.();
  return { animations };
}

export async function loadViewModels(library) {
  Object.assign(weaponSources, library);
  const results=await Promise.all([loadWeaponAnimations(),loadAgentArms('ct-sas'),loadAgentArms('t-phoenix')]);
  animationSource=results[0];
}

const BASE_VIEWMODEL_FOV = cs2FovToVertical(68);

export class ViewWeapon extends WeaponView {
  constructor(camera, {animationsFor=null}={}) {
    super(camera, BASE_VIEWMODEL_FOV);
    this.animationsFor=animationsFor;
    if (!animationSource && !animationsFor) throw new Error('The original CS2 viewmodel assets have not loaded.');
    this.defaultAgents=DEFAULT_AGENT_IDS;
    this.gloveId=DEFAULT_GLOVE_ID;
  }

  build(id,skinId,agentId,gloveId=DEFAULT_GLOVE_ID) {
    const source = loadedSkin(skinId)||weaponSources[weaponKeys[id]];
    if (!source) throw new Error(`Missing original viewmodel weapon: ${id}`);
    const armSource=loadedAgentArms(agentId);
    if(!armSource)throw new Error(`Missing original first-person agent arms: ${agentId}`);
    const skin=getSkin(skinId),family=skin?.animationFamily||id;
    const animations=skin?.animation||family!==id ? source.animations : (this.animationsFor?.(id) ?? animationSource?.animations);
    const item=this.buildItem({id,skinId,agentId,gloveId,source,armSource,family,animations,applyGlove:applyGloveToArms});
    retainSkin(skinId);retainAgentArms(agentId);
    item.release=()=>{releaseSkin(skinId);releaseAgentArms(agentId);};
    return item;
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
    const visibleSkin=loadedSkin(skinId)?skinId:UTILITY_IDS.includes(id)||id==='c4'?id:fallbackSkin;
    if(!loadedSkin(visibleSkin)||!loadedAgentArms(visibleAgent)){this.waiting=true;this.rig.visible=false;return;}this.waiting=false;this.rig.visible=true;
    this.equip(id,visibleSkin,visibleAgent,visibleGlove);
  }
}

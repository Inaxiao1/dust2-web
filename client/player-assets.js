import * as THREE from 'three';
import {gameGLTFLoader, renderAsset} from './gltf-loader.js';
import {AGENT_ASSETS} from '../shared/agent-assets.js';
import {fetchCachedAsset} from './loading.js';
export {loadAgentArms,requestAgentArms,loadedAgentArms,agentArmsCacheStatus} from './agent-arms.js';

export const DEFAULT_AGENTS=Object.freeze({
 CT:Object.freeze({name:'SAS',label:'默认反恐精英 · SAS',path:'assets/characters-cs2/ct-sas.glb'}),
 T:Object.freeze({name:'Phoenix',label:'默认恐怖分子 · 凤凰战士',path:'assets/characters-cs2/t-phoenix.glb'}),
});

const agents=new Map(),pending=new Map(),retry=new Map();let animationSource=null;
export function preparePlayerRig(source, motions=animationSource){
 if(!motions||source.scene.userData.cs2DefaultAgent)return source;
 const names=new Set();source.scene.traverse(node=>names.add(node.name));
 source.animations=motions.animations.map(original=>new THREE.AnimationClip(
  original.name,Math.max(.1,original.duration),
  original.tracks.filter(track=>names.has(THREE.PropertyBinding.parseTrackName(track.name).nodeName)),
  original.blendMode
 ));
 source.scene.userData.cs2DefaultAgent=true;return source;
}
export function loadedPlayerAsset(id){return agents.get(id);}
export async function loadAgent(id,{onProgress,signal,timeoutMs=0}={}){
 if(agents.has(id))return agents.get(id);if(pending.has(id))return pending.get(id);
 const asset=AGENT_ASSETS[id];if(!asset)throw Error('探员资源尚不可用');
 const task=(async()=>{
  const url=new URL(asset.model,document.baseURI);
  const response=await fetchCachedAsset(url.href,{sha256:asset.sha256,bytes:asset.bytes,onProgress,signal,timeoutMs});
  if(!response.ok)throw Error('探员下载失败');
  const source=renderAsset(await gameGLTFLoader(undefined,{signal}).parseAsync(await response.arrayBuffer(),new URL('.',url).href));
  preparePlayerRig(source);agents.set(id,source);return source;
 })();
 pending.set(id,task);try{return await task;}finally{pending.delete(id);}
}
export function requestAgent(id){if(!id||agents.has(id)||pending.has(id)||(retry.get(id)||0)>performance.now())return;retry.set(id,performance.now()+30000);loadAgent(id,{timeoutMs:8000}).catch(()=>{});}
export async function loadPlayerAssets(loader){
 const animUrl=new URL('assets/characters-cs2/animations.glb',document.baseURI).href;
 const animResp=await fetchCachedAsset(animUrl);
 animationSource={animations:(await loader.parseAsync(await animResp.arrayBuffer(),new URL('.',animUrl).href)).animations};
 const [CT,T]=await Promise.all([loadAgent('ct-sas'),loadAgent('t-phoenix')]);
 for(const source of agents.values())preparePlayerRig(source);
 return {CT,T};
}

/** Native forward/back/strafe pose in the same yaw frame as shared physics. */
export function choosePlayerAnimation(player,weapon={}){
 if(!player.alive)return 'death';
 const family=player.weapon==='knife'||weapon.slot===4?'knife':weapon.slot===2?'pistol':'rifle';
 const speed=Math.hypot(player.vx||0,player.vz||0);
 if(player.grounded===false && Math.abs(player.vy||0)>.2)return `${family}/jump`;
 if(player.crouch)return `${family}/${speed>.3?'crouchMove':'crouchIdle'}`;
 if(speed<.3)return `${family}/idle`;
 if(player.walk)return `${family}/walk`;
 const c=Math.cos(player.yaw||0),s=Math.sin(player.yaw||0),right=c*(player.vx||0)-s*(player.vz||0),forward=-s*(player.vx||0)-c*(player.vz||0);
 const direction=Math.abs(forward)>=Math.abs(right)?(forward>=0?'n':'s'):(right>=0?'e':'w');
 return `${family}/run_${direction}`;
}

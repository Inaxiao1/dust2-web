import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {assetURL,fetchCachedAsset,viewAnimationFamilies} from './loading.js';
import {getSkin} from '../shared/skins.js';

const fullPath='assets/viewmodel/animations.glb';
const loader=new GLTFLoader(),families=new Map(),pending=new Map(),retryAt=new Map();
let full=null;
function embedded(id,skinId){
  const skin=getSkin(skinId);
  return skin?.animation||(skin?.animationFamily&&skin.animationFamily!==id);
}
async function readClips(path,expected,signal){
  const url=new URL(path,document.baseURI),verified=assetURL(url.href);
  const response=verified.startsWith('blob:')?await fetch(verified,{signal}):await fetchCachedAsset(url,{...expected,signal});
  const source=await loader.parseAsync(await response.arrayBuffer(),new URL('.',url).href);
  signal?.throwIfAborted();
  return source.animations;
}
function once(key,work){
  if(!pending.has(key))pending.set(key,work().finally(()=>pending.delete(key)));
  return pending.get(key);
}
function loadFull(signal){
  return full||once(fullPath,async()=>{full=await readClips(fullPath,null,signal);return full;});
}
export async function prepareViewLibrary(signal){
  if(!viewAnimationFamilies)await loadFull(signal);
}
export function weaponClips(id,skinId,source){
  return embedded(id,skinId)?source?.animations:families.get(id)||full;
}
export async function prepareWeaponClips(id,skinId,signal){
  if(embedded(id,skinId)||full||families.has(id))return;
  const entry=viewAnimationFamilies?.get(id);
  if(!entry){await loadFull(signal);return;}
  await once(id,async()=>{
    try{
      const clips=await readClips('assets/viewmodel/optional/clips/'+id+'.glb',entry,signal);
      if(!clips.length||!clips.every(clip=>clip.name.startsWith(id+'/')))throw Error('武器动作组不匹配');
      families.set(id,clips);
    }catch(error){
      signal?.throwIfAborted();
      // A mirror may still contain only the complete, hash-verified library.
      await loadFull(signal);
    }
  });
}
export function requestWeaponClips(id,skinId){
  if(embedded(id,skinId)||pending.has(id)||pending.has(fullPath)||(retryAt.get(id)||0)>performance.now())return;
  prepareWeaponClips(id,skinId).catch(()=>retryAt.set(id,performance.now()+5000));
}

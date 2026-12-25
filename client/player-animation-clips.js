import * as THREE from 'three';

const cachedClips=new WeakMap();

// AnimationMixers bind the shared tracks to each character's own skeleton.
export function playerAnimationClips(source) {
  if(cachedClips.has(source))return cachedClips.get(source);
  const body=new Map(),upper=new Map(),upperBones=new Set();
  const native=source.scene.userData.cs2DefaultAgent;
  if(native)for(const joint of ['spine_3','wpnPivot']){
    source.scene.getObjectByName(joint)?.traverse(bone=>upperBones.add(bone.name));
  }
  const isUpper=track=>upperBones.has(THREE.PropertyBinding.parseTrackName(track.name).nodeName);
  for(const clip of source.animations){
    // Gun recoil stores offsets from the locomotion pose. Treating these as
    // absolute transforms collapses every upper joint onto the spine.
    const recoil=/^(rifle|pistol)\/shoot$/.test(clip.name);
    if(native&&(recoil||clip.name.startsWith('grenade/'))){
      const additive=recoil||/\/(idle|crouchIdle)$/.test(clip.name);
      const tracks=clip.tracks.filter(isUpper).map(track=>{
        if(!additive||!track.name.endsWith('.scale'))return track;
        // Only the additive overlay needs scale offsets. The source also feeds regular poses.
        const offset=track.clone();
        for(let i=0;i<offset.values.length;i++)offset.values[i]-=1;
        return offset;
      });
      upper.set(recoil?clip.name:clip.name.slice('grenade/'.length),new THREE.AnimationClip(clip.name,clip.duration,tracks,additive?THREE.AdditiveAnimationBlendMode:clip.blendMode));
      continue;
    }
    body.set(clip.name,clip);
    if(native&&/^(rifle|knife|pistol)\/(reload|shoot)$/.test(clip.name)){
      const tracks=clip.tracks.filter(isUpper);
      if(tracks.length)upper.set(clip.name,new THREE.AnimationClip('upper/'+clip.name,clip.duration,tracks,clip.blendMode));
    }else if(native&&/^(rifle|knife|pistol)\//.test(clip.name)){
      const name='lower/'+clip.name;
      body.set(name,new THREE.AnimationClip(name,clip.duration,clip.tracks.filter(track=>!isUpper(track)),clip.blendMode));
    }
  }
  const result={body,upper};cachedClips.set(source,result);return result;
}

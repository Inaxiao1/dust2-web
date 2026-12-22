import * as THREE from 'three';

// Bare weapon clones start in the same pose. Only retain measurements, never
// an instance, and keep first-person and world-space normalization separate.
const muzzleOffsets=new WeakMap(),dropLayouts=new WeakMap();
const rigidParts=new WeakMap();

// GLTF material splits often refer to the same vertex streams. For a rigid
// weapon each vertex follows exactly one bone. Measure each part in bind
// space once, then enclose the transformed parts in mesh-local coordinates.
function rigidBoxes(geometry){
  const {position,skinIndex,skinWeight}=geometry.attributes;
  if(!position||!skinIndex||!skinWeight)return null;
  const cached=rigidParts.get(position);
  if(cached&&cached.indices===skinIndex&&cached.weights===skinWeight)return cached.boxes;
  const entry={indices:skinIndex,weights:skinWeight,boxes:null};
  rigidParts.set(position,entry);
  const boxes=new Map(),vertex=new THREE.Vector3();
  for(let i=0;i<position.count;i++){
    if(skinWeight.getX(i)!==1||skinWeight.getY(i)||skinWeight.getZ(i)||skinWeight.getW(i))return null;
    const bone=skinIndex.getX(i);
    let box=boxes.get(bone);
    if(!box){box=new THREE.Box3();boxes.set(bone,box);}
    box.expandByPoint(vertex.fromBufferAttribute(position,i));
  }
  entry.boxes=boxes.size?boxes:null;
  return entry.boxes;
}

function computeWeaponSphere(){
  const boxes=rigidBoxes(this.geometry);
  if(!boxes)return THREE.SkinnedMesh.prototype.computeBoundingSphere.call(this);
  const bounds=new THREE.Box3(),part=new THREE.Box3(),transform=new THREE.Matrix4();
  for(const [index,box] of boxes){
    transform.multiplyMatrices(this.bindMatrixInverse,this.skeleton.bones[index].matrixWorld)
      .multiply(this.skeleton.boneInverses[index]).multiply(this.bindMatrix);
    bounds.union(part.copy(box).applyMatrix4(transform));
  }
  bounds.getBoundingSphere(this.boundingSphere??=new THREE.Sphere());
  this.boundingSphere.radius+=1e-6; // allow for matrix multiplication roundoff
}

export function prepareWeaponBounds(root){
  root.traverse(mesh=>{
    // Keep Three's normal lazy timing so the skeleton has the current pose.
    // Never change a shared geometry, player model or renderer prototype.
    if(mesh.isSkinnedMesh&&!mesh.morphTargetInfluences?.length)mesh.computeBoundingSphere=computeWeaponSphere;
  });
}

// Muzzle and drop placement require the exact box. Share it only within a
// single pose, for material splits with the same bindings and vertex streams.
function measureWeapon(root){
  root.updateMatrixWorld(true);
  const measured=new Map();
  root.traverse(mesh=>{
    if(!mesh.isSkinnedMesh||mesh.morphTargetInfluences?.length)return;
    const {position,skinIndex,skinWeight}=mesh.geometry.attributes;
    const first=measured.get(position);
    if(first&&first.geometry.attributes.skinIndex===skinIndex&&first.geometry.attributes.skinWeight===skinWeight&&
      first.skeleton.boneInverses===mesh.skeleton.boneInverses&&
      first.skeleton.bones.every((bone,i)=>bone===mesh.skeleton.bones[i])&&
      first.bindMatrix.equals(mesh.bindMatrix)&&first.bindMatrixInverse.equals(mesh.bindMatrixInverse)){
      mesh.boundingBox=first.boundingBox.clone();
    }else{
      mesh.computeBoundingBox();
      measured.set(position,mesh);
    }
  });
  return new THREE.Box3().setFromObject(root);
}

export function muzzleOffset(source,weapon,anchor){
  const saved=muzzleOffsets.get(source);
  if(saved)return saved.clone();
  const bounds=measureWeapon(weapon);
  const muzzle=bounds.getCenter(new THREE.Vector3());
  muzzle.y=bounds.min.y+(bounds.max.y-bounds.min.y)*.70;
  muzzle.z=bounds.max.z+.025;
  anchor.worldToLocal(muzzle);
  muzzleOffsets.set(source,muzzle.clone());
  return muzzle;
}

export function placeDroppedWeapon(source,content,group){
  const saved=dropLayouts.get(source);
  if(saved)content.position.copy(saved.position);
  else{
    const box=measureWeapon(content);
    content.position.sub(box.getCenter(new THREE.Vector3()));
  }
  // Lay the authored +Y thickness sideways without rescaling the model.
  group.add(content);
  group.rotation.set(0,0,Math.PI/2);
  group.updateMatrixWorld(true);
  if(saved)return saved.heightOffset;
  const laid=new THREE.Box3().setFromObject(group);
  const heightOffset=laid.getSize(new THREE.Vector3()).y*.5-.08+.006;
  dropLayouts.set(source,{position:content.position.clone(),heightOffset});
  return heightOffset;
}

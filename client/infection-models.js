// Local prototype adapter. Supply the model bytes separately from the game bundle.
// Never retarget these clips to a standard player skeleton.
import { AnimationMixer, Box3, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const infectionModels = Object.freeze({
  alpha: 'Terminator_Tank',
  carrier: 'Ghost_Hunter',
});

export function infectionModelPath(role, view) {
  if (typeof role !== 'string' || !Object.hasOwn(infectionModels, role) || !['first', 'third'].includes(view)) {
    throw new RangeError('Invalid infected role or perspective');
  }
  return infectionModels[role] + '/' + (view === 'first' ? 'FirstPerson' : 'ThirdPerson') + '.glb';
}

export async function parseInfectionModel(role, view, bytes) {
  infectionModelPath(role, view);
  const { scene, animations } = await new GLTFLoader().parseAsync(bytes, '');
  const mixer = new AnimationMixer(scene);
  const clips = new Map(animations.map(c => [c.name, c]));
  const meshes = [];
  scene.traverse(o => {
    if (!o.isSkinnedMesh) return;
    meshes.push(o);
    o.frustumCulled = false;
  });
  let action;
  function play(name) {
    const clip = clips.get(name);
    if (!clip) throw new RangeError('Missing animation: ' + name);
    mixer.stopAllAction();
    action = mixer.clipAction(clip).reset().play();
    mixer.update(0);
    return clip.duration;
  }
  function bounds() {
    scene.updateMatrixWorld(true);
    const box = new Box3();
    for (const m of meshes) {
      m.computeBoundingBox();
      box.union(m.boundingBox.clone().applyMatrix4(m.matrixWorld));
    }
    return box;
  }
  function dispose() {
    mixer.stopAllAction();
    mixer.uncacheRoot(scene);
    scene.removeFromParent();
    const resources = new Set();
    for (const m of meshes) {
      resources.add(m.skeleton);
      resources.add(m.geometry);
      for (const mat of [m.material].flat()) {
        resources.add(mat);
        for (const value of Object.values(mat)) if (value?.isTexture) resources.add(value);
      }
    }
    for (const resource of resources) {
      resource.dispose();
      if (resource.isTexture) resource.image?.close?.();
    }
  }
  if (!meshes.length || !clips.has('Idle')) {
    dispose();
    throw new Error('Expected rigged infected model with an Idle animation');
  }
  play('Idle');
  // First-person assets face +Z. A Three.js camera looks along local -Z.
  if (view === 'first') scene.rotation.y = Math.PI;
  const box = bounds();
  return { scene, mixer, clips, meshes, play, bounds, dispose,
    height: box.getSize(new Vector3()).y, ground: box.min.y };
}

// Local prototype adapter. Supply the model bytes separately from the game bundle.
// Never retarget these clips to a standard player skeleton.
import { AnimationMixer, Box3, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { disposeInstanceAnimation, disposeModelSource } from './resource-lifecycle.js';
import { infectionModelPath } from '../shared/infection-models.js';
export { infectionModels, infectionModelPath } from '../shared/infection-models.js';

export async function parseInfectionModel(role, view, bytes, material) {
  infectionModelPath(role, view);
  const { scene, animations, parser } = await new GLTFLoader().parseAsync(bytes, '');
  const mixer = new AnimationMixer(scene);
  const clips = new Map(animations.map((c) => [c.name, c]));
  const meshes = [];
  scene.traverse((o) => {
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
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    disposeInstanceAnimation(mixer, scene);
    disposeModelSource(scene, material);
  }
  if (!meshes.length || !clips.has('Idle')) {
    dispose();
    throw new Error('Expected rigged infected model with an Idle animation');
  }
  if (material) {
    if (
      view !== 'first' ||
      !material.isMaterial ||
      meshes.length !== 1 ||
      parser.json.materials?.length ||
      parser.json.images?.length
    ) {
      dispose();
      throw Error('Unexpected shared material layout');
    }
    // GLTFLoader allocates a default material for an untextured primitive.
    meshes[0].material.dispose();
    meshes[0].material = material;
  }
  play('Idle');
  // First-person assets face +Z. A Three.js camera looks along local -Z.
  if (view === 'first') scene.rotation.y = Math.PI;
  const box = bounds();
  const sharedMaterial = meshes.length === 1 && meshes[0].material?.isMaterial ? meshes[0].material : null;
  return {
    scene,
    mixer,
    clips,
    meshes,
    play,
    bounds,
    dispose,
    sharedMaterial,
    height: box.getSize(new Vector3()).y,
    ground: box.min.y,
  };
}

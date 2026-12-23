import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { prepareWeaponBounds } from '../weapon-bounds.js';

// Keep one pair of arms. The selected gun and the sidearm are loaded on demand.
// The fallback remains visible until BOTH the motion library and geometry arrive.
export function createArsenal() {
  const loader = new GLTFLoader(),
    pending = new Map();
  const basis = new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion(-0.5, -0.5, -0.5, 0.5)).invert();
  const load = (key) => {
    if (!pending.has(key)) pending.set(key, loader.loadAsync('/gear/' + key));
    return pending.get(key);
  };
  const ready = new Map();
  const warming = new Set();
  function preload(id) {
    if (warming.has(id)) return;
    warming.add(id);
    const lib = ['p90', 'm249', 'negev'].includes(id) ? id + '-motion' : 'motion';
    Promise.all([load('arms'), load(lib), load(id)])
      .then(([arms, library, weapon]) => {
        const item = weapon.scene;
        const normalization = item.getObjectByName('normalization');
        if (normalization) {
          normalization.matrixAutoUpdate = true;
          normalization.position.set(0, 0, 0);
          normalization.quaternion.identity();
          normalization.scale.setScalar(1);
        }
        prepareWeaponBounds(item);
        const mount = new T.Group(),
          root = new T.Group();
        root.rotation.y = Math.PI;
        mount.add(item);
        root.add(mount);
        const names = new Set();
        for (const part of [arms.scene, item])
          part.traverse((o) => {
            names.add(o.name);
            if (o.isMesh) o.frustumCulled = false;
          });
        const clips = new Map();
        for (const original of library.animations) {
          if (!original.name.startsWith(id + '/')) continue;
          const tracks = original.tracks.filter((t) =>
            names.has(T.PropertyBinding.parseTrackName(t.name).nodeName)
          );
          clips.set(
            original.name.split('/')[1],
            new T.AnimationClip(original.name, Math.max(0.1, original.duration), tracks)
          );
        }
        const pivot = arms.scene.getObjectByName('wpn');
        if (!pivot || !clips.has('idle')) return;
        ready.set(id, { root, clips, mount, pivot, arms: arms.scene });
      })
      .catch((e) => console.warn('使用备用武器外观', id, e.message));
  }
  let current, action, mixer;
  const inverse = new T.Matrix4();
  function equip(id) {
    if (current) {
      mixer.stopAllAction();
      mixer.uncacheRoot(current.root);
      current.arms.removeFromParent();
    }
    current = ready.get(id);
    action = null;
    if (!current) return;
    current.root.add(current.arms);
    mixer = new T.AnimationMixer(current.root);
    return current.root;
  }
  function animate(dt, shoot, reload) {
    if (!current) return;
    const { root, clips, mount, pivot } = current;
    const name = reload && clips.has('reload') ? 'reload' : shoot && clips.has('shoot') ? 'shoot' : 'idle';
    const next = mixer.clipAction(clips.get(name));
    if (action !== next) {
      action?.stop();
      action = next.reset().play();
      if (name === 'reload') action.setDuration(Math.max(0.1, reload));
    }
    mixer.update(dt);
    root.updateWorldMatrix(true, true);
    inverse.copy(root.matrixWorld).invert().multiply(pivot.matrixWorld).multiply(basis);
    inverse.decompose(mount.position, mount.quaternion, mount.scale);
  }
  return { preload, ready, equip, animate };
}

import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { prepareWeaponBounds } from '../weapon-bounds.js';

// Keep one pair of arms. The selected gun and the sidearm are loaded on demand.
// The fallback remains visible until BOTH the motion library and geometry arrive.
export function createArsenal(blade) {
  const loader = new GLTFLoader(),
    pending = new Map();
  const basis = new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion(-0.5, -0.5, -0.5, 0.5)).invert();
  const load = (key) => {
    if (!pending.has(key))
      pending.set(
        key,
        loader.loadAsync('gear/' + key).catch((e) => {
          pending.delete(key);
          throw e;
        })
      );
    return pending.get(key);
  };
  const ready = new Map();
  const warming = new Set();
  function preload(id) {
    if (warming.has(id)) return;
    warming.add(id);
    const lib = (id === 'dual' ? 'knife' : id) + '-motion';
    const melee = id === 'knife' || id === 'dual';
    Promise.all([load('arms'), load(lib), melee ? null : load(id)])
      .then(([arms, library, weapon]) => {
        const item = weapon?.scene ?? new T.Group();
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
          if (!original.name.startsWith((melee ? 'knife' : id) + '/')) continue;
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
        const blades = [];
        if (melee)
          for (const side of id === 'dual' ? [-1, 1] : [1]) {
            const edge = blade(false);
            const hand = arms.scene.getObjectByName(side === 1 ? 'hand_R' : 'hand_L');

            blades.push({ edge, hand });
          }
        const pairs = [];
        if (id === 'dual')
          arms.scene.traverse((bone) => {
            if (!/^finger_.*_R$/.test(bone.name)) return;
            const other = arms.scene.getObjectByName(bone.name.slice(0, -1) + 'L');
            if (other) pairs.push([bone, other]);
          });
        ready.set(id, { root, clips, mount, pivot, arms: arms.scene, blades, pairs });
      })
      .catch((e) => {
        warming.delete(id);
        console.warn('使用备用武器外观', id, e.message);
      });
  }
  let current, action, mixer;
  const inverse = new T.Matrix4();
  function equip(id) {
    if (current) {
      mixer.stopAllAction();
      mixer.uncacheRoot(current.root);
      current.arms.removeFromParent();
      for (const { edge } of current.blades) edge.removeFromParent();
    }
    current = ready.get(id);
    action = null;
    if (!current) return;
    for (const { hand, edge } of current.blades) hand.add(edge);
    current.root.add(current.arms);
    mixer = new T.AnimationMixer(current.root);
    if (current.blades.length) {
      // Compute hand-local sockets from the authored idle pose, once per equip.
      action = mixer.clipAction(current.clips.get('idle')).play();
      mixer.update(0.01);
      current.root.updateMatrixWorld(true);
      for (const { hand, edge } of current.blades) {
        const right = hand.name === 'hand_R';
        const forward = new T.Vector3(right ? -0.18 : 0.03, 0.62, 0.79).normalize();
        const across = new T.Vector3(-1, 0, 0);
        const normal = across.clone().cross(forward).normalize();
        across.crossVectors(forward, normal);
        const grip = new T.Matrix4().makeBasis(across, forward, normal);
        grip.setPosition(right ? -0.089 : 0.199, right ? -0.112 : -0.145, right ? 0.492 : 0.569);
        const inv = new T.Matrix4().copy(hand.matrixWorld).invert().multiply(current.root.matrixWorld);
        inv.multiply(grip).decompose(edge.position, edge.quaternion, edge.scale);
        edge.scale.multiplyScalar(0.88);
      }
    }
    return current.root;
  }
  function animate(dt, shoot, reload, heavy) {
    if (!current) return;
    const { root, clips, mount, pivot } = current;
    const name =
      shoot && heavy && clips.has('heavy')
        ? 'heavy'
        : reload && clips.has('reload')
          ? 'reload'
          : shoot && clips.has('shoot')
            ? 'shoot'
            : 'idle';
    const next = mixer.clipAction(clips.get(name));
    if (action !== next) {
      action?.stop();
      action = next.reset().play();
      if (current.blades.length && shoot) action.setDuration(heavy ? 0.85 : 0.49);
      if (name === 'reload') action.setDuration(Math.max(0.1, reload));
    }
    mixer.update(dt);
    for (const [right, left] of current.pairs) {
      const q = right.quaternion;
      left.quaternion.copy(q);
    }
    if (current.blades.length) return;
    root.updateWorldMatrix(true, true);
    inverse.copy(root.matrixWorld).invert().multiply(pivot.matrixWorld).multiply(basis);
    inverse.decompose(mount.position, mount.quaternion, mount.scale);
  }
  return { preload, ready, equip, animate };
}

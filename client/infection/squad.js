import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

// A single rig and animation library shared by the defending team.
export async function squadAssets() {
  const loader = new GLTFLoader();
  const [{ scene }, { animations }] = await Promise.all(
    ['squad', 'stances'].map((key) => loader.loadAsync(new URL('gear/' + key, location.href).href))
  );
  const bones = new Set();
  scene.traverse((o) => bones.add(o.name));
  const clips = new Map();
  for (const clip of animations) {
    if (!/^(rifle|knife|pistol)\//.test(clip.name)) continue;
    const tracks = clip.tracks.filter((t) => bones.has(T.PropertyBinding.parseTrackName(t.name).nodeName));
    clips.set(clip.name, new T.AnimationClip(clip.name, clip.duration, tracks));
  }
  if (!clips.has('rifle/idle') || !scene.getObjectByName('wpn')) throw Error('缺少持枪姿态');
  return { scene, clips };
}

// The local weapon bone points along X with Z up. Keep an inexpensive silhouette
// in third person to avoid downloading one full gun skin per remote player.
function heldGun(shape, id) {
  const pistol = id === 'deagle',
    heavy = ['negev', 'm249'].includes(id),
    sniper = id === 'awp';
  return shape('remote-' + id, (b) => {
    const steel = 0x303742,
      rubber = 0x131820,
      wood = id === 'ak47' ? 0x974c28 : 0x445461;
    const length = pistol ? 0.15 : sniper ? 0.8 : 0.56;
    b(steel, 0, 0, 0, pistol ? 0.21 : 0.46, 0.068, 0.087);
    b(rubber, -0.105, 0, -0.072, 0.074, 0.048, 0.14);
    b(rubber, length * 0.5, 0, 0.01, length, 0.031, 0.032);
    if (pistol) return;
    b(wood, -0.32, 0, -0.028, 0.22, 0.056, 0.088);
    b(wood, 0.265, 0, 0.003, 0.22, 0.065, 0.074);
    b(rubber, 0.072, 0, -0.104, heavy ? 0.17 : 0.077, heavy ? 0.14 : 0.05, heavy ? 0.155 : 0.205);
    b(rubber, 0.014, 0, 0.076, sniper ? 0.3 : 0.075, 0.047, 0.054);
    b(steel, length - 0.04, 0, 0.01, 0.102, 0.046, 0.045);
  });
}

export function squadMember(source, guard, shape, blade) {
  const node = clone(source.scene);
  const mixer = new T.AnimationMixer(node);
  const pivot = node.getObjectByName('wpn');
  const left = node.getObjectByName('hand_L');
  const right = node.getObjectByName('hand_R');
  if (guard) {
    const head = node.getObjectByName('head_0');
    // The crest follows the head through crouch, turns and jumps.
    const crest = shape('sentinel', (b) => {
      b(0xe7ae50, 0, 0, 0, 0.045, 0.245, 0.16);
      b(0x123d45, 0.016, 0, 0, 0.031, 0.252, 0.112);
      b(0x8fffe7, 0.034, 0, 0.022, 0.018, 0.257, 0.029);
      for (const side of [-1, 1]) {
        b(0xeac277, 0.064, 0.106 * side, 0, 0.16, 0.028, 0.042, 0, side * 0.22);
        b(0x137571, 0.102, 0.103 * side, 0, 0.081, 0.034, 0.026);
      }
    });
    crest.position.set(0.079, 0, 0.017);
    head.add(crest);
    for (const hand of [left, right]) {
      const cuff = shape('bracer', (b) => {
        b(0x145457, 0, 0, 0, 0.146, 0.117, 0.118);
        for (const x of [-0.062, 0.062]) b(0xf1b959, x, 0, 0, 0.022, 0.13, 0.13);
      });
      cuff.position.x = hand === left ? -0.077 : 0.077;
      hand.add(cuff);
    }
  }
  let action,
    weapon,
    gun,
    knives = [],
    lastSwing;
  return {
    node,
    animate(p, dt, until, t) {
      const id = guard ? 'dual' : p.weapon;
      if (weapon !== id) {
        gun?.removeFromParent();
        for (const knife of knives) knife.removeFromParent();
        knives = [];
        if (guard || id === 'knife') {
          for (const side of guard ? [-1, 1] : [1]) {
            const knife = blade(false);
            knife.position.set(-side * 0.078, 0.025, 0.007);
            knife.rotation.z = side * 0.52;
            (side === 1 ? right : left).add(knife);
            knives.push(knife);
          }
        } else {
          gun = heldGun(shape, id);
          pivot.add(gun);
        }
        weapon = id;
      }
      const family = guard || id === 'knife' ? 'knife' : id === 'deagle' ? 'pistol' : 'rifle';
      const pose = !p.ground
        ? 'jump'
        : p.height < 1.6
          ? p.moving
            ? 'crouchMove'
            : 'crouchIdle'
          : until > t
            ? 'shoot'
            : p.moving
              ? 'run_n'
              : 'idle';
      const next = mixer.clipAction(
        source.clips.get(family + '/' + pose) ||
          source.clips.get(family + '/idle') ||
          source.clips.get('rifle/idle')
      );
      if (next !== action || (pose === 'shoot' && lastSwing !== until)) {
        if (next !== action) action?.fadeOut(0.095);
        next.reset();
        if (action && action !== next) next.fadeIn(0.075);
        action = next.play();
        lastSwing = until;
      }
      mixer.update(dt);
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(node);
      node.traverse((o) => o.skeleton?.dispose());
    },
  };
}

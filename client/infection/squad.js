import { mountSunBlade, mirrorGrip } from './sun-blades.js';
import { loadedSkin, requestSkin, weaponSkinId } from '../skin-assets.js';
import { gameGLTFLoader } from '../gltf-loader.js';
import { getStaticRuntime } from '../../shared/static-runtime.js';
import { PlayerModel } from '../models.js';
import { readRoomModel } from '../role-models.js';
import { disposeModelSource } from '../resource-lifecycle.js';
import { preparePlayerRig } from '../player-assets.js';

// Reuse the standard rig preparation with the two files served by this map.
export async function squadAssets(signal) {
  const loader = gameGLTFLoader();
  const [agent, motions] = await Promise.allSettled(
    ['squad', 'stances'].map(async (key) => {
      const bytes = await readRoomModel(getStaticRuntime()
        ? 'assets/characters-cs2/' + (key === 'squad' ? 'ct-sas' : 'animations') + '.glb'
        : 'gear/' + key, signal);
      return loader.parseAsync(bytes, new URL('gear/', location.href).href);
    })
  );
  const scene = agent.value?.scene;
  try {
    if (agent.status === 'rejected') throw agent.reason;
    if (motions.status === 'rejected') throw motions.reason;
    if (!motions.value.animations.some((c) => c.name === 'rifle/idle') || !scene.getObjectByName('wpn'))
      throw Error('缺少持枪姿态');
    return preparePlayerRig({ scene }, motions.value);
  } catch (error) {
    disposeModelSource(scene);
    throw error;
  }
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

export function squadMember(source, guard, shape, blade, geometry) {
  const actor = new PlayerModel('CT', null, 'ct-sas', { source, weaponId: null });
  actor.ring.removeFromParent();
  const node = actor.model;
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
  let weapon,
    fallback,
    lastSwing,
    lastThrow,
    lastX,
    lastZ,
    vx = 0,
    vz = 0;
  const grip = guard ? mirrorGrip(node) : null;
  const blades = guard ? [mountSunBlade(left, -1), mountSunBlade(right, 1)] : null;
  function attachBlade(side) {
    const knife = blade(false);
    knife.position.set(-side * 0.078, 0.025, 0.007);
    knife.rotation.z = side * 0.52;
    (side === 1 ? right : left).add(knife);
    return knife;
  }
  return {
    node: actor.group,
    headingOffset: 0,
    animate(p, dt, until, t, detailed, serverTime) {
      const throwing = !guard && p.throwUntil > serverTime;
      const id = guard ? 'knife' : throwing ? 'hegrenade' : p.weapon;
      if (throwing && p.throwUntil !== lastThrow) {
        lastThrow = p.throwUntil;
        actor.throwGrenade('full', { weapon: id, crouch: p.height < 1.6 });
      }
      if (until > t && until !== lastSwing) {
        actor.shoot(id);
        lastSwing = until;
      }
      // Direction is available from successive authoritative positions.
      // Preserve it between snapshots without adding velocity to the protocol.
      const dx = p.x - lastX,
        dz = p.z - lastZ;
      const distance = Math.hypot(dx, dz);
      if (!p.moving) vx = vz = 0;
      else if (distance > 0 && distance < 2) {
        vx = dx / distance;
        vz = dz / distance;
      } else if (!vx && !vz) {
        vx = -Math.sin(p.yaw);
        vz = -Math.cos(p.yaw);
      }
      lastX = p.x;
      lastZ = p.z;
      const near = !guard && !throwing && detailed && !geometry.disabled;
      // The held prop already covers loading. Don't fetch an extra cosmetic
      // fallback while the remote starter model is decoding.
      const skinId = near ? weaponSkinId(id, null) : null;
      const ready = near && (!skinId || !!loadedSkin(skinId));
      if (near && !ready) requestSkin(skinId);
      actor.updatePose(
        {
          alive: true,
          weapon: id,
          inventory: [id],
          pitch: p.pitch,
          yaw: p.yaw,
          vx,
          vz,
          vy: p.ground ? 0 : 1,
          grounded: p.ground,
          crouch: p.height < 1.6,
          walk: p.quiet,
          reloadRemaining: p.reloadUntil ? Math.max(0, p.reloadUntil - serverTime) : 0,
        },
        dt,
        { showWeapon: ready }
      );
      if (guard) {
        // Third-person blades share the same, frame-wide sweep.
        blades[0].material.uniforms.seconds.value = t;
        for (const [r, l] of grip) l.quaternion.copy(r.quaternion);
        return;
      }
      if (actor.gun.visible && !geometry.apply(actor.weaponSpec.visual)) actor.gun.visible = false;
      if (id !== weapon) {
        fallback?.removeFromParent();
        fallback = null;
        weapon = id;
      }
      if (throwing) return;
      if (!actor.gun.visible && !fallback) {
        if (id === 'knife') fallback = attachBlade(1);
        else {
          fallback = heldGun(shape, id);
          pivot.add(fallback);
        }
      }
      if (fallback) fallback.visible = !actor.gun.visible;
    },
    dispose: () => actor.dispose(),
  };
}

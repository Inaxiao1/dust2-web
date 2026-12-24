import { getStaticRuntime } from '../../shared/static-runtime.js';
import { mountSunBlade, mirrorGrip, wristPose, edgeWake } from './sun-blades.js';
import { gameGLTFLoader } from '../gltf-loader.js';
import { readRoomModel } from '../role-models.js';
import { ViewWeapon, loadWeaponAnimations } from '../viewmodel.js';
import { loadWeaponSkin, weaponSkinId, loadedSkin } from '../skin-assets.js';
import { loadGlove } from '../glove-assets.js';
import { loadAgentArms } from '../agent-arms.js';
import { STARTER_SKINS, STARTER_AGENTS, STARTER_GLOVE_ID } from '../../shared/progression.js';
import { getSkin } from '../../shared/skins.js';
import { UTILITY_ASSETS } from '../../shared/utility-assets.js';
import { readLocalEquipment } from '../toy-cloud-progress.js';

// First-person human weapons use the team's rig, assets, LRU and glove binding.
// The guardian needs a distinct cache entry with two blades and a mirrored grip.
export class InfectionWeapons extends ViewWeapon {
  constructor(camera) {
    const motion = new Map();
    super(camera, { animationsFor: (id) => motion.get(id) });
    this.motion = motion;
    this.equipment = readLocalEquipment();
    this.ready = new Map();
    this.loading = new Map();
    this.retryAt = new Map();
    this.controller = new AbortController();
    this.loader = gameGLTFLoader(undefined, { signal: this.controller.signal });
  }
  async loadAppearance() {
    const { agents, glove } = this.equipment;
    const opts = { timeoutMs: 8000, signal: this.controller.signal };
    const [agentId, gloveId] = await Promise.all([
      loadAgentArms(agents.CT, opts)
        .then(() => agents.CT)
        .catch(async (error) => {
          if (opts.signal.aborted || agents.CT === STARTER_AGENTS.CT) throw error;
          await loadAgentArms(STARTER_AGENTS.CT, opts);
          return STARTER_AGENTS.CT;
        }),
      loadGlove(glove, opts)
        .then(() => glove)
        .catch(() => STARTER_GLOVE_ID),
    ]);
    return { agentId, gloveId };
  }
  preload(id) {
    if (!id || this.controller.signal.aborted) return;
    const loaded = this.ready.get(id);
    if (loaded && loadedSkin(loaded.skinId)) return;
    if (performance.now() < this.retryAt.get(id)) return;
    if (this.loading.has(id)) return this.loading.get(id);
    this.appearance ??= this.loadAppearance().catch((e) => {
      this.appearance = null;
      throw e;
    });
    const job = this.loadItem(id)
      .then(() => this.retryAt.delete(id))
      .catch((e) => {
        if (this.controller.signal.aborted) return;
        this.retryAt.set(id, performance.now() + 10000);
        console.warn('使用备用武器外观', id, e.message);
      })
      .finally(() => this.loading.delete(id));
    this.loading.set(id, job);
    return job;
  }
  async loadItem(id) {
    const dual = id === 'dual',
      gun = dual ? 'knife' : id;
    const utility = gun === 'hegrenade';
    const requested = weaponSkinId(gun, dual ? STARTER_SKINS.knife : this.equipment.skins[gun]);
    const { signal } = this.controller;
    const [model, appearance] = await Promise.all([
      loadWeaponSkin(requested, { priority: !utility, timeoutMs: 9000, signal, fallbackToDefault: !utility && !dual }),
      this.appearance,
    ]);
    if (signal.aborted) return;
    if (!model) throw Error('武器外观暂不可用');
    const { id: skinId, source } = model;
    const skin = getSkin(skinId) || UTILITY_ASSETS[skinId];
    const family = dual ? 'knife' : skin.animationFamily || gun;
    let animations = source.animations;
    if (dual || (!skin.animation && family === gun)) {
      if (getStaticRuntime()) {
        this.commonMotion ??= loadWeaponAnimations(signal)
          .then(clip => clip.animations)
          .catch(error => { this.commonMotion = null; throw error; });
        const clips = await this.commonMotion;
        if (signal.aborted) return;
        this.motion.set(id, clips);
      } else if (!this.motion.has(id)) {
        const bytes = await readRoomModel('gear/' + id + '-motion?v=2', signal, utility);
        if (signal.aborted) return;
        const clip = await this.loader.parseAsync(bytes, new URL('gear/', location.href).href);
        if (signal.aborted) return;
        this.motion.set(id, clip.animations);
      }
      animations = this.motion.get(id);
    }
    if (!animations.some((c) => c.name === family + '/idle')) throw Error('Missing idle clip');
    if (utility && !animations.some((c) => c.name === family + '/throw')) throw Error('Missing throw clip');
    this.ready.set(id, { skinId, ...appearance });
  }
  set(id, key) {
    const item = this.ready.get(key);
    if (!item || !loadedSkin(item.skinId)) {
      this.preload(key);
      this.waiting = true;
      this.rig.visible = false;
      return;
    }
    if (key === 'dual') this.equip(id, 'dual', item.agentId, item.gloveId);
    else super.set(id, item.skinId, item.agentId, item.gloveId);
  }
  build(id, skinId, agentId, gloveId) {
    if (skinId !== 'dual') return super.build(id, skinId, agentId, gloveId);
    const stock = this.ready.get('dual').skinId;
    const item = super.build(id, stock, agentId, gloveId, { family: 'knife', animations: this.motion.get('dual') });
    item.skinId = skinId;
    item.weapon.visible = false;
    item.pairs = mirrorGrip(item.arms);
    item.blades = [-1, 1].map((side) =>
      mountSunBlade(item.arms.getObjectByName(side === 1 ? 'hand_R' : 'hand_L'), side, true),
    );
    item.wrists = item.blades.map((blade, i) => wristPose(blade, i === 0 ? -1 : 1));
    item.handPosition = item.root.position.clone();
    item.wakes = item.blades.map((blade) => edgeWake(item.root, blade));
    const release = item.release;
    item.release = () => {
      for (const wake of item.wakes) wake.dispose();
      for (const blade of item.blades) blade.traverse((m) => m.material.dispose());
      release();
    };
    return item;
  }
  update(dt, player, ...options) {
    // Quick throws are already released. Enter the native throw action before
    // advancing the mixer so an unrelated draw pose never occupies a frame.
    if (player?.weapon === 'hegrenade' && player.throwUntil && this.throwUntil !== player.throwUntil) {
      this.set(player.weapon, player.skinId);
      if (!this.waiting && this.active && this.id === 'hegrenade') {
        this.shoot({ mode: 'full' });
        const action = this.active.current;
        action.time = Math.max(0, action.getClip().duration - player.throwRemaining);
        this.throwUntil = player.throwUntil;
      }
    } else if (player?.weapon !== 'hegrenade') this.throwUntil = 0;
    this.restoreGrip();
    super.update(dt, player, ...options);
    if (this.active?.blades) {
      const { pairs, blades, wrists, wakes, actionName, current } = this.active;
      for (const [right, left] of pairs) left.quaternion.copy(right.quaternion);
      const swing = actionName === 'heavy' || actionName === 'shoot' || actionName === 'shoot2';
      const pulse =
        swing && current ? Math.max(0, Math.sin((Math.PI * current.time) / current.getClip().duration)) : 0;
      // A chained slash can replace the clip before the previous swing settles.
      // Ease the off hand back rather than snapping it through the returning blade.
      const hand = blades[1].parent.getWorldPosition(this.active.handPosition);
      const x = this.camera.worldToLocal(hand).x;
      const crossing = Math.min(1, Math.max(0, (0.055 - x) / 0.21));
      const clearance = Math.max(crossing, actionName === 'shoot' ? pulse : 0, (this.active.clearance ?? 0) - dt * 5);
      this.active.clearance = clearance;
      for (const wrist of wrists) wrist.apply(clearance);
      for (const wake of wakes) wake.update(swing, dt);
      for (const blade of blades) {
        const { seconds, strike } = blade.material.uniforms;
        seconds.value += dt;
        strike.value = pulse;
      }
    }
  }
  restoreGrip() {
    if (this.active?.wrists) for (const wrist of this.active.wrists) wrist.restore();
  }
  dispose() {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    this.reset();
    super.dispose();
    this.ready.clear();
    this.loading.clear();
    this.motion.clear();
    this.retryAt.clear();
    this.appearance = null;
  }
  reset() {
    this.restoreGrip();
    if (this.active?.wakes) {
      this.active.clearance = 0;
      for (const wake of this.active.wakes) wake.update(false, 0);
    }
    this.group.visible = false;
    this.rig.clear();
    this.active = null;
    this.id = '';
    this.flashTime = 0;
    this.throwUntil = 0;
    this.reloadActive = false;
  }
}

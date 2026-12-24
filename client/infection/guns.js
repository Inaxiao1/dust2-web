import { getStaticRuntime } from '../../shared/static-runtime.js';
import * as T from 'three';
import { gameGLTFLoader } from '../gltf-loader.js';
import { readRoomModel } from '../role-models.js';
import { ViewWeapon } from '../viewmodel.js';
import { loadSkin, loadedSkin, retainSkin, releaseSkin } from '../skin-assets.js';
import { loadGlove, applyGloveToArms } from '../glove-assets.js';
import { loadAgentArms, loadedAgentArms, retainAgentArms, releaseAgentArms } from '../agent-arms.js';
import { STARTER_SKINS, STARTER_AGENTS, STARTER_GLOVE_ID } from '../../shared/progression.js';
import { getSkin } from '../../shared/skins.js';
import { UTILITY_ASSETS } from '../../shared/utility-assets.js';
import { readLocalEquipment } from '../toy-cloud-progress.js';

// First-person human weapons use the team's rig, assets, LRU and glove binding.
// The guardian needs a distinct cache entry with two blades and a mirrored grip.
export class InfectionWeapons extends ViewWeapon {
  constructor(camera, blade) {
    const motion = new Map();
    super(camera, { animationsFor: (id) => motion.get(id) });
    this.motion = motion;
    this.blade = blade;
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
    let skinId = utility ? gun : dual ? STARTER_SKINS.knife : this.equipment.skins[gun];
    const { signal } = this.controller;
    const opts = { priority: !utility, timeoutMs: 9000, signal };
    const model = loadSkin(skinId, opts).catch((e) => {
      if (signal.aborted || utility || skinId === STARTER_SKINS[gun]) throw e;
      skinId = STARTER_SKINS[gun];
      return loadSkin(skinId, opts);
    });
    const [source, appearance] = await Promise.all([model, this.appearance]);
    if (signal.aborted) return;
    const skin = getSkin(skinId) || UTILITY_ASSETS[skinId];
    const family = dual ? 'knife' : skin.animationFamily || gun;
    let animations = source.animations;
    if (dual || (!skin.animation && family === gun)) {
      if (getStaticRuntime()) {
        this.commonMotion ??= readRoomModel('assets/viewmodel/animations.glb', signal)
          .then(bytes => this.loader.parseAsync(bytes, ''))
          .then(clip => clip.animations)
          .catch(error => { this.commonMotion = null; throw error; });
        this.motion.set(id, await this.commonMotion);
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
    const item = this.buildItem({
      id,
      skinId,
      agentId,
      gloveId,
      armSource: loadedAgentArms(agentId),
      source: loadedSkin(stock),
      family: 'knife',
      animations: this.motion.get('dual'),
      applyGlove: applyGloveToArms,
    });
    retainSkin(stock);
    retainAgentArms(agentId);
    item.release = () => {
      releaseSkin(stock);
      releaseAgentArms(agentId);
    };
    item.weapon.visible = false;
    const root = item.root;
    root.updateMatrixWorld(true);
    for (const side of [-1, 1]) {
      const right = side === 1;
      const hand = item.arms.getObjectByName(right ? 'hand_R' : 'hand_L');
      const edge = this.blade(false);
      const forward = new T.Vector3(right ? -0.18 : 0.03, 0.62, 0.79).normalize();
      const across = new T.Vector3(-1, 0, 0);
      const normal = across.clone().cross(forward).normalize();
      across.crossVectors(forward, normal);
      const grip = new T.Matrix4().makeBasis(across, forward, normal);
      grip.setPosition(right ? -0.089 : 0.199, right ? -0.112 : -0.145, right ? 0.492 : 0.569);
      const inv = new T.Matrix4().copy(hand.matrixWorld).invert().multiply(root.matrixWorld);
      inv.multiply(grip).decompose(edge.position, edge.quaternion, edge.scale);
      edge.scale.multiplyScalar(0.88);
      hand.add(edge);
    }
    item.pairs = [];
    item.arms.traverse((bone) => {
      if (!/^finger_.*_R$/.test(bone.name)) return;
      const other = item.arms.getObjectByName(bone.name.slice(0, -1) + 'L');
      if (other) item.pairs.push([bone, other]);
    });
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
    super.update(dt, player, ...options);
    if (this.active?.pairs)
      for (const [right, left] of this.active.pairs) left.quaternion.copy(right.quaternion);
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
    this.group.visible = false;
    this.rig.clear();
    this.active = null;
    this.id = '';
    this.flashTime = 0;
    this.throwUntil = 0;
    this.reloadActive = false;
  }
}

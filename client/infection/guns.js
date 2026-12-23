import * as T from 'three';
import { gameGLTFLoader } from '../gltf-loader.js';
import { ViewWeapon } from '../viewmodel.js';
import { loadSkin, loadedSkin, retainSkin, releaseSkin } from '../skin-assets.js';
import { loadGlove, applyGloveToArms } from '../glove-assets.js';
import { loadAgentArms, loadedAgentArms, retainAgentArms, releaseAgentArms } from '../agent-arms.js';
import { STARTER_SKINS, STARTER_AGENTS, STARTER_GLOVE_ID } from '../../shared/progression.js';
import { getSkin } from '../../shared/skins.js';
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
    this.loader = gameGLTFLoader();
  }
  async loadAppearance() {
    const { agents, glove } = this.equipment;
    const [agentId, gloveId] = await Promise.all([
      loadAgentArms(agents.CT, { timeoutMs: 8000 })
        .then(() => agents.CT)
        .catch(async () => {
          await loadAgentArms(STARTER_AGENTS.CT);
          return STARTER_AGENTS.CT;
        }),
      loadGlove(glove, { timeoutMs: 8000 })
        .then(() => glove)
        .catch(() => STARTER_GLOVE_ID),
    ]);
    return { agentId, gloveId };
  }
  preload(id) {
    if (!id) return;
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
    let skinId = dual ? STARTER_SKINS.knife : this.equipment.skins[gun];
    const opts = { priority: true, timeoutMs: 9000 };
    const model = loadSkin(skinId, opts).catch((e) => {
      if (skinId === STARTER_SKINS[gun]) throw e;
      skinId = STARTER_SKINS[gun];
      return loadSkin(skinId, opts);
    });
    const [source, appearance] = await Promise.all([model, this.appearance]);
    const skin = getSkin(skinId);
    const family = dual ? 'knife' : skin.animationFamily || gun;
    let animations = source.animations;
    if (dual || (!skin.animation && family === gun)) {
      if (!this.motion.has(id)) {
        const clip = await this.loader.loadAsync(new URL('gear/' + id + '-motion?v=2', location.href).href);
        this.motion.set(id, clip.animations);
      }
      animations = this.motion.get(id);
    }
    if (!animations.some((c) => c.name === family + '/idle')) throw Error('Missing idle clip');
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
  update(...args) {
    super.update(...args);
    if (this.active?.pairs)
      for (const [right, left] of this.active.pairs) left.quaternion.copy(right.quaternion);
  }
  reset() {
    this.group.visible = false;
    this.rig.clear();
    this.active = null;
    this.id = '';
    this.flashTime = 0;
    this.reloadActive = false;
  }
}

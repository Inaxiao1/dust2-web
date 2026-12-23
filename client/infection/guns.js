import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { WeaponView } from '../weapon-view.js';

// The training host serves a per-weapon subset of the main animation library.
// Only asset resolution and the guardian's second blade are mode-specific.
export class TrainingWeapons extends WeaponView {
  constructor(camera, blade) {
    super(camera);
    this.blade = blade;
    this.loader = new GLTFLoader();
    this.files = new Map();
    this.ready = new Map();
    this.loading = new Set();
  }
  load(key) {
    if (!this.files.has(key))
      this.files.set(
        key,
        this.loader
          .loadAsync('gear/' + key + (key.endsWith('-motion') ? '?v=2' : ''))
          .then(({ scene, animations }) => ({ scene, animations }))
          .catch((e) => {
            this.files.delete(key);
            throw e;
          })
      );
    return this.files.get(key);
  }
  preload(id) {
    if (!id || this.ready.has(id) || this.loading.has(id)) return;
    this.loading.add(id);
    const model = id === 'dual' ? 'knife' : id;
    return Promise.all([this.load('arms'), this.load(model), this.load(id + '-motion')])
      .then(([armSource, source, { animations }]) => {
        const family = id === 'knife' ? 'default_ct' : model;
        if (!animations.some((c) => c.name === family + '/idle')) throw Error('Missing idle clip');
        this.ready.set(id, { source, armSource, animations, family });
      })
      .catch((e) => console.warn('使用备用武器外观', id, e.message))
      .finally(() => this.loading.delete(id));
  }
  set(id, skinId) {
    if (!this.ready.has(skinId)) {
      this.waiting = true;
      this.rig.visible = false;
      return;
    }
    this.equip(id, skinId, 'ct-sas', null);
  }
  build(id, skinId) {
    const item = this.buildItem({ id, skinId, ...this.ready.get(skinId) });
    if (skinId !== 'dual') return item;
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

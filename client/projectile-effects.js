import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { loadedSkin, requestSkin, retainSkin, releaseSkin } from './skin-assets.js';
import { disposeInstanceSkeletons } from './resource-lifecycle.js';
import { EQUIPMENT, UTILITY_IDS } from '../shared/equipment.js';

// Flight and blast visuals are also useful without allocating smoke, fire,
// flash overlays or their canvases. The server owns trajectory and detonation.
export class ProjectileEffects {
  constructor(scene) {
    this.scene = scene;
    this.projectiles = new Map();
    this.bursts = [];
    this.grenadeGeometry = new THREE.CapsuleGeometry(0.045, 0.08, 3, 6);
    this.blastGeometry = new THREE.IcosahedronGeometry(1, 1);
    this.materials = new Map();
    this.direction = new THREE.Vector3();
  }
  fallback(weapon) {
    if (!this.materials.has(weapon))
      this.materials.set(
        weapon,
        new THREE.MeshStandardMaterial({
          color: EQUIPMENT[weapon].color || '#66849c',
          metalness: 0.4,
          roughness: 0.6,
        })
      );
    return new THREE.Mesh(this.grenadeGeometry, this.materials.get(weapon));
  }
  remove(entry) {
    entry.mesh.removeFromParent();
    if (entry.original) {
      disposeInstanceSkeletons(entry.mesh);
      releaseSkin(entry.original);
    }
  }
  sync(snapshot) {
    const visible = new Set();
    const items = [
      ...(snapshot.grenades || []).slice(-40),
      ...(snapshot.decoys || []).slice(-20),
      ...(snapshot.defuseKits || []).slice(-20).map((k) => ({ ...k, weapon: 'defusekit' })),
    ];
    for (const p of items) {
      if (!UTILITY_IDS.includes(p.weapon) && p.weapon !== 'defusekit') continue;
      visible.add(p.id);
      let entry = this.projectiles.get(p.id);
      if (entry && p.weapon !== entry.state.weapon) {
        this.remove(entry);
        entry = null;
      }
      if (!entry) {
        entry = { mesh: this.fallback(p.weapon) };
        entry.mesh.position.set(p.x, p.y, p.z);
        this.scene.add(entry.mesh);
        this.projectiles.set(p.id, entry);
      }
      entry.state = p;
      entry.age = 0;
      if (entry.original) continue;
      requestSkin(p.weapon);
      const asset = loadedSkin(p.weapon);
      if (!asset) continue;
      // Decoding may finish in mid-air. Keep the last displayed transform
      // instead of moving an upgraded projectile from the world origin.
      const model = clone(asset.scene);
      model.position.copy(entry.mesh.position);
      model.quaternion.copy(entry.mesh.quaternion);
      entry.mesh.removeFromParent();
      entry.mesh = model;
      entry.original = p.weapon;
      retainSkin(p.weapon);
      this.scene.add(model);
    }
    for (const [id, entry] of this.projectiles) {
      if (visible.has(id)) continue;
      this.remove(entry);
      this.projectiles.delete(id);
    }
  }
  releaseBurst(index) {
    const [{ mesh }] = this.bursts.splice(index, 1);
    mesh.removeFromParent();
    mesh.material.dispose();
  }
  event(event) {
    if (event.type !== 'explosion' || !event.origin) return;
    if (this.bursts.length >= 12) this.releaseBurst(0);
    const mesh = new THREE.Mesh(
      this.blastGeometry,
      new THREE.MeshBasicMaterial({
        color: 0xffb75d,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      })
    );
    mesh.position.copy(event.origin);
    this.scene.add(mesh);
    this.bursts.push({ mesh, remaining: 0.35 });
  }
  update(dt) {
    for (const entry of this.projectiles.values()) {
      entry.age = Math.min(0.1, entry.age + dt);
      const p = entry.state,
        moving = Math.hypot(p.vx || 0, p.vy || 0, p.vz || 0) > 0.1;
      if (moving) {
        entry.mesh.rotation.x += dt * 6;
        entry.mesh.rotation.z += dt * 3;
      }
      this.direction.set(
        p.x + (p.vx || 0) * entry.age,
        p.y +
          (p.vy || 0) * entry.age -
          (moving ? (EQUIPMENT[p.weapon].gravity ?? 0) * entry.age * entry.age * 0.5 : 0) +
          (p.weapon === 'defusekit' ? 0.06 : 0),
        p.z + (p.vz || 0) * entry.age
      );
      entry.mesh.position.lerp(this.direction, 1 - Math.exp(-35 * dt));
    }
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.remaining -= dt;
      if (b.remaining <= 0) this.releaseBurst(i);
      else {
        b.mesh.scale.setScalar(0.3 + (1 - b.remaining / 0.35) * 1.7);
        b.mesh.material.opacity = (b.remaining / 0.35) * 0.65;
      }
    }
  }
  clear() {
    for (const entry of this.projectiles.values()) this.remove(entry);
    this.projectiles.clear();
    while (this.bursts.length) this.releaseBurst(this.bursts.length - 1);
  }
  dispose() {
    this.clear();
    this.grenadeGeometry.dispose();
    this.blastGeometry.dispose();
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
  }
}

import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { PlayerModel } from '../client/models.js';
import { preparePlayerRig } from '../client/player-assets.js';
import { RemoteWeaponGeometry } from '../client/remote-weapon-geometry.js';

function characters() {
  const scene = new T.Group();
  const spine = new T.Bone();
  spine.name = 'spine_3';
  const legs = new T.Bone();
  legs.name = 'leg_L';
  scene.add(spine, legs);
  const animations = [
    'rifle/idle',
    'rifle/shoot',
    'rifle/reload',
    'rifle/crouchMove',
    'rifle/run_e',
    'pistol/idle',
    'pistol/shoot',
    'knife/idle',
    'knife/shoot',
    'death',
  ].map(
    (name) =>
      new T.AnimationClip(name, 1, [
        new T.NumberKeyframeTrack('spine_3.position[y]', [0, 1], [0, 1]),
        new T.NumberKeyframeTrack('leg_L.position[x]', [0, 1], [0, 1]),
        new T.NumberKeyframeTrack('missingBone.position[x]', [0, 1], [0, 1]),
      ])
  );
  return preparePlayerRig({ scene }, { animations });
}
const p = { weapon: 'ak47', vx: 1, vz: 0, grounded: true, alive: true, crouch: false };
const options = { showWeapon: false };
test('standard player rig separates locomotion from reloads and cancels on switch', () => {
  const source = characters();
  const actor = new PlayerModel('CT', null, null, { source, weaponId: null });
  assert.equal(source.animations[0].tracks.length, 2);
  const other = new PlayerModel('CT', null, null, { source, weaponId: null });
  assert.equal(actor.clips, other.clips);
  assert.notEqual(actor.mixer, other.mixer);
  assert.deepEqual(
    actor.clips.upper.get('rifle/reload').tracks.map((t) => t.name),
    ['spine_3.position[y]']
  );
  assert.deepEqual(
    actor.clips.body.get('lower/rifle/crouchMove').tracks.map((t) => t.name),
    ['leg_L.position[x]']
  );
  actor.updatePose({ ...p, crouch: true, reloadDuration: 2, reloadRemaining: 1 }, 0.01, options);
  assert.equal(actor.current, 'lower/rifle/crouchMove');
  assert.equal(actor.upperName, 'rifle/reload');
  assert.ok(Math.abs(actor.upperActions['rifle/reload'].time - 0.5) < 0.02);
  actor.updatePose({ ...p, weapon: 'deagle', vx: 0 }, 0.23, options);
  assert.equal(actor.current, 'pistol/idle');
  assert.equal(actor.upperName, '');
  assert.equal(actor.mixer.stats.actions.inUse, 1);
  assert.equal(other.current, 'rifle/idle');
  actor.dispose();
  other.dispose();
});
test('sustained fire restarts a single gesture, stale shots cannot reach another weapon', () => {
  const actor = new PlayerModel('CT', null, null, { source: characters(), weaponId: null });
  for (let i = 0; i < 50; i++) {
    actor.shoot(p.weapon);
    actor.updatePose(p, 0.05, options);
    assert.equal(actor.current, 'rifle/run_e');
    assert.ok(actor.upperActions['rifle/shoot'].time < 0.15);
  }
  assert.equal(actor.mixer.stats.actions.inUse, 2);
  actor.updatePose({ ...p, vx: 0, weapon: 'knife' }, 0.3, options);
  assert.equal(actor.current, 'knife/idle');
  assert.equal(actor.recentShot, null);
  actor.shoot('knife', performance.now() - 2000);
  actor.updatePose({ ...p, vx: 0, weapon: 'knife' }, 0.3, options);
  assert.equal(actor.upperName, '');
  assert.equal(actor.fadingActions.size, 0);
  actor.dispose();
});
test('remote model reduction shares a single job and never edits the original gun', () => {
  const full = new T.PlaneGeometry(2, 3, 82, 46);
  const original = full.index.count;
  const first = new T.Mesh(full),
    second = new T.Mesh(full);
  let job,
    closed = 0;
  const worker = { postMessage: (data) => (job = data), terminate: () => closed++ };
  const pool = new RemoteWeaponGeometry(() => worker);
  assert.equal(pool.apply(first), false);
  assert.equal(pool.apply(second), false);
  assert.equal(pool.jobs.size, 1);
  assert.notEqual(job.indices.buffer, full.index.array.buffer);
  assert.notEqual(job.vertices.buffer, full.attributes.position.array.buffer);
  worker.onmessage({ data: { id: job.id, indices: job.indices.slice(0, 102) } });
  assert.equal(closed, 1);
  assert.equal(pool.apply(first), true);
  assert.equal(pool.apply(second), true);
  assert.notEqual(full, first.geometry);
  assert.equal(full.index.count, original);
  assert.equal(first.geometry.index.count, 102);
  assert.equal(first.geometry, second.geometry);
  assert.equal(full.attributes.position, first.geometry.attributes.position);
  let releases = 0;
  first.geometry.addEventListener('dispose', () => releases++);
  full.dispose();
  pool.dispose();
  assert.equal(releases, 1);
});
test('worker rejection falls back, and late results are ignored after cleanup', () => {
  const mesh = new T.Mesh(new T.PlaneGeometry(2, 3, 82, 46));
  const full = mesh.geometry;
  const denied = new RemoteWeaponGeometry(() => {
    throw Error('worker unavailable');
  });
  assert.equal(denied.apply(mesh), false);
  assert.equal(denied.disabled, true);
  assert.equal(mesh.geometry, full);
  denied.dispose();
  let job;
  const worker = { postMessage: (data) => (job = data), terminate() {} };
  const pool = new RemoteWeaponGeometry(() => worker);
  assert.equal(pool.apply(mesh), false);
  pool.dispose();
  worker.onmessage({ data: { id: job.id, indices: job.indices.slice(0, 102) } });
  assert.equal(pool.results.size, 0);
  assert.equal(pool.jobs.size, 0);
  assert.equal(mesh.geometry, full);
  assert.equal(pool.disabled, true);
});

test('rifle and pistol recoil preserve the head offset while knife attacks replace the pose', () => {
  const source = characters();
  const head = new T.Bone();
  head.name = 'head_0';
  source.scene.getObjectByName('spine_3').add(head);
  for (const clip of source.animations) {
    const offset = /^(rifle|pistol)\/shoot$/.test(clip.name) ? 0 : 0.3;
    clip.tracks.push(new T.VectorKeyframeTrack('head_0.position', [0], [offset, 0, 0]));
  }
  const actor = new PlayerModel('CT', null, null, { source, weaponId: null });
  for (const weapon of ['ak47', 'deagle', 'knife']) {
    const state = { ...p, vx: 0, weapon };
    actor.updatePose(state, 0.25, options);
    actor.shoot(weapon);
    actor.updatePose(state, 0.2, options);
    assert.ok(Math.abs(actor.model.getObjectByName('head_0').position.x - 0.3) < 1e-5, weapon);
    assert.equal(actor.current.startsWith('lower/'), weapon === 'knife');
  }
  actor.dispose();
});

import * as T from 'three';
import { ViewWeapon } from '../client/viewmodel.js';
import { InfectionWeapons } from '../client/infection/guns.js';
import { Effects } from '../client/shot-effects.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { weaponMotion } from '../server/infection/motion.js';

test('per-weapon infection motion retains timing, bone paths and quantized rotations', async () => {
  const bytes = await readFile(new URL('../public/assets/viewmodel/animations.glb', import.meta.url));
  const loader = new GLTFLoader();
  const parse = async (b) =>
    (await loader.parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), '')).animations;
  const full = await parse(bytes);
  for (const id of ['ak47', 'm4a4', 'bizon', 'awp', 'nova', 'deagle', 'knife']) {
    const include = (name) =>
      name.startsWith(id + '/') && /\/(draw|shoot|shoot2|heavy|idle|reload|reloadEmpty|inspect)$/.test(name);
    const sliced = weaponMotion(bytes, id);
    assert.ok(sliced.length < bytes.length * 0.25, id);
    const clips = await parse(sliced);
    for (const action of ['idle', 'draw', 'inspect', 'shoot', id === 'knife' ? 'heavy' : 'reload'])
      assert.ok(
        clips.some((c) => c.name === id + '/' + action),
        id + '/' + action
      );
    const expected = full.filter((c) => include(c.name));
    assert.equal(clips.length, expected.length);
    for (const [i, c] of clips.entries()) {
      assert.equal(c.name, expected[i].name);
      assert.equal(c.duration, expected[i].duration);
      assert.deepEqual(c.tracks, expected[i].tracks);
    }
  }
});

test('infection and team play share the same first-person actions, attachment, flash and trace effects', () => {
  const camera = new T.PerspectiveCamera();
  const rig = new InfectionWeapons(camera);
  for (const method of [
    'buildItem',
    'equip',
    'shoot',
    'inspect',
    'syncAttachment',
    'getMuzzleWorldPosition',
  ]) {
    assert.equal(rig[method], ViewWeapon.prototype[method], method);
  }
  // Replace only the asset lookup. Exercise the native equip, cache, attachment and animation methods.
  assert.ok(rig instanceof ViewWeapon);
  const fixtures = new Map();
  rig.set = (id) => rig.equip(id, id, 'ct-sas', 'default');
  rig.build = (id) => rig.buildItem({ id, skinId: id, ...fixtures.get(id) });
  for (const id of ['ak47', 'deagle']) {
    const arms = new T.Group(),
      wpn = new T.Group();
    wpn.name = 'wpn';
    arms.add(wpn);
    const source = { scene: new T.Mesh(new T.BoxGeometry(0.1, 0.1, 0.3)) };
    const animations = ['idle', 'draw', 'shoot', 'reload', 'reloadEmpty', 'inspect'].map(
      (name) => new T.AnimationClip(id + '/' + name, 0.5, [])
    );
    fixtures.set(id, { source, animations, armSource: { scene: arms } });
  }
  const frame = (id, extra = {}) =>
    rig.update(0.016, { alive: true, weapon: id, skinId: id, ...extra }, false);
  frame('ak47');
  assert.equal(rig.active.actionName, 'draw');
  rig.shoot();
  frame('ak47');
  assert.ok(rig.active.current.time > 0 && rig.active.flash.visible);
  rig.shoot();
  assert.equal(rig.active.current.time, 0);
  assert.equal(rig.active.actionName, 'shoot');
  const fx = new Effects(new T.Scene());
  const position = rig.getMuzzleWorldPosition(new T.Vector3(), camera);
  const end = { x: 5, y: 2, z: -6 };
  fx.shotEvent(
    { weapon: 'ak47', shooterId: 1, origin: { x: 0, y: 0, z: 0 }, end, hitWorld: true },
    1,
    rig,
    camera
  );
  assert.equal(fx.items.length, 2);
  assert.ok(fx.items[0].obj.position.distanceTo(position.lerp(new T.Vector3().copy(end), 0.5)) < 1e-6);
  fx.dispose();
  frame('ak47', { reloadRemaining: 2, reloadDuration: 2 });
  assert.equal(rig.active.actionName, 'reload');
  frame('deagle');
  assert.equal(rig.active.actionName, 'draw');
  assert.equal(rig.active.flash.visible, false);
  frame('deagle', { reloadRemaining: 1, reloadDuration: 2, reloadElapsed: 1, reloadEmpty: true });
  assert.equal(rig.active.actionName, 'reloadEmpty');
  assert.ok(rig.active.current.time > 0.24);
  rig.dispose();
  assert.equal(camera.children.length, 0);
});

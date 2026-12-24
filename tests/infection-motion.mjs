import * as T from 'three';
import { registerDefaultSkin } from '../client/skin-assets.js';
import { DEFAULT_SKINS } from '../shared/skins.js';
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
  for (const id of ['ak47', 'm4a4', 'bizon', 'awp', 'nova', 'deagle', 'knife', 'hegrenade']) {
    const include = (name) =>
      name.startsWith(id + '/') &&
      /\/(draw|shoot|shoot2|heavy|idle|reload|reloadEmpty|inspect|throw|throwUnderhand|pullpin|holdLow|holdMid|holdHigh)$/.test(
        name
      );
    const sliced = weaponMotion(bytes, id);
    assert.ok(sliced.length < bytes.length * 0.25, id);
    const clips = await parse(sliced);
    const attacks =
      id === 'hegrenade'
        ? ['pullpin', 'throw', 'throwUnderhand']
        : ['shoot', id === 'knife' ? 'heavy' : 'reload'];
    for (const action of ['idle', 'draw', 'inspect', ...attacks])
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
  for (const id of ['ak47', 'deagle', 'hegrenade']) {
    const arms = new T.Group(),
      wpn = new T.Group();
    wpn.name = 'wpn';
    arms.add(wpn);
    const source = { scene: new T.Mesh(new T.BoxGeometry(0.1, 0.1, 0.3)) };
    const animations = ['idle', 'draw', 'shoot', 'reload', 'reloadEmpty', 'inspect', 'throw'].map(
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
  frame('hegrenade', { throwUntil: 12, throwRemaining: 0.7 });
  assert.equal(rig.active.actionName, 'throw');
  const elapsed = rig.active.current.time;
  assert.ok(elapsed > 0 && !rig.active.flash.visible);
  frame('hegrenade', { throwUntil: 12, throwRemaining: 0.6 });
  assert.ok(rig.active.current.time > elapsed, 'next frame continues the same throw');
  frame('ak47');
  assert.equal(rig.active.actionName, 'draw');
  rig.dispose();
  assert.equal(camera.children.length, 0);
});

test('leaving during weapon motion cancels the fetch and discards a late decoder result', async (t) => {
  const location = globalThis.location;
  globalThis.location = new URL('http://127.0.0.1/perf/play/de_pyramid/');
  t.after(() => {
    if (location === undefined) delete globalThis.location;
    else globalThis.location = location;
  });
  registerDefaultSkin('ak47', { scene: new T.Group(), animations: [] });
  for (const stage of ['fetch', 'parse']) {
    const rig = new InfectionWeapons(new T.PerspectiveCamera());
    rig.equipment = { skins: { ak47: DEFAULT_SKINS.ak47 } };
    rig.loadAppearance = async () => ({ agentId: 'ct-sas' });
    const gate = Promise.withResolvers();
    let signal,
      parsing = false;
    const fetcher = t.mock.method(globalThis, 'fetch', async (url, opts) => {
      signal = opts.signal;
      assert.equal(url.pathname, '/perf/play/de_pyramid/gear/ak47-motion');
      if (stage === 'fetch') await gate.promise;
      return new Response(new Uint8Array([1, 2]));
    });
    rig.loader.parseAsync = async () => {
      parsing = true;
      await gate.promise;
      return { animations: [{ name: 'ak47/idle' }] };
    };
    const task = rig.preload('ak47');
    assert.equal(rig.preload('ak47'), task);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(parsing, stage === 'parse');
    assert.equal(fetcher.mock.callCount(), 1);
    rig.dispose();
    rig.dispose();
    if (stage === 'fetch') assert.ok(signal.aborted);
    gate.resolve();
    await task;
    assert.equal(rig.preload('ak47'), undefined);
    assert.equal(rig.motion.size + rig.ready.size + rig.retryAt.size + rig.loading.size, 0);
    fetcher.mock.restore();
  }
});

test('infection purchases and room warmup share cosmetic fallback, slot checks and abort handling', async () => {
  const { markSkinFailed, warmRoomSkin, releaseRoomHands, weaponSkinId, requestVisibleSkin } =
    await import('../client/skin-assets.js');
  const { STARTER_SKINS } = await import('../shared/progression.js');
  const requested = 'ak47-wild-lotus';
  assert.equal(weaponSkinId('ak47', requested), requested);
  assert.equal(weaponSkinId('hegrenade', requested), 'hegrenade');
  assert.equal(weaponSkinId('c4', requested), 'c4');
  assert.equal(weaponSkinId('awp', requested), STARTER_SKINS.awp);
  registerDefaultSkin('ak47', { scene: new T.Group(), animations: [] });
  markSkinFailed(requested);
  const rig = new InfectionWeapons(new T.PerspectiveCamera());
  try {
    rig.appearance = Promise.resolve({agentId: 'ct-sas'});
    rig.equipment = {skins: {ak47: requested}};
    rig.motion.set('ak47', [{name: 'ak47/idle'}]);
    await rig.loadItem('ak47');
    const warm = await warmRoomSkin(requested, undefined, null, {fallbackToDefault: true});
    assert.equal(warm.fallback, true);
    assert.equal(warm.id, DEFAULT_SKINS.ak47);
    assert.equal(rig.ready.get('ak47').skinId, warm.id);
    assert.equal(requestVisibleSkin('ak47', requested), warm.id);
    await assert.rejects(warmRoomSkin(requested, AbortSignal.abort(), null, {fallbackToDefault:true}), {name:'AbortError'});
  } finally {
    rig.dispose();
    releaseRoomHands();
  }
});

test('spatial gun audio preserves team horizontal distance, infection range and melee flags', async () => {
  const { GameAudio } = await import('../client/audio.js');
  const calls = [];
  const audio = {shotAt:GameAudio.prototype.shotAt, shot(...args){ calls.push(args); }};
  const source = {x:3,y:4,z:0}, listener = {x:0,y:0,z:0};
  audio.shotAt('ak47', source, listener, 0, {horizontalOnly:true,remote:true,shooterId:5});
  audio.shotAt('knife', source, listener, 0, {range:45,remote:true,heavy:true});
  audio.shotAt('knife', source, listener, 0, {range:5});
  assert.deepEqual(calls, [
    ['ak47',3,1,{remote:true,shooterId:5}],
    ['knife',5,1,{remote:true,heavy:true}],
  ]);
});

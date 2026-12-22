import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { disposeInstanceAnimation, disposeInstanceSkeletons } from '../client/resource-lifecycle.js';
import { PlayerModel, Effects, ViewWeapon } from '../client/models.js';
import { Effects as ShotEffects } from '../client/shot-effects.js';
import { registerDefaultSkin } from '../client/skin-assets.js';
import { GameAudio } from '../client/audio.js';
import { createWeaponLighting } from '../client/weapon-lighting.js';
import { muzzleOffset, placeDroppedWeapon, prepareWeaponBounds } from '../client/weapon-bounds.js';
import { DEFAULT_SKINS } from '../shared/skins.js';
import { DEFAULT_GLOVE_ID } from '../shared/gloves.js';

function countDisposals(resource) {
  const count = { value: 0 };
  resource.addEventListener('dispose', () => count.value++);
  return count;
}

function skeletalAsset() {
  const scene = new THREE.Group();
  const geometry = new THREE.BoxGeometry(.1, .1, .5);
  const count = geometry.attributes.position.count;
  const weights = new Float32Array(count * 4);
  for (let index = 0; index < count; index++) weights[index * 4] = 1;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  const texture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const material = new THREE.MeshStandardMaterial({ map: texture });
  const mesh = new THREE.SkinnedMesh(geometry, material);
  const bone = new THREE.Bone();
  bone.name = 'testBone';
  mesh.add(bone);
  mesh.bind(new THREE.Skeleton([bone]));
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  return { scene, mesh, animations: [] };
}

test('cloned skeleton textures are disposed while shared library materials and geometry survive', () => {
  const source = skeletalAsset();
  source.mesh.skeleton.computeBoneTexture();
  const sourceBoneDisposed = countDisposals(source.mesh.skeleton.boneTexture);
  const sharedGeometry = countDisposals(source.mesh.geometry);
  const sharedMaterial = countDisposals(source.mesh.material);
  const sharedTexture = countDisposals(source.mesh.material.map);
  const instance = clone(source.scene);
  const mesh = instance.children[0];
  assert.notEqual(mesh.skeleton, source.mesh.skeleton);
  assert.equal(mesh.geometry, source.mesh.geometry);
  assert.equal(mesh.material, source.mesh.material);
  mesh.skeleton.computeBoneTexture();
  const disposed = countDisposals(mesh.skeleton.boneTexture);
  disposeInstanceSkeletons(instance);
  disposeInstanceSkeletons(instance);
  assert.equal(disposed.value, 1);
  assert.equal(mesh.skeleton.boneTexture, null);
  assert.equal(sourceBoneDisposed.value, 0);
  assert.equal(sharedGeometry.value + sharedMaterial.value + sharedTexture.value, 0);
});

test('removed player instances release active and cached weapons plus their own marker', () => {
  const source = skeletalAsset();
  for (const weapon of ['ak47', 'm4a1', 'awp', 'pistol', 'usp', 'knife']) registerDefaultSkin(weapon, source);
  const scene = new THREE.Scene();
  const sharedDisposals = [source.mesh.geometry, source.mesh.material, source.mesh.material.map].map(countDisposals);
  let created = 0;
  let released = 0;
  for (let cycle = 0; cycle < 80; cycle++) {
    const actor = new PlayerModel(cycle % 2 ? 'T' : 'CT', scene);
    const ringGeometry = countDisposals(actor.ring.geometry);
    const ringMaterial = countDisposals(actor.ring.material);
    for (const weapon of ['ak47', 'awp', 'pistol', 'knife']) actor.setWeapon(weapon);
    for (const item of actor.weaponCache.values()) item.visual.traverse(object => {
      if (object.isSkinnedMesh) {
        object.skeleton.computeBoneTexture();
        created++;
        object.skeleton.boneTexture.addEventListener('dispose', () => released++);
      }
    });
    actor.dispose(scene);
    actor.dispose(scene);
    assert.equal(actor.weaponCache.size, 0);
    assert.equal(ringGeometry.value, 1);
    assert.equal(ringMaterial.value, 1);
    assert.equal(scene.children.length, 0);
  }
  assert.ok(created >= 320);
  assert.equal(released, created);
  assert.deepEqual(sharedDisposals.map(count => count.value), [0, 0, 0]);
});

test('remote loadouts keep real reserves and release replaced weapon skeletons once', () => {
  const source = skeletalAsset();
  for (const weapon of ['ak47', 'awp', 'pistol', 'knife']) registerDefaultSkin(weapon, source);
  const actor = new PlayerModel('T', new THREE.Scene(), undefined, { weaponId: 'ak47' });
  const rifle = actor.weaponSpec;
  const skeleton = rifle.visual.getObjectByProperty('isSkinnedMesh', true).skeleton;
  skeleton.computeBoneTexture();
  const disposed = countDisposals(skeleton.boneTexture);
  const shared = countDisposals(source.mesh.material.map);
  const initial = ['ak47', 'pistol', 'knife'];
  actor.setWeapon('pistol', undefined, initial);
  const pistol = actor.weaponSpec;
  actor.setWeapon('ak47', undefined, initial);
  assert.equal(actor.weaponSpec, rifle);
  assert.equal(disposed.value, 0);
  actor.setWeapon('awp', undefined, ['awp', 'pistol', 'knife']);
  assert.equal(disposed.value, 1);
  assert.equal(actor.weaponCache.size, 2);
  actor.setWeapon('pistol', undefined, ['awp', 'pistol', 'knife']);
  assert.equal(actor.weaponSpec, pistol);
  actor.pruneWeapons([]);
  assert.deepEqual([...actor.weaponCache.values()], [pistol]);
  actor.dispose();
  assert.equal(disposed.value, 1);
  assert.equal(shared.value, 0);
});

function animatedActor() {
  const model = new THREE.Group();
  const clips = (names, axis) => new Map(names.map(name => [name, new THREE.AnimationClip(name, 1, [
    new THREE.NumberKeyframeTrack('.position[' + axis + ']', [0, 1], [0, 1])
  ])]));
  return Object.assign(Object.create(PlayerModel.prototype), {
    model, mixer: new THREE.AnimationMixer(model), actions: {}, upperActions: {}, fadingActions: new Set(),
    clips: {
      body: clips(['idle', 'run', 'crouch', 'death'], 'x'),
      upper: clips(['pullpin', 'throw', 'crouchThrow', 'crouchIdle'], 'y')
    }
  });
}

test('rapid pose reuse, deaths and respawns leave only the current animation scheduled', () => {
  const actor = animatedActor();
  for (let round = 0; round < 20; round++) {
    actor.animate('idle');
    actor.advanceAnimations(.25);
    for (const pose of ['run', 'idle', 'crouch', 'run', 'crouch', 'idle']) {
      actor.animate(pose);
      actor.advanceAnimations(.04);
    }
    actor.advanceAnimations(.25);
    assert.equal(actor.mixer.stats.actions.inUse, 1);
    assert.equal(actor.mixer.stats.controlInterpolants.inUse, 0);
    assert.equal(actor.actions.idle.isRunning(), true);
    assert.equal(actor.actions.idle.getEffectiveWeight(), 1);
    actor.animate('death');
    actor.advanceAnimations(1.2);
    assert.equal(actor.actions.death.paused, true);
    assert.equal(actor.model.position.x, 1);
    assert.equal(actor.mixer.stats.actions.inUse, 1);
    assert.equal(actor.fadingActions.size, 0);
  }
});

test('grenade transitions release overlay actions without stopping the body', () => {
  const actor = animatedActor();
  actor.weaponId = 'flashbang';
  actor.animate('run');
  actor.advanceAnimations(.2);
  actor.updateGrenadePose({ alive: true, weapon: actor.weaponId, grenadeState: { state: 'primed' } }, .01);
  actor.advanceAnimations(1.1);
  assert.equal(actor.upperActions.pullpin.paused, true);
  actor.throwGrenade();
  actor.advanceAnimations(.1);
  assert.equal(actor.upperActions.throw.isRunning(), true);
  assert.equal(actor.mixer.stats.actions.inUse, 2);
  actor.grenadePose('crouchIdle');
  actor.advanceAnimations(.02);
  actor.updateGrenadePose({ alive: true, weapon: 'ak47' }, .01);
  actor.advanceAnimations(.3);
  assert.equal(actor.fadingActions.size, 0);
  assert.equal(actor.mixer.stats.actions.inUse, 1);
  assert.equal(actor.mixer.stats.controlInterpolants.inUse, 0);
  assert.equal(actor.actions.run.isRunning(), true);
});

test('instance animation disposal releases mixer actions and property bindings', () => {
  const root = new THREE.Group();
  const mixer = new THREE.AnimationMixer(root);
  const clip = new THREE.AnimationClip('moving', 1, [new THREE.NumberKeyframeTrack('.position[x]', [0, 1], [0, 1])]);
  mixer.clipAction(clip).play();
  mixer.update(.1);
  assert.equal(mixer.stats.actions.total, 1);
  assert.equal(mixer.stats.bindings.total, 1);
  disposeInstanceAnimation(mixer, root);
  assert.equal(mixer.stats.actions.total, 0);
  assert.equal(mixer.stats.bindings.total, 0);
});

test('returning to the active rig while a replacement loads restores visibility', () => {
  const active = { actionName: 'reload' };
  const view = Object.assign(Object.create(ViewWeapon.prototype), {
    id:'ak47', skinId:DEFAULT_SKINS.ak47, agentId:'ct-sas', gloveId:DEFAULT_GLOVE_ID,
    active, rig:{visible:false}, waiting:true
  });
  view.set('ak47', DEFAULT_SKINS.ak47, 'ct-sas', DEFAULT_GLOVE_ID);
  assert.equal(view.rig.visible, true);
  assert.equal(view.waiting, false);
  assert.equal(view.active, active);
  assert.equal(view.active.actionName, 'reload');
});

test('scope preparation uses both lighting setups without adding a visible object', () => {
  const scene = new THREE.Scene(), gunScene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(), gunCamera = new THREE.PerspectiveCamera();
  const calls = [];
  const renderer = { compile(root, camera, target) {
    const mesh = root.getObjectByProperty('isSkinnedMesh', true);
    assert.ok(mesh.geometry.attributes.position && mesh.geometry.attributes.normal);
    assert.equal(mesh.material.transparent, true);
    assert.equal(mesh.material.side, THREE.DoubleSide);
    calls.push({ mesh, camera, target, muzzle:!!root.getObjectByProperty('isPointLight', true) });
  }};
  const lighting = createWeaponLighting(renderer, gunScene, false);
  const children = gunScene.children.slice();
  lighting.prepareScopeLens(scene,camera,gunCamera);
  assert.equal(calls.length,2);
  assert.equal(calls[0].target,scene);
  assert.equal(calls[0].camera,camera);
  assert.equal(calls[0].muzzle,false);
  assert.equal(calls[1].target,gunScene);
  assert.equal(calls[1].camera,gunCamera);
  assert.equal(calls[1].muzzle,true);
  assert.equal(calls[1].mesh,calls[0].mesh);
  assert.equal(calls[0].mesh.parent,null);
  assert.equal(scene.children.length,0);
  assert.deepEqual(gunScene.children,children);
  const disposed = countDisposals(calls[0].mesh.material);
  const geometry = countDisposals(calls[0].mesh.geometry);
  lighting.dispose();
  assert.equal(disposed.value,1);
  assert.equal(geometry.value,1);
});

test('viewmodel disposal handles inactive cached rigs and their flash resources', () => {
  const source = skeletalAsset();
  const camera = new THREE.PerspectiveCamera();
  const group = new THREE.Group();
  const rig = new THREE.Group();
  group.add(rig);camera.add(group);
  const cache = new Map();
  const counters = [];
  for (let index = 0; index < 3; index++) {
    const root = clone(source.scene);
    const skeleton = root.children[0].skeleton;
    skeleton.computeBoneTexture();
    const flash = new THREE.Mesh(new THREE.ConeGeometry(.01, .04), new THREE.MeshBasicMaterial());
    root.add(flash);
    const mixer = new THREE.AnimationMixer(root);
    mixer.clipAction(new THREE.AnimationClip('idle', 1, [])).play();
    cache.set(index, { root, mixer, flash });
    counters.push(countDisposals(skeleton.boneTexture), countDisposals(flash.geometry), countDisposals(flash.material));
  }
  rig.add(cache.get(0).root);
  const view = Object.assign(Object.create(ViewWeapon.prototype), { camera, group, rig, cache, active: cache.get(0) });
  view.dispose();view.dispose();
  assert.deepEqual(counters.map(count => count.value), Array(9).fill(1));
  assert.equal(cache.size, 0);
  assert.equal(camera.children.length, 0);
  assert.equal(view.active, null);
});

test('a new or recycled tracer gets a visible first frame after a 100 ms stall', () => {
  const scene = new THREE.Scene();
  const effects = new ShotEffects(scene);
  const start = { x: 0, y: 1, z: 0 }, end = { x: 1, y: 1, z: 5 };
  for (let pass = 0; pass < 2; pass++) {
    effects.shot(start, end, true, { weapon: 'ak47', shooterId: String(pass) });
    effects.update(.1);
    assert.equal(scene.children.length, 1);
    const tracer = scene.children[0];
    assert.equal(tracer.material.opacity, .8);
    effects.update(.04);
    assert.ok(tracer.material.opacity > 0 && tracer.material.opacity < .8);
    effects.update(.05);
    assert.equal(scene.children.length, 0);
    assert.equal(effects.pool.length, 1);
  }
  effects.dispose();
});

test('first-frame protection keeps regular and suppressed weapon tracer frequencies', () => {
  const scene = new THREE.Scene();
  const effects = new ShotEffects(scene);
  const start = { x: 0, y: 1, z: 0 }, end = { x: 1, y: 1, z: 5 };
  for (const expected of [1, 1, 1, 2]) {
    effects.shot(start, end, true, { weapon: 'ak47' });
    assert.equal(scene.children.length, expected);
  }
  effects.clear();
  for (const weapon of ['usp', 'm4a1', 'mp5sd']) {
    effects.shot(start, end, true, { weapon, shooterId: weapon });
  }
  assert.equal(scene.children.length, 0);
  effects.dispose();
});

test('effect cleanup removes transient allocations and preserves reusable impact geometry', () => {
  const scene = new THREE.Scene();
  const effects = new Effects(scene);
  const sharedGeometry = countDisposals(effects.impactGeo);
  for (let cycle = 0; cycle < 100; cycle++) {
    for (let shot = 0; shot < 6; shot++) effects.shot({ x: 0, y: 1, z: 0 }, { x: 1, y: 1, z: 5 });
    const materials = effects.items.map(item => countDisposals(item.obj.material));
    const lineGeometry = effects.items.filter(item => item.dispose).map(item => countDisposals(item.obj.geometry));
    effects.clear();effects.clear();
    assert.equal(effects.items.length, 0);
    assert.equal(scene.children.length, 0);
    assert.ok([...materials, ...lineGeometry].every(count => count.value === 1));
  }
  assert.equal(sharedGeometry.value, 0);
  effects.dispose();
  assert.equal(sharedGeometry.value, 1);
});

test('audio cancellation disconnects immediately even when onended is delayed', () => {
  const audio = new GameAudio();
  let stopped = 0;
  let disconnected = 0;
  const source = { stop() { stopped++; }, disconnect() { disconnected++; }, onended: null };
  const gain = { disconnect() { disconnected++; } };
  const voice = { source, nodes: [source, gain], channel: 'reload' };
  const ended = () => audio.releaseVoice(voice);
  source.onended = ended;
  audio.voices.add(voice);
  audio.cancelReload();
  assert.equal(stopped, 1);
  assert.equal(disconnected, 2);
  assert.equal(audio.voices.size, 0);
  assert.equal(source.onended, null);
  ended();audio.stopVoice(voice);
  assert.equal(stopped, 1);
  assert.equal(disconnected, 2);
});

// Keep the shipped meshes, bones, skin bindings and animation data. Remove
// only image/material references so this Node test needs no browser/GPU.
async function loadSkeletonFixture(relative) {
  const original = await readFile(new URL(relative, import.meta.url));
  const originalJSONLength = original.readUInt32LE(12);
  const gltf = JSON.parse(original.toString('utf8', 20, 20 + originalJSONLength));
  gltf.materials = gltf.materials?.map(() => ({}));
  delete gltf.textures;delete gltf.images;
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 32)]);
  const binaryChunk = original.subarray(20 + originalJSONLength);
  const header = Buffer.from(original.subarray(0, 20));
  header.writeUInt32LE(20 + json.length + binaryChunk.length, 8);
  header.writeUInt32LE(json.length, 12);
  const buffer = Buffer.concat([header, json, binaryChunk]);
  return new GLTFLoader().parseAsync(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), '');
}

test('AUG material splits enclose every vertex at the screen edge, even after a bone moves', async () => {
  const source = await loadSkeletonFixture('../public/assets/weapons/cs2-loadout/aug-akihabara-accept.glb');
  const weapon = clone(source.scene);
  const original = source.scene.getObjectByProperty('isSkinnedMesh', true);
  prepareWeaponBounds(weapon);
  assert.equal(original.computeBoundingSphere, THREE.SkinnedMesh.prototype.computeBoundingSphere);
  let parts = 0;
  const vertex = new THREE.Vector3();
  const first = weapon.getObjectByProperty('isSkinnedMesh', true);
  for (const side of [-1,1]) {
    weapon.position.set(side*12,2,-12);
    weapon.rotation.set(.15,.9*side,.1);
    first.skeleton.bones[1].rotateZ(.31);
    weapon.updateMatrixWorld(true);
    weapon.traverse(mesh=>{
      if(!mesh.isSkinnedMesh)return;
      parts++;
      // The optimized sphere should not call Three's vertex-by-vertex skinning.
      const read = mesh.getVertexPosition;
      mesh.getVertexPosition = ()=>assert.fail('unexpected vertex skinning during rigid bounds calculation');
      mesh.computeBoundingSphere();
      mesh.getVertexPosition = read;
      const sphere = mesh.boundingSphere.clone().applyMatrix4(mesh.matrixWorld);
      let maxOutside = -Infinity;
      for(let i=0;i<mesh.geometry.attributes.position.count;i++){
        mesh.getVertexPosition(i,vertex).applyMatrix4(mesh.matrixWorld);
        maxOutside = Math.max(maxOutside,sphere.distanceToPoint(vertex));
      }
      assert.ok(maxOutside<1e-6,'a rendered vertex must never be culled before its mesh');
    });
  }
  assert.ok(parts>=8);
});

test('blended skin weights keep the original bounding sphere calculation', () => {
  const source = skeletalAsset();
  const mesh = source.mesh;
  const weights = mesh.geometry.attributes.skinWeight;
  weights.setXYZW(0,.5,.5,0,0);
  const next = new THREE.Bone();
  mesh.add(next);
  mesh.bind(new THREE.Skeleton([mesh.skeleton.bones[0],next]));
  mesh.geometry.attributes.skinIndex.setXYZW(0,0,1,0,0);
  next.position.set(1,2,3);
  source.scene.updateMatrixWorld(true);
  mesh.computeBoundingSphere();
  const expected = mesh.boundingSphere.clone();
  prepareWeaponBounds(source.scene);
  mesh.boundingSphere=null;
  mesh.computeBoundingSphere();
  assert.ok(mesh.boundingSphere.equals(expected));
});

test('reused weapon measurements preserve the original muzzle, centre and drop height', async () => {
  for (const skin of ['cs2-skins/awp-gungnir', 'cs2-skins/ak47-wild-lotus', 'cs2-loadout/aug-akihabara-accept']) {
    const source = await loadSkeletonFixture('../public/assets/weapons/' + skin + '.glb');
    const view = () => {
      const root = clone(source.scene);
      const norm = root.getObjectByName('normalization');
      if (norm) {
        norm.matrixAutoUpdate = true;
        norm.position.set(0,0,0);
        norm.scale.setScalar(1);
        norm.quaternion.identity();
        norm.updateMatrix();
      }
      return root;
    };
    const weapon = view();
    weapon.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(weapon);
    const muzzle = new THREE.Vector3((box.min.x+box.max.x)*.5, box.min.y+box.getSize(new THREE.Vector3()).y*.70, box.max.z+.025);
    (weapon.getObjectByName('weapon') || weapon).worldToLocal(muzzle);
    const drop = clone(source.scene);
    drop.updateMatrixWorld(true);
    drop.traverse(node=>{if(node.isSkinnedMesh){node.skeleton.update();node.computeBoundingBox();}});
    drop.position.sub(new THREE.Box3().setFromObject(drop).getCenter(new THREE.Vector3()));
    const reference = new THREE.Group();
    reference.add(drop);
    reference.rotation.z = Math.PI/2;
    reference.updateMatrixWorld(true);
    const height = new THREE.Box3().setFromObject(reference).getSize(new THREE.Vector3()).y*.5-.08+.006;
    for (let i=0;i<3;i++) {
      const fresh = view(), content = clone(source.scene), group = new THREE.Group();
      let scans=0;
      for(const root of [fresh,content])root.traverse(node=>{
        if(!node.isSkinnedMesh)return;
        const compute=node.computeBoundingBox.bind(node);
        node.computeBoundingBox=()=>{scans++;compute();};
      });
      const result = muzzleOffset(source,fresh,fresh.getObjectByName('weapon') || fresh);
      assert.ok(result.distanceTo(muzzle)<1e-8);
      result.set(8,9,10);
      assert.equal(placeDroppedWeapon(source,content,group),height);
      assert.ok(drop.position.distanceTo(content.position)<1e-8);
      assert.equal(group.rotation.z,Math.PI/2);
      assert.equal(scans,i===0?2:0,'only one vertex scan per coordinate space and source');
      content.position.set(8,9,10);
    }
  }
});

test('real multi-primitive character, AWP and arm clones release every independent skeleton texture', async () => {
  const fixtures = [
    ['../public/assets/characters-cs2/ct-sas.glb', 5],
    ['../public/assets/characters-cs2/t-phoenix.glb', 5],
    ['../public/assets/weapons/cs2-skins/awp-gungnir.glb', 2],
    ['../public/assets/viewmodel/arms.glb', 3],
  ];
  for (const [file, expectedSkeletons] of fixtures) {
    const source = await loadSkeletonFixture(file);
    let allocated = 0;
    let released = 0;
    for (let cycle = 0; cycle < 50; cycle++) {
      const instance = clone(source.scene);
      const skeletons = new Set();
      instance.traverse(object => { if (object.isSkinnedMesh) skeletons.add(object.skeleton); });
      assert.equal(skeletons.size, expectedSkeletons, file);
      for (const skeleton of skeletons) {
        skeleton.computeBoneTexture();allocated++;
        skeleton.boneTexture.addEventListener('dispose', () => released++);
      }
      disposeInstanceSkeletons(instance);
      assert.ok([...skeletons].every(skeleton => skeleton.boneTexture === null));
    }
    assert.equal(allocated, expectedSkeletons * 50);
    assert.equal(released, allocated, file);
  }
});

test('room teardown stops looped fire and releases references to its audio graph',()=>{
  const audio=new GameAudio();
  const loop={source:{stop(){}},nodes:[]};
  audio.fireVoices=new Map([['fire',loop]]);
  audio.voices.add(loop);
  audio.stopAll();
  assert.equal(audio.fireVoices.size,0);
  assert.equal(audio.voices.size,0);
  assert.ok(loop.released);
});

test('cancelled lazy audio cannot restart when its decode completes', async () => {
  for(const cancel of ['cancelReload','cancelDraw','stopAll']){
    const audio=new GameAudio();audio.ready=true;audio.sampleManifest={banks:{fixture:['fixture']}};
    let complete;audio.loadBank=()=>new Promise(resolve=>{complete=resolve;});
    audio.play('fixture',{channel:cancel==='cancelDraw'?'draw':'reload',delay:2});
    audio[cancel]();let replayed=false;audio.play=()=>{replayed=true;};
    complete(true);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(replayed,false,cancel);
  }
});

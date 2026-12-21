import test from 'node:test';
import assert from 'node:assert/strict';
import { WEAPONS } from '../shared/weapons.js';
import { STARTER_SKINS } from '../shared/progression.js';
import { getSkin } from '../shared/skins.js';
import { UTILITY_ASSETS } from '../shared/utility-assets.js';
import { checkToyPackage, requiredToyAssets, starterIds } from '../scripts/toy-required.mjs';

function manifest() {
  return { bundledAssets: [], bundledGzAssets: [], bundledZstAssets: [...requiredToyAssets()] };
}

test('Toy reserves each stock gun, both starter knives, equipment and their animations', () => {
  const assets = requiredToyAssets();
  const guns = Object.keys(WEAPONS).filter(id => id !== 'knife');
  assert.ok(guns.length >= 34);
  for (const weapon of guns) {
    const skin = getSkin(STARTER_SKINS[weapon]);
    assert.equal(skin.weapon, weapon);
    assert.equal(skin.condition, 'Vanilla');
    assert.ok(starterIds.includes(skin.id));
  }
  for (const id of ['default-ct-vanilla', 'default-t-vanilla']) assert.ok(starterIds.includes(id));
  for (const item of [...starterIds.map(getSkin), ...Object.values(UTILITY_ASSETS)]) {
    assert.ok(assets.has(item.model));
    if (item.animation) assert.ok(assets.has(item.animation.model));
  }
  assert.ok(assets.has('assets/viewmodel/animations.glb'));
});

test('Toy rejects missing GLBs and missing companion animations even when previews exist', () => {
  for (const path of [getSkin('bizon-vanilla').model, getSkin('aug-vanilla').animation.model]) {
    const runtime = manifest();
    runtime.bundledAssets.push(getSkin('bizon-vanilla').preview);
    runtime.bundledZstAssets = runtime.bundledZstAssets.filter(file => file !== path);
    assert.throws(() => checkToyPackage(runtime, 100), /not bundled/);
    runtime.bundledGzAssets.push(path);
    checkToyPackage(runtime, 100);
  }
});

test('Toy ceiling is decimal 148 MB and a smaller explicit budget is respected', () => {
  checkToyPackage(manifest(), 148_000_000);
  assert.throws(() => checkToyPackage(manifest(), 148_000_001, 155_000_000), /too large/);
  assert.throws(() => checkToyPackage(manifest(), 137_000_001, 137_000_000), /too large/);
});

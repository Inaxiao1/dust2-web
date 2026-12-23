import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { motionSubset } from '../server/infection/motion.js';

test('per-weapon infection motion retains timing, bone paths and quantized rotations', async () => {
  const bytes = await readFile(new URL('../public/assets/viewmodel/animations.glb', import.meta.url));
  const loader = new GLTFLoader();
  const parse = async (b) =>
    (await loader.parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), '')).animations;
  const full = await parse(bytes);
  for (const id of ['ak47', 'm4a4', 'bizon', 'awp', 'nova', 'deagle', 'knife']) {
    const include = (name) => name.startsWith(id + '/') && /\/(shoot|heavy|idle|reload)$/.test(name);
    const sliced = motionSubset(bytes, include);
    assert.ok(sliced.length < bytes.length * 0.25, id);
    const clips = await parse(sliced);
    assert.ok(clips.some((c) => c.name === id + '/idle'));
    const expected = full.filter((c) => include(c.name));
    assert.equal(clips.length, expected.length);
    for (const [i, c] of clips.entries()) {
      assert.equal(c.name, expected[i].name);
      assert.equal(c.duration, expected[i].duration);
      assert.deepEqual(c.tracks, expected[i].tracks);
    }
  }
});

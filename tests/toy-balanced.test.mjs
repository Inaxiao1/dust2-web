import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compressModelTextures } from '../scripts/toy-texture-pack.mjs';
import retained from '../scripts/toy-balanced-skins.json' with {type:'json'};
import { getSkin } from '../shared/skins.js';

test('balanced keeps the original 59 optional gun finishes including all four Bizons', () => {
  assert.equal(new Set(retained).size, 59);
  assert.equal(retained.filter(id=>getSkin(id)?.weapon==='bizon').length, 4);
  for (const id of retained) {
    const skin = getSkin(id);
    assert.ok(skin && skin.weapon !== 'knife' && skin.condition !== 'Vanilla');
  }
});

const file = 'public/' + getSkin('bizon-vanilla').model;
test('balanced WebP compression preserves geometry bytes and GLB offsets', {skip:!fs.existsSync(file)}, async () => {
  const original = fs.readFileSync(file);
  const packed = await compressModelTextures(original);
  const parse = buf => {
    const n = buf.readUInt32LE(12);
    assert.equal(n % 4, 0);
    assert.equal(buf.readUInt32LE(8), buf.length);
    assert.equal(buf.readUInt32LE(20+n), buf.length - 28 - n);
    return [JSON.parse(buf.toString('utf8',20,20+n)), buf.subarray(28+n)];
  };
  const [a, before] = parse(original);
  const [b, after] = parse(packed);
  const images = new Set(a.images.map(i=>i.bufferView));
  let saved = 0;
  for (const [index,v] of a.bufferViews.entries()) {
    const start = v.byteOffset || 0;
    const next = b.bufferViews[index];
    if (images.has(index)) {
      assert.ok(next.byteLength <= v.byteLength);
      saved += v.byteLength - next.byteLength;
      next.byteLength = v.byteLength;
    } else {
      assert.ok(before.subarray(start,start+v.byteLength).equals(after.subarray(start,start+v.byteLength)));
    }
  }
  assert.deepEqual(a,b);
  assert.ok(saved>0);
});

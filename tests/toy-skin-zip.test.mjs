import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import { entryBytes, selectSkins, zipDirectory, ZIP_TARGET } from '../scripts/toy-skin-zip.mjs';

test('ZIP sizing accounts for filenames, shared directory trailer and compressed files', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toy-zip-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  fs.mkdirSync(path.join(root, 'assets'));
  const files = {'index.html': Buffer.from('a'.repeat(500)), 'assets/野牛.zst.glb': Buffer.from('test')};
  let expected = 22;
  for (const [name, bytes] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, name), bytes);
    expected += entryBytes(name, bytes);
  }
  const archive = zipDirectory(root);
  assert.equal(archive.length, expected);
  const actual = unzipSync(archive);
  for (const [name, bytes] of Object.entries(files)) assert.deepEqual(Buffer.from(actual[name]), bytes);
  assert.equal(ZIP_TARGET, 146_500_000);
});

test('maximize finish count before spending spare capacity on preferred skins', () => {
  const choices = [9, 5, 3, 2].map(cost => ({cost}));
  const shell = items => 1 + items.length;
  const pick = limit => selectSkins(choices,limit,shell).map(x=>x.cost);
  assert.deepEqual(pick(7), [5]);
  assert.deepEqual(pick(8), [2, 3]);
  assert.deepEqual(pick(10), [2, 5]);
  assert.deepEqual(pick(14), [2, 3, 5]);
});

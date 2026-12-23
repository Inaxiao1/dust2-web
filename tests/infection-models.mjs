import test from 'node:test';
import assert from 'node:assert/strict';
import { infectionModelPath, parseInfectionModel } from '../client/infection-models.js';

test('infection model paths are limited to two infected roles and two perspectives', () => {
  for (const [role, dir] of [['alpha', 'Terminator_Tank'], ['carrier', 'Ghost_Hunter']]) {
    assert.equal(infectionModelPath(role, 'first'), dir + '/FirstPerson.glb');
    assert.equal(infectionModelPath(role, 'third'), dir + '/ThirdPerson.glb');
  }
  for (const role of ['guardian', 'scout', '__proto__', 'constructor', '../']) {
    assert.throws(() => infectionModelPath(role, 'first'), RangeError);
  }
  assert.throws(() => infectionModelPath('alpha', 'side'), RangeError);
});

test('infection adapter rejects a scene without a skinned rig', async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0,
  })).buffer;
  await assert.rejects(parseInfectionModel('alpha', 'third', bytes), /rigged infected model/);
});

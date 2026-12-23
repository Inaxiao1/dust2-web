import test from 'node:test';
import assert from 'node:assert/strict';
import { PlayerTimeline } from '../shared/player-timeline.js';
import { rewindShotTargets } from '../server/shot-targets.js';

test('all modes share geometry-only rewind, authoritative protection, and life and team boundaries', () => {
  const history = new PlayerTimeline();
  const victim = {
    id: 2,
    alive: true,
    team: 'T',
    lifeId: 7,
    x: 1,
    y: 1,
    z: 2,
    crouch: false,
    protectionUntil: 0,
  };
  history.push(100, [victim]);
  history.push(300, [{ ...victim, x: 3, crouch: true }]);
  const now = { ...victim, x: 3, crouch: true, protectionUntil: 900 };
  const sample = rewindShotTargets(history, [now], 150, 300);
  assert.equal(sample.rewindMs, 150);
  assert.deepEqual(sample.players[0], { ...now, x: 1.5, crouch: false });
  for (const change of [{ lifeId: 8 }, { team: 'CT' }, { alive: false }]) {
    const current = { ...now, ...change };
    assert.equal(rewindShotTargets(history, [current], 100, 300).players[0], current);
  }
  assert.equal(rewindShotTargets(history, [now], 0, 300, 500).rewindMs, 200);
  assert.equal(rewindShotTargets(history, [now], 0, 300, 65).rewindMs, 65);
  assert.equal(rewindShotTargets(history, [now], null, 300).rewindMs, 0);
});

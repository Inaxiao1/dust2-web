import test from 'node:test';
import assert from 'node:assert/strict';
import { CASES } from '../shared/cases.js';
import { getSkinUnlockRequirement as requirement } from '../shared/progression.js';
import { SKINS, getSkin } from '../shared/skins.js';
import { earlyCaseOdds, earlySkinIds, growthOrder } from '../scripts/toy-growth.mjs';

test('growth reserves early mastery, common drops, social finishes and all Bizons', () => {
  const keep = new Set(earlySkinIds());
  for (const s of SKINS) {
    const r = requirement(s.id);
    if (r.type === 'starter' || s.weapon === 'knife') {
      assert.ok(!keep.has(s.id));
    } else if (s.weapon === 'bizon' || ['toy_follow','toy_triple'].includes(r.type)
        || (r.type === 'growth' && r.tier <= 2) || r.rarity === 'milspec') {
      assert.ok(keep.has(s.id), s.id);
    }
  }
  assert.ok(!keep.has('ak47-wild-lotus'));
});

test('early box chances account for repeated gifts and uniform draws within rarity', () => {
  const odds = earlyCaseOdds();
  const sample = id => CASES.find(c=>c.id===id).items.find(i=>i.rarity==='milspec').id;
  const starter = odds.get(sample('case_pioneer_sport'));
  assert.equal(starter.firstLevel,1);
  assert.ok(Math.abs(starter.chance - (1 - (1 - .7992/8)**2)) < 1e-9);
  assert.equal(odds.get(sample('case_tactical_spec')).firstLevel,3);
  assert.equal(odds.get(sample('case_cyber_neon')).firstLevel,4);
  assert.equal(odds.get(sample('case_legacy_master')).firstLevel,5);
});

test('starter crate outranks later restricted drops and selection includes shell costs', () => {
  const candidates = CASES.slice(0,2).map(c => ({
    skin:getSkin(c.items.find(i=>i.rarity==='restricted').id), cost:10,
  }));
  const [first, second] = candidates;
  assert.deepEqual(growthOrder([second, first], 11, items=>items.length), [first]);
  assert.deepEqual(growthOrder([second, {...first,cost:12}], 11, items=>items.length), [second]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readVideoActivities } from '../server/video-activities.js';
import { normalizeVideoActivity } from '../shared/video-activities.js';

const task = { enabled: true, bvid: 'BV1000000000', title: '测试', rewards: [{type:'xp', amount:100}] };
test('activity history excludes upcoming and disabled videos and never changes active claim list', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs2-video-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'activities.json');
  const activities = [
    {}, {startsAt:100}, {priority:1}, {pinned:true}, {expiresAt:100}, {enabled:false}, {startsAt:101}
  ].map((fields, i) => ({...task, ...fields, bvid:'BV100000000' + i}));
  fs.writeFileSync(file, JSON.stringify({activities}));
  const ids = entries => entries.map(entry => Number(entry.bvid.at(-1)));
  assert.deepEqual(ids(readVideoActivities(file, 100)), [3,2,1,0]);
  assert.deepEqual(ids(readVideoActivities(file, 100, true)), [3,2,1,0,4]);
  fs.writeFileSync(file, JSON.stringify({activities:[task, task]}));
  assert.throws(() => readVideoActivities(file), /重复/);
});

test('activity metadata accepts HTTPS artwork and rejects unsafe URLs and malformed ordering', () => {
  const coverURL = 'https://example.org/image.webp';
  assert.equal(normalizeVideoActivity({...task,coverURL}).coverURL, coverURL);
  for (const fields of [{coverURL:'http://example.org'}, {coverURL:'https://a:b@example.org'}, {pinned:1}, {priority:1.5}]) {
    assert.equal(normalizeVideoActivity({...task,...fields}), null);
  }
});

test('lobby preview uses catalog artwork without changing the reward grant', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs2-promo-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'activities.json');
  const rewards = [{type:'case',caseId:'case_pioneer_sport',quantity:1}];
  fs.writeFileSync(file, JSON.stringify({activities:[{...task, rewards}]}));
  const [promo] = readVideoActivities(file);
  assert.equal(promo.preview, 'assets/cases/case_pioneer_sport.webp');
  assert.deepEqual(normalizeVideoActivity(promo).rewards, normalizeVideoActivity({...task, rewards}).rewards);
});

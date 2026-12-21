import fs from 'node:fs';
import { getSkin } from '../shared/skins.js';
import { getCase } from '../shared/cases.js';
import { activityIsOpen, normalizeVideoActivity } from '../shared/video-activities.js';

export function readVideoActivities(file, now = Date.now(), includeExpired = false, includeSelf = false) {
  if (!file) return [];
  const { activities } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(activities)) throw Error('需要 activities 数组');
  const seen = new Set();
  const published = [];
  for (const raw of activities) {
    const task = normalizeVideoActivity(raw);
    if (!task || seen.has(task.bvid)) throw Error('活动配置无效或 BV 号重复');
    seen.add(task.bvid);
    // Older clients always offer SDK verification.
    if (task.verification === 'self' && !includeSelf) continue;
    if (raw.enabled !== true || task.startsAt > now) continue;
    if (!includeExpired && !activityIsOpen(task, now)) continue;
    const skin = task.rewards.find(r => r.type === 'skin');
    const crate = task.rewards.find(r => r.type === 'case');
    task.preview = getSkin(skin?.skinId)?.preview || getCase(crate?.caseId)?.icon || '';
    published.push(task);
  }
  return published.sort((a, b) => b.pinned - a.pinned || b.priority - a.priority || b.startsAt - a.startsAt);
}

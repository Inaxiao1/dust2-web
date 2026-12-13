import { normalizeRewardGrant } from './rewards.js';

export function normalizeVideoActivity(raw) {
  if (!raw || typeof raw.bvid !== 'string' || !/^BV1[0-9A-Za-z]{9}$/.test(raw.bvid)) return null;
  if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 80) return null;
  const { pinned = false, priority = 0, coverURL = '' } = raw;
  if (typeof pinned !== 'boolean' || !Number.isSafeInteger(priority) || typeof coverURL !== 'string') return null;
  if (coverURL) {
    try {
      const url = new URL(coverURL);
      if (url.protocol !== 'https:' || url.username || url.password) return null;
    } catch { return null; }
  }
  const { startsAt = 0, expiresAt = 0 } = raw;
  if (![startsAt, expiresAt].every(t => Number.isSafeInteger(t) && t >= 0 && t <= 8640000000000000)) return null;
  if (expiresAt && startsAt >= expiresAt) return null;
  if (!Array.isArray(raw.rewards) || !raw.rewards.length || raw.rewards.length > 8) return null;
  const rewards = raw.rewards.map(item => normalizeRewardGrant(item));
  if (rewards.some((reward, i) => {
    if (!reward) return true;
    const item = raw.rewards[i];
    if (reward.type === 'skin') return !item.skinId;
    if (reward.type === 'case') return !item.caseId || reward.quantity !== item.quantity;
    return reward.type !== 'xp' || reward.amount !== item.amount;
  })) return null;
  return { bvid: raw.bvid, title: raw.title.trim(), startsAt, expiresAt, pinned, priority, coverURL, rewards };
}

export function activityIsOpen(task, now) {
  return task.startsAt <= now && (!task.expiresAt || now < task.expiresAt);
}

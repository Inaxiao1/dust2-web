import { normalizeRewardGrant } from './rewards.js';

const copyLimits = { label: 12, lobbyLabel: 12, description: 48, go: 12, claim: 12, auth: 12, afterVisit: 48 };

function normalizeCopy(input = {}) {
  const copy = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return copy;
  for (const [key, limit] of Object.entries(copyLimits)) {
    if (typeof input[key] !== 'string') continue;
    const text = input[key].trim();
    if ([...text].length > limit || /[\r\n]/.test(text)) continue;
    if (text || !['go', 'claim', 'auth'].includes(key)) copy[key] = text;
  }
  return copy;
}

export function normalizeVideoActivity(raw) {
  if (!raw || typeof raw.bvid !== 'string' || !/^BV1[0-9A-Za-z]{9}$/.test(raw.bvid)) return null;
  if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 80) return null;
  const { verification = 'toy' } = raw;
  if (!['toy', 'self'].includes(verification)) return null;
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
  return { verification, copy: normalizeCopy(raw.copy), bvid: raw.bvid, title: raw.title.trim(), startsAt, expiresAt, pinned, priority, coverURL, rewards };
}

export function activityIsOpen(task, now) {
  return task.startsAt <= now && (!task.expiresAt || now < task.expiresAt);
}

import { CASES, rewardForCareerLevel, effectiveCaseWeights } from '../shared/cases.js';
import { getSkinUnlockRequirement } from '../shared/progression.js';
import { SKINS } from '../shared/skins.js';

// Count only the guaranteed supply route. Match drops and events are optional.
export function earlyCaseOdds() {
  const odds = new Map();
  for (let level = 1; level <= 5; level++) {
    for (const {caseId, quantity} of rewardForCareerLevel(level).cases) {
      const box = CASES.find(c => c.id === caseId);
      const weights = effectiveCaseWeights(box);
      const total = Object.values(weights).reduce((a,b) => a+b, 0);
      for (const item of box.items) {
        if (item.kind !== 'skin' || item.rarity === 'exceedingly_rare') continue;
        const pool = box.items.filter(other => other.rarity === item.rarity);
        const chance = weights[item.rarity] / total / pool.length;
        const prev = odds.get(item.id);
        odds.set(item.id, {
          firstLevel: prev?.firstLevel ?? level,
          chance: 1 - (1 - (prev?.chance ?? 0)) * (1 - chance) ** quantity,
        });
      }
    }
  }
  return odds;
}

// These groups can be reached early without a high career level. Keep the
// Bizon set complete because it previously depended entirely on CDN loading.
export function earlySkinIds() {
  const odds = earlyCaseOdds();
  return SKINS.filter(s => {
    const req = getSkinUnlockRequirement(s.id);
    if (req.type === 'starter') return false;
    // Keep Dragon Lore available without an external download.
    if (s.id === 'awp-dragon-lore') return true;
    if (s.weapon === 'bizon' || req.type === 'toy_follow' || req.type === 'toy_triple') return true;
    if (s.weapon === 'knife') return false;
    if (req.type === 'growth') return req.tier <= 2;
    return req.rarity === 'milspec' && odds.has(s.id);
  }).map(s => s.id);
}

// Fill from the first available box tiers, then later mastery milestones.
// Within a tier, a more frequent early drop wins. Ties favor smaller files.
export function growthOrder(choices, budget, shellBytes) {
  const odds = earlyCaseOdds();
  function rank({skin}) {
    const req = getSkinUnlockRequirement(skin.id);
    const drop = odds.get(skin.id);
    if (drop) return [req.tier, drop.firstLevel, -drop.chance];
    if (req.type === 'growth') return [req.tier, req.matches || 0, req.weaponKills || 0];
    return [Infinity, 0, 0];
  }
  const sorted = choices.slice().sort((a,b) => {
    const x = rank(a), y = rank(b);
    return x[0]-y[0] || x[1]-y[1] || x[2]-y[2] || a.cost-b.cost;
  });
  const chosen = [];
  for (const item of sorted) {
    if (item.cost > budget || item.cost + shellBytes([...chosen, item]) > budget) continue;
    chosen.push(item);
    budget -= item.cost;
  }
  // Keep the earliest picks. Trade the last box finish for two smaller ones
  // only if both belong to the same tier and fit with their updated manifest.
  const last = chosen.at(-1);
  if (last && odds.has(last.skin.id)) {
    const prefix = chosen.slice(0, -1);
    const replacements = [];
    let free = budget + last.cost;
    for (const item of sorted) {
      if (chosen.includes(item) || !odds.has(item.skin.id) || rank(item)[0] !== rank(last)[0]) continue;
      if (item.cost >= last.cost || item.cost > free) continue;
      if (item.cost + shellBytes([...prefix, ...replacements, item]) > free) continue;
      replacements.push(item);
      free -= item.cost;
      if (replacements.length === 2) return [...prefix, ...replacements];
    }
  }
  return chosen;
}

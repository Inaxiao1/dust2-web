import { reloadProfile } from '../shared/reload-profiles.js';

export const EQUIP_SECONDS = 0.18;

export function reloadCommitSeconds(weapon, empty) {
  const fraction =
    weapon.reloadStyle === 'shell' ? 1 : (reloadProfile(weapon.id, empty)?.commitFraction ?? 1);
  return fraction * weapon.reloadTime;
}

export function loadAmmo(weapon, slot, { replace = weapon.reserveAmmoAsClips } = {}) {
  const needed = weapon.reloadStyle === 'shell' ? 1 : replace ? weapon.magazine : weapon.magazine - slot.ammo;
  const transfer = Math.min(needed, slot.reserve);
  slot.ammo = replace ? transfer : slot.ammo + transfer;
  slot.reserve -= transfer;
}

export function bulletDamage(weapon, distance, headshot, scale, headMultiplier = weapon.headMultiplier) {
  return (
    weapon.damage *
    (headshot ? headMultiplier : 1) *
    Math.pow(weapon.rangeModifier ?? 0.98, distance / (500 * 0.0254)) *
    scale
  );
}

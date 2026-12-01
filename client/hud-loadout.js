import {WEAPONS, getWeapon} from '../shared/weapons.js';
import {EQUIPMENT, UTILITY_IDS} from '../shared/equipment.js';
import {uiIcon, weaponIconId, knifeDisplayName} from './ui-icons.js';
import {keycap} from './match-shortcuts.js';

/** Render only the local player's authoritative equipment, never opponents'. */
export function loadoutRows(self, equippedSkins = null) {
  const inventory = Array.isArray(self.inventory) ? self.inventory : [];
  const rows = [];
  const knifeSkinId =
    (self.weapon === 'knife' ? self.skinId : null) ||
    equippedSkins?.knife ||
    self.skins?.knife ||
    null;
  for (const slot of [1, 2, 3]) {
    const id = inventory.find(id => WEAPONS[id]?.slot === slot);
    if (id) {
      const name = id === 'knife' ? knifeDisplayName(knifeSkinId, self.team) : getWeapon(id).name;
      const iconId = weaponIconId(id, id === 'knife' ? knifeSkinId : null, self.team);
      rows.push({slot, id, iconId, name, count: 1, active: self.weapon === id});
    }
  }
  for (const id of UTILITY_IDS) {
    const count = Math.max(0, Math.floor(Number(self.utilityCounts?.[id]) || 0));
    if (count) rows.push({slot: 4, id, iconId: id, name: EQUIPMENT[id].name, count, active: self.weapon === id});
  }
  if (self.hasBomb) rows.push({slot: 5, id: 'c4', iconId: 'c4', name: 'C4 炸弹', count: 1, active: self.weapon === 'c4'});
  if (self.defuseKit) rows.push({slot: null, id: 'defusekit', iconId: 'defusekit', name: '拆弹工具', count: 1, active: false});
  return rows;
}

export class HudLoadout {
  constructor(parent) {
    this.element = document.createElement('section');
    this.element.className = 'hud-loadout';
    this.element.setAttribute('aria-label', '携带装备');
    parent?.append(this.element);
  }
  update(self, equippedSkins = null, shortcuts = ['1','2','3','4','5']) {
    const rows = loadoutRows(self, equippedSkins), signature = JSON.stringify([rows, shortcuts]);
    if (signature === this.signature) return;
    this.signature = signature;
    const itemFor = row => {
      const item = document.createElement('div');
      item.className = `hud-loadout-row${row.active ? ' selected' : ''}${row.slot === 4 ? ' grenade' : ''}`;
      item.dataset.slot = row.slot ?? 'kit';
      item.setAttribute('aria-label', `${row.name}${row.count > 1 ? ` × ${row.count}` : ''}${row.active ? ' · 当前装备' : ''}`);
      if (row.active) item.setAttribute('aria-current', 'true');
      item.append(uiIcon(row.iconId || row.id));
      if (row.count > 1) {
        const count = document.createElement('b');count.textContent = `×${row.count}`;
        item.append(count);
      }
      return item;
    };
    const items = [];
    for (let slot=1; slot<=5; slot++) {
      const equipment = rows.filter(row => row.slot === slot);
      if (!equipment.length) continue;
      const line = document.createElement('div');
      line.className = 'hud-loadout-line';
      line.dataset.slot = slot;
      line.classList.toggle('selected', equipment.some(row => row.active));
      const icons = document.createElement('div');icons.className = 'hud-loadout-items';
      icons.append(...equipment.map(itemFor));
      line.append(icons);
      const key = keycap(shortcuts[slot-1]);
      if (key) line.append(key);
      items.push(line);
    }
    this.element.replaceChildren(...items);
  }
}

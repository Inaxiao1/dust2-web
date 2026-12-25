// Data only. Role variants share a base class, not a chain of runtime subclasses.
import { TEAM_LOADOUTS, WEAPONS } from './weapons.js';
const roles = {
  scout: {
    name: '队员',
    team: 'human',
    hp: 100,
    speed: 1,
    jump: 1,
    resist: 0,
    skill: 'transform',
    gun: true,
    blade: [500, 950],
    radius: 0.32,
  },
  guardian: {
    name: '守卫',
    team: 'human',
    hp: 3600,
    speed: 1.15,
    jump: 1.15,
    resist: 0.3,
    blade: [1500, 3000],
    radius: 0.35,
  },
  carrier: {
    name: '幽灵',
    team: 'infected',
    hp: 2200,
    speed: 1.18,
    jump: 1.2,
    resist: 0,
    claw: [800, 1400],
    radius: 0.35,
    model: 'carrier',
    evolution: [
      [2, 3400],
      [4, 4500],
    ],
  },
  alpha: {
    name: '首领',
    team: 'infected',
    hp: 7000,
    speed: 1.1,
    jump: 1.15,
    resist: 0.35,
    claw: [1200, 1800],
    radius: 0.46,
    skill: 'shield',
    model: 'alpha',
  },
};
function validateRole(id, r, base) {
  const positive = (n) => Number.isFinite(n) && n > 0;
  const damage = r.claw || r.blade;
  if (
    typeof r.name !== 'string' ||
    !r.name.trim() ||
    r.team !== base.team ||
    r.gun !== base.gun ||
    (r.skill != null && r.skill !== base.skill) ||
    !!r.claw !== !!base.claw ||
    !!r.blade !== !!base.blade ||
    !Array.isArray(damage) ||
    damage.length !== 2 ||
    !damage.every(positive) ||
    ![r.hp, r.speed, r.jump, r.radius].every(positive) ||
    !Number.isFinite(r.resist) ||
    r.resist < 0 ||
    r.resist > 1
  )
    throw Error('Invalid attributes ' + id);
  if (r.evolution != null) {
    if (!r.claw || !Array.isArray(r.evolution)) throw Error('Invalid evolution ' + id);
    let last = 0,
      health = r.hp;
    for (const stage of r.evolution) {
      if (
        !Array.isArray(stage) ||
        stage.length !== 2 ||
        !Number.isInteger(stage[0]) ||
        stage[0] <= last ||
        !positive(stage[1]) ||
        stage[1] < health
      )
        throw Error('Invalid evolution ' + id);
      [last, health] = stage;
    }
  }
}
export function roleCatalog(variants = {}) {
  const result = Object.create(null);
  for (const [id, spec] of Object.entries(roles)) result[id] = { ...spec, base: id };
  for (const [id, { base, ...fields }] of Object.entries(variants)) {
    if (!Object.hasOwn(roles, base) || result[id] || !/^[a-z][a-z0-9_]+$/.test(id))
      throw Error('Invalid role ' + id);
    const r = { ...result[base], ...fields };
    validateRole(id, r, roles[base]);
    result[id] = r;
  }
  for (const r of Object.values(result)) {
    for (const key of ['claw', 'blade']) if (r[key]) r[key] = Object.freeze([...r[key]]);
    if (r.evolution) r.evolution = Object.freeze(r.evolution.map((stage) => Object.freeze([...stage])));
    Object.freeze(r);
  }
  return Object.freeze(result);
}
export const infectionRoles = roleCatalog();
export const meleeProfiles = {
  claw: [
    { reach: 1.75, delay: 0.16, period: 0.55, arc: 0.69, targets: 1 },
    { reach: 2.1, delay: 0.37, period: 1.15, arc: 0.61, targets: 1 },
  ],
  blade: [
    { reach: 1.9, delay: 0.13, period: 0.55, arc: 0.72, targets: 1 },
    { reach: 2.4, delay: 0.35, period: 1.15, arc: 0.53, targets: 3 },
  ],
};
const tunedArsenals = {
  ak47: [180, 1],
  m4a4: [180, 1],
  p90: [250, 0.85],
  bizon: [320, 0.85],
  m249: [300, 1.15],
  negev: [450, 1.15],
  awp: [35, 2.5],
  nova: [48, 1.8],
  deagle: [56, 0.65],
};
// The infection shop follows the same team weapon catalogue as the normal
// room. Keep the mode's tuned reserve and impulse values where they exist, and
// fill the remaining team weapons from their authored magazine/reserve data.
for (const id of new Set(Object.values(TEAM_LOADOUTS).flatMap((groups) => Object.values(groups).flat()))) {
  if (!tunedArsenals[id] && WEAPONS[id])
    tunedArsenals[id] = [WEAPONS[id].reserve ?? WEAPONS[id].magazine * 3, 1];
}
export const arsenals = Object.freeze(tunedArsenals);
export const infectionPrimaries = Object.freeze(Object.keys(arsenals).filter(id => WEAPONS[id].slot === 1));
export const infectionPrimary = id => infectionPrimaries.includes(id) ? id : 'ak47';

export function infectionShopWeapons(team) {
  const groups = TEAM_LOADOUTS[team] || TEAM_LOADOUTS.T;
  return {
    pistols: [...groups.pistols],
    mid: [...groups.mid],
    rifles: [...groups.rifles],
  };
}
export const tickRate = 30,
  snapshotTicks = 2,
  protocol = 'infection-v1';
export const supplies = {
  first: 30,
  interval: 30,
  ttl: 25,
  range: 1.8,
  hold: 0.5,
  types: ['ammo', 'power', 'm249', 'grenade', 'bizon', 'negev'],
};

export const infectionRules = Object.freeze({
  warmup: 15,
  startingMoney: 8000,
  duration: 180,
  respawn: 5,
  grace: 12,
  throwRecovery: 0.7,
  carrierHp: infectionRoles.carrier.hp,
  alphaHp: infectionRoles.alpha.hp,
  guardianHp: infectionRoles.guardian.hp,
  shieldDuration: 4,
  shieldCooldown: 24,
  moraleStep: 0.12,
  moraleLimit: 6,
});

export const infectionRadio = Object.freeze([
  '集合守高点', '一起突破', '附近有敌人', '需要队友支援', '撤退换点', '注意补给',
]);

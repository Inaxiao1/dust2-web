/**
 * CS2 Weapon Case & Economy System (pure deterministic ES module, zero DOM deps).
 *
 * - 4 themed cases covering ALL 109 non-explicit/non-social gun skins + all 7 non-starter
 *   authentic CS2 3D gloves + bonus early-unlock chase knives in high-tier gold pools.
 * - Authentic Valve / Perfect World CS2 official weapon case drop rates (independent rolls,
 *   no artificial pity distortion):
 *     - Mil-Spec (军规级 · 蓝):          79.92%
 *     - Restricted (受限 · 紫):          15.98%
 *     - Classified (保密 · 粉):           3.20%
 *     - Covert (隐秘 · 红):               0.64%
 *     - Exceedingly Rare (罕见特殊 ★ · 金): 0.26%
 * - Every gun skin is assigned its official CS2 rarity grade from Valve's items_game.txt
 *   (with the 5 map-collection Consumer/Industrial finishes placed in the case base Mil-Spec tier).
 * - Free-to-open (no keys required): earn cases via career level-ups, post-match drops,
 *   and spendable Combat Points (军需点) from kills, rounds, matches, and duplicate refunds.
 */
import { getSkin } from './skins.js';
import { getGlove, DEFAULT_GLOVE_ID } from './gloves.js';
import { getWeapon } from './weapons.js';

export const CASE_RARITIES = Object.freeze({
  milspec: Object.freeze({
    id: 'milspec',
    label: '军规级',
    shortLabel: '蓝',
    color: '#4b69ff',
    glow: 'rgba(75, 105, 255, 0.38)',
    order: 1,
    refundPoints: 45,
  }),
  restricted: Object.freeze({
    id: 'restricted',
    label: '受限',
    shortLabel: '紫',
    color: '#8847ff',
    glow: 'rgba(136, 71, 255, 0.42)',
    order: 2,
    refundPoints: 130,
  }),
  classified: Object.freeze({
    id: 'classified',
    label: '保密',
    shortLabel: '粉',
    color: '#d32ce6',
    glow: 'rgba(211, 44, 230, 0.46)',
    order: 3,
    refundPoints: 360,
  }),
  covert: Object.freeze({
    id: 'covert',
    label: '隐秘',
    shortLabel: '红',
    color: '#eb4b4b',
    glow: 'rgba(235, 75, 75, 0.52)',
    order: 4,
    refundPoints: 1200,
  }),
  exceedingly_rare: Object.freeze({
    id: 'exceedingly_rare',
    label: '罕见特殊物品 ★',
    shortLabel: '金 ★',
    color: '#ffd700',
    glow: 'rgba(255, 215, 0, 0.62)',
    order: 5,
    refundPoints: 3000,
  }),
});

export const RARITY_ORDER = Object.freeze([
  'exceedingly_rare',
  'covert',
  'classified',
  'restricted',
  'milspec',
]);

/** Official Valve / Perfect World CS2 weapon case probabilities (sum = 100.00%). */
export const CS2_OFFICIAL_WEIGHTS = Object.freeze({
  milspec: 79.92,
  restricted: 15.98,
  classified: 3.20,
  covert: 0.64,
  exceedingly_rare: 0.26,
});

export const STANDARD_WEIGHTS = CS2_OFFICIAL_WEIGHTS;
export const MASTER_WEIGHTS = CS2_OFFICIAL_WEIGHTS;

// Legacy cloud-save field clamps (retained for save backward compatibility; real CS2 uses no pity).
export const PITY_RARE_THRESHOLD = 0;
export const PITY_GOLD_SOFT_START = 0;
export const PITY_GOLD_HARD_CAP = 0;

export const ECONOMY_RATES = Object.freeze({
  killPoints: 6,
  headshotBonusPoints: 3,
  roundPoints: 12,
  matchBasePoints: 80,
  matchWinBonusPoints: 50,
  matchDropBaseChance: 0.55,
  matchDropWinChance: 0.75,
  matchDropPityMatches: 2,
  dailyMatchDropCap: 10,
});

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Return the calendar day string (`YYYY-MM-DD`) in Beijing time (UTC+8) for `now`.
 * Uses pure UTC+8 offset math so daily drop reset is identical across all timezones.
 */
export function getBeijingDayKey(now = Date.now()) {
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const d = new Date(ts + BEIJING_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function normalizeDayKey(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return DAY_KEY_RE.test(s) ? s : '';
}

function skinItem(id, rarity) {
  return Object.freeze({ kind: 'skin', id, rarity });
}

function gloveItem(id) {
  return Object.freeze({ kind: 'glove', id, rarity: 'exceedingly_rare' });
}

function knifeGoldItem(id) {
  return Object.freeze({ kind: 'skin', id, rarity: 'exceedingly_rare' });
}

export const CASES = Object.freeze([
  Object.freeze({
    id: 'case_pioneer_sport',
    name: '先驱运动武器箱',
    englishName: 'Pioneer Sport Case',
    subtitle: '含潘多拉 / 迈阿密 / 超导体 / 王蛇 4 款原版 3D 手套',
    badge: '手套精选',
    accent: '#38bdf8',
    icon: 'assets/cases/case_pioneer_sport.webp',
    price: 300,
    dropWeight: 32,
    weights: CS2_OFFICIAL_WEIGHTS,
    featuredGoldId: 'sporty-pandora',
    featuredGoldKind: 'glove',
    items: Object.freeze([
      // ★ Exceedingly Rare (4 authentic CS2 gloves) — 0.26%
      gloveItem('sporty-pandora'),
      gloveItem('sporty-vice'),
      gloveItem('sporty-superconductor'),
      gloveItem('slick-king-snake'),
      // Covert / 隐秘 (3 — official CS2 Covert) — 0.64%
      skinItem('aug-akihabara-accept', 'covert'),
      skinItem('p90-asiimov', 'covert'),
      skinItem('ssg08-blood-in-the-water', 'covert'),
      // Classified / 保密 (8 — official CS2 Classified) — 3.20%
      skinItem('galilar-sugar-rush', 'classified'),
      skinItem('mp9-food-chain-1037', 'classified'),
      skinItem('aug-momentum-845', 'classified'),
      skinItem('ssg08-turbo-peek-1101', 'classified'),
      skinItem('mp9-airlock', 'classified'),
      skinItem('aug-stymphalian-690', 'classified'),
      skinItem('p250-franklin-295', 'classified'),
      skinItem('ump45-wild-child-1236', 'classified'),
      // Restricted / 受限 (8 — official CS2 Restricted) — 15.98%
      skinItem('p90-neoqueen-1233', 'restricted'),
      skinItem('revolver-banana-cannon-1232', 'restricted'),
      skinItem('ssg08-fever-dream-956', 'restricted'),
      skinItem('galilar-stone-cold-494', 'restricted'),
      skinItem('p90-vent-rush-1154', 'restricted'),
      skinItem('elite-cobalt-quartz-249', 'restricted'),
      skinItem('revolver-crazy-8-1145', 'restricted'),
      skinItem('m249-downtown-1148', 'restricted'),
      // Mil-Spec / 军规级 (8 — official CS2 Mil-Spec / base tier) — 79.92%
      skinItem('ssg08-mainframe-001-967', 'milspec'),
      skinItem('galilar-rocket-pop-478', 'milspec'),
      skinItem('p90-freight-969', 'milspec'),
      skinItem('mp9-featherweight-1225', 'milspec'),
      skinItem('negev-ultralight-958', 'milspec'),
      skinItem('p250-metallic-ddpat-34', 'milspec'),
      skinItem('tec9-isaac-303', 'milspec'),
      skinItem('nova-army-sheen-298', 'milspec'),
    ]),
  }),

  Object.freeze({
    id: 'case_tactical_spec',
    name: '战地特勤武器箱',
    englishName: 'Tactical Specialist Case',
    subtitle: '含深红和服 / 专业渐变 / 钴蓝骷髅裹手 + 血腥运动 / 火灵',
    badge: '特勤手套',
    accent: '#f97316',
    icon: 'assets/cases/case_tactical_spec.webp',
    price: 300,
    dropWeight: 32,
    weights: CS2_OFFICIAL_WEIGHTS,
    featuredGoldId: 'specialist-crimson-kimono',
    featuredGoldKind: 'glove',
    items: Object.freeze([
      // ★ Exceedingly Rare (4 authentic CS2 gloves) — 0.26%
      gloveItem('specialist-crimson-kimono'),
      gloveItem('specialist-fade'),
      gloveItem('handwrap-cobalt-skulls'),
      gloveItem('sporty-superconductor'),
      // Covert / 隐秘 (3 — official CS2 Covert) — 0.64%
      skinItem('mp7-bloodsport', 'covert'),
      skinItem('fiveseven-hyper-beast', 'covert'),
      skinItem('hkp2000-fire-elemental', 'covert'),
      // Classified / 保密 (8 — official CS2 Classified) — 3.20%
      skinItem('tec9-fuel-injector', 'classified'),
      skinItem('scar20-bloodsport-597', 'classified'),
      skinItem('hkp2000-imperial-dragon-591', 'classified'),
      skinItem('famas-mecha-industries-626', 'classified'),
      skinItem('xm1014-tranquility', 'classified'),
      skinItem('hkp2000-wicked-sick-1224', 'classified'),
      skinItem('mp7-abyssal-apparition-1133', 'classified'),
      skinItem('xm1014-entombed-970', 'classified'),
      // Restricted / 受限 (8 — official CS2 Restricted) — 15.98%
      skinItem('fiveseven-boost-protocol-1093', 'restricted'),
      skinItem('nova-toy-soldier-716', 'restricted'),
      skinItem('g3sg1-dream-glade-1129', 'restricted'),
      skinItem('negev-power-loader', 'restricted'),
      skinItem('tec9-brother-964', 'restricted'),
      skinItem('xm1014-zombie-offensive-1135', 'restricted'),
      skinItem('xm1014-black-tie-557', 'restricted'),
      skinItem('revolver-reboot', 'restricted'),
      // Mil-Spec / 军规级 (8 — official CS2 Mil-Spec / base tier) — 79.92%
      skinItem('fiveseven-urban-hazard-387', 'milspec'),
      skinItem('fiveseven-scrawl-1128', 'milspec'),
      skinItem('tec9-ice-cap-599', 'milspec'),
      skinItem('hkp2000-lifted-spirits-1138', 'milspec'),
      skinItem('mp7-cirrus-627', 'milspec'),
      skinItem('mp7-motherboard-782', 'milspec'),
      skinItem('nova-wood-fired-809', 'milspec'),
      skinItem('ump45-corporal-281', 'milspec'),
    ]),
  }),

  Object.freeze({
    id: 'case_cyber_neon',
    name: '赛博幻影武器箱',
    englishName: 'Cyber Neon Case',
    subtitle: '含迈阿密 / 专业渐变手套 + 骷髅 / 锯齿爪 / 廓尔喀稀世短刃',
    badge: '霓虹刀手',
    accent: '#a855f7',
    icon: 'assets/cases/case_cyber_neon.webp',
    price: 350,
    dropWeight: 22,
    weights: CS2_OFFICIAL_WEIGHTS,
    featuredGoldId: 'sporty-vice',
    featuredGoldKind: 'glove',
    items: Object.freeze([
      // ★ Exceedingly Rare (3 gloves + 3 prestige knives) — 0.26%
      gloveItem('sporty-vice'),
      gloveItem('specialist-fade'),
      gloveItem('handwrap-cobalt-skulls'),
      knifeGoldItem('skeleton-vanilla'),
      knifeGoldItem('talon-vanilla'),
      knifeGoldItem('kukri-vanilla'),
      // Covert / 隐秘 (3 — official CS2 Covert) — 0.64%
      skinItem('mac10-neon-rider', 'covert'),
      skinItem('famas-roll-cage', 'covert'),
      skinItem('p250-see-ya-later', 'covert'),
      // Classified / 保密 (8 — official CS2 Classified) — 3.20%
      skinItem('cz75a-xiangliu', 'classified'),
      skinItem('mp5sd-phosphor', 'classified'),
      skinItem('p250-undertow', 'classified'),
      skinItem('mac10-disco-tech-947', 'classified'),
      skinItem('famas-rapid-eye-movement-1127', 'classified'),
      skinItem('galilar-chromatic-aberration-1038', 'classified'),
      skinItem('p250-visions-1153', 'classified'),
      skinItem('elite-melondrama-1126', 'classified'),
      // Restricted / 受限 (8 — official CS2 Restricted) — 15.98%
      skinItem('sg553-dragon-tech-1151', 'restricted'),
      skinItem('famas-zx-spectron-1092', 'restricted'),
      skinItem('mac10-allure-965', 'restricted'),
      skinItem('cz75a-tigris-350', 'restricted'),
      skinItem('bizon-space-cat-1125', 'restricted'),
      skinItem('m249-nebula-crusader', 'restricted'),
      skinItem('mp5sd-kitbash-974', 'restricted'),
      skinItem('sg553-darkwing-955', 'restricted'),
      // Mil-Spec / 军规级 (8 — official CS2 Mil-Spec / base tier) — 79.92%
      skinItem('mp5sd-necro-jr-1137', 'milspec'),
      skinItem('sg553-cyberforce-1234', 'milspec'),
      skinItem('mp5sd-liquidation-1231', 'milspec'),
      skinItem('mac10-ensnared-1131', 'milspec'),
      skinItem('cz75a-circaetus-1036', 'milspec'),
      skinItem('revolver-grip-701', 'milspec'),
      skinItem('m249-o-s-i-p-r-1042', 'milspec'),
      skinItem('m249-submerged-1242', 'milspec'),
    ]),
  }),

  Object.freeze({
    id: 'case_legacy_master',
    name: '王者秘藏武器箱',
    englishName: 'Legacy Master Case',
    subtitle: '含多普勒蓝/红宝石 & 黑珍珠爪子刀 + M9 + 顶级手套',
    badge: '典藏秘藏',
    accent: '#eab308',
    icon: 'assets/cases/case_legacy_master.webp',
    price: 350,
    dropWeight: 14,
    weights: CS2_OFFICIAL_WEIGHTS,
    featuredGoldId: 'karambit-sapphire',
    featuredGoldKind: 'skin',
    items: Object.freeze([
      // ★ Exceedingly Rare (4 legendary chase knives + 3 flagship gloves) — 0.26%
      knifeGoldItem('karambit-sapphire'),
      knifeGoldItem('karambit-ruby'),
      knifeGoldItem('karambit-black-pearl'),
      knifeGoldItem('m9-vanilla'),
      gloveItem('sporty-pandora'),
      gloveItem('specialist-crimson-kimono'),
      gloveItem('slick-king-snake'),
      // Covert / 隐秘 (3 — official CS2 Covert) — 0.64%
      skinItem('bizon-judgement-of-anubis', 'covert'),
      skinItem('sawedoff-the-kraken', 'covert'),
      skinItem('aug-chameleon-280', 'covert'),
      // Classified / 保密 (9 — official CS2 Classified) — 3.20%
      skinItem('p90-emerald-dragon', 'classified'),
      skinItem('sg553-integrale', 'classified'),
      skinItem('nova-hyper-beast', 'classified'),
      skinItem('mag7-justice', 'classified'),
      skinItem('ump45-primal-saber', 'classified'),
      skinItem('scar20-cyrex', 'classified'),
      skinItem('elite-cobra-strike', 'classified'),
      skinItem('g3sg1-flux', 'classified'),
      skinItem('sawedoff-kiss-love-1155', 'classified'),
      // Restricted / 受限 (9 — official CS2 Restricted) — 15.98%
      skinItem('mag7-monster-call-961', 'restricted'),
      skinItem('bizon-osiris-349', 'restricted'),
      skinItem('scar20-enforcer-954', 'restricted'),
      skinItem('elite-flora-carnivora-1156', 'restricted'),
      skinItem('negev-dev-texture-1043', 'restricted'),
      skinItem('sawedoff-apocalypto-953', 'restricted'),
      skinItem('g3sg1-scavenger-806', 'restricted'),
      skinItem('g3sg1-high-seas-712', 'restricted'),
      skinItem('cz75a-tacticat-687', 'restricted'),
      // Mil-Spec / 军规级 (7 — official CS2 Mil-Spec / base tier) — 79.92%
      skinItem('mag7-foresight-1132', 'milspec'),
      skinItem('mag7-navy-sheen-822', 'milspec'),
      skinItem('sawedoff-spirit-board-1140', 'milspec'),
      skinItem('bizon-night-riot-692', 'milspec'),
      skinItem('scar20-fragments-1226', 'milspec'),
      skinItem('ump45-oscillator-1049', 'milspec'),
      skinItem('negev-drop-me-1152', 'milspec'),
    ]),
  }),
]);

const CASE_BY_ID = new Map(CASES.map((c) => [c.id, c]));

// Reverse indexes: primary case source for each case-exclusive gun skin & each non-default glove
const SKIN_CASE_MAP = new Map();
const GLOVE_CASE_MAP = new Map();

for (const c of CASES) {
  for (const item of c.items) {
    if (item.kind === 'skin' && item.rarity !== 'exceedingly_rare') {
      if (!SKIN_CASE_MAP.has(item.id)) {
        SKIN_CASE_MAP.set(item.id, Object.freeze({ caseId: c.id, caseName: c.name, rarity: item.rarity }));
      }
    } else if (item.kind === 'glove') {
      const prev = GLOVE_CASE_MAP.get(item.id);
      if (!prev) {
        GLOVE_CASE_MAP.set(item.id, { caseId: c.id, caseName: c.name, caseIds: [c.id], rarity: 'exceedingly_rare' });
      } else {
        prev.caseIds.push(c.id);
      }
    }
  }
}

export function getCase(caseId) {
  return CASE_BY_ID.get(caseId) || null;
}

export function getCaseSourceForSkin(skinId) {
  return SKIN_CASE_MAP.get(skinId) || null;
}

export function getCaseSourceForGlove(gloveId) {
  if (!gloveId || gloveId === DEFAULT_GLOVE_ID) return null;
  return GLOVE_CASE_MAP.get(gloveId) || null;
}

export function isCaseExclusiveSkin(skinId) {
  return SKIN_CASE_MAP.has(skinId);
}

export function createEmptyEconomy() {
  return {
    points: 0,
    totalPointsEarned: 0,
    totalPointsSpent: 0,
    cases: {},
    totalCasesOpened: 0,
    pityRare: 0,
    pityGold: 0,
    matchesSinceDrop: 0,
    dailyDropDay: '',
    dailyDrops: 0,
    claimedLevel: 0,
    recentDrops: [],
  };
}

function clampInt(val, max = 100000000) {
  const n = Math.floor(Number(val));
  return Number.isFinite(n) && n > 0 ? Math.min(max, n) : 0;
}

export function normalizeEconomy(raw) {
  const base = createEmptyEconomy();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  base.points = clampInt(raw.points);
  base.totalPointsEarned = Math.max(base.points, clampInt(raw.totalPointsEarned));
  base.totalPointsSpent = clampInt(raw.totalPointsSpent);
  base.totalCasesOpened = clampInt(raw.totalCasesOpened);
  base.pityRare = clampInt(raw.pityRare, 10000);
  base.pityGold = clampInt(raw.pityGold, 10000);
  base.matchesSinceDrop = Math.min(20, clampInt(raw.matchesSinceDrop, 20));
  base.dailyDropDay = normalizeDayKey(raw.dailyDropDay);
  base.dailyDrops = base.dailyDropDay ? clampInt(raw.dailyDrops, 999) : 0;
  base.claimedLevel = Math.min(30, clampInt(raw.claimedLevel, 30));
  if (raw.cases && typeof raw.cases === 'object' && !Array.isArray(raw.cases)) {
    for (const [cid, qty] of Object.entries(raw.cases)) {
      if (CASE_BY_ID.has(cid)) {
        const clean = clampInt(qty, 9999);
        if (clean > 0) base.cases[cid] = clean;
      }
    }
  }
  if (Array.isArray(raw.recentDrops)) {
    const out = [];
    for (const d of raw.recentDrops) {
      if (!d || typeof d !== 'object') continue;
      if (!CASE_BY_ID.has(d.caseId)) continue;
      const kind = d.kind === 'glove' ? 'glove' : 'skin';
      const itemId = String(d.itemId || '').trim();
      if (kind === 'glove' ? !getGlove(itemId) : !getSkin(itemId)) continue;
      const rarity = Object.hasOwn(CASE_RARITIES, d.rarity) ? d.rarity : 'milspec';
      out.push({
        caseId: d.caseId,
        kind,
        itemId,
        rarity,
        duplicate: Boolean(d.duplicate),
        refund: clampInt(d.refund, 100000),
        at: clampInt(d.at, Number.MAX_SAFE_INTEGER),
      });
      if (out.length >= 12) break;
    }
    base.recentDrops = out;
  }
  return base;
}

export function totalOwnedCases(economy) {
  const cases = economy?.cases;
  if (!cases || typeof cases !== 'object') return 0;
  let total = 0;
  for (const qty of Object.values(cases)) total += clampInt(qty, 9999);
  return total;
}

/**
 * Level-up rewards table (Lv.1 welcome gift + Lv.2..Lv.30 level-up cases & Combat Points).
 * Deterministic so retroactive claims on existing accounts are 100% consistent.
 */
export function rewardForCareerLevel(level) {
  const lv = Math.floor(Number(level) || 0);
  if (lv < 1 || lv > 30) return null;
  if (lv === 1) {
    // New-player welcome crate so every player can experience case unboxing immediately
    return { level: 1, points: 100, cases: [{ caseId: 'case_pioneer_sport', quantity: 1 }], label: '新兵迎新补给' };
  }
  if (lv % 5 === 0) {
    const bonusCase = lv >= 15 ? 'case_legacy_master' : 'case_cyber_neon';
    return {
      level: lv,
      points: 150 + lv * 10,
      cases: [
        { caseId: 'case_legacy_master', quantity: 1 },
        { caseId: bonusCase, quantity: 1 },
      ],
      label: `Lv.${lv} 里程碑军需`,
    };
  }
  const rotation = ['case_pioneer_sport', 'case_tactical_spec', 'case_cyber_neon', 'case_legacy_master'];
  const caseId = rotation[(lv - 2) % rotation.length];
  return {
    level: lv,
    points: 80 + lv * 5,
    cases: [{ caseId, quantity: 1 }],
    label: `Lv.${lv} 升级补给`,
  };
}

/**
 * Grant any unclaimed level rewards from (claimedLevel + 1 .. currentLevel) into `economy`.
 * Mutates `economy` in place and returns a summary of granted cases & points.
 */
export function grantPendingLevelRewards(economy, currentLevel) {
  const target = Math.min(30, Math.max(1, Math.floor(Number(currentLevel) || 1)));
  const start = Math.max(0, Math.floor(Number(economy.claimedLevel) || 0));
  const summary = { fromLevel: start, toLevel: Math.max(start, target), levelsGranted: [], points: 0, cases: [] };
  if (target <= start) return summary;

  for (let lv = start + 1; lv <= target; lv++) {
    const r = rewardForCareerLevel(lv);
    if (!r) continue;
    summary.levelsGranted.push(lv);
    summary.points += r.points;
    economy.points += r.points;
    economy.totalPointsEarned += r.points;
    for (const c of r.cases) {
      economy.cases[c.caseId] = Math.min(9999, (economy.cases[c.caseId] || 0) + c.quantity);
      summary.cases.push({ caseId: c.caseId, quantity: c.quantity, level: lv });
    }
  }
  economy.claimedLevel = target;
  return summary;
}

/** Pick a random case ID weighted by `dropWeight` for post-match drops. */
export function pickMatchDropCase(rng = Math.random) {
  const totalWeight = CASES.reduce((sum, c) => sum + c.dropWeight, 0);
  let r = rng() * totalWeight;
  for (const c of CASES) {
    r -= c.dropWeight;
    if (r <= 0) return c;
  }
  return CASES[0];
}

/** Return current Beijing-day post-match case drop quota status (online + offline shared). */
export function getDailyDropStatus(economy, now = Date.now()) {
  const day = getBeijingDayKey(now);
  const cap = ECONOMY_RATES.dailyMatchDropCap;
  const savedDay = normalizeDayKey(economy?.dailyDropDay);
  const rawCount = savedDay && savedDay >= day ? clampInt(economy?.dailyDrops, 999) : 0;
  const count = Math.min(cap, rawCount);
  return {
    day,
    count,
    cap,
    remaining: Math.max(0, cap - count),
    reachedCap: rawCount >= cap,
  };
}

/**
 * Apply post-match Combat Points & case drop roll into `economy`.
 * Guarantees a case drop after `matchDropPityMatches` consecutive dry matches,
 * subject to a shared daily cap (`dailyMatchDropCap`, resetting at Beijing 00:00).
 * Level-up grants, points shop purchases, and mailbox gifts are unaffected by this cap.
 */
export function rollMatchDropRewards(economy, { won = false, rng = Math.random, now = Date.now() } = {}) {
  const points = ECONOMY_RATES.matchBasePoints + (won ? ECONOMY_RATES.matchWinBonusPoints : 0);
  economy.points += points;
  economy.totalPointsEarned += points;

  const day = getBeijingDayKey(now);
  const cap = ECONOMY_RATES.dailyMatchDropCap;
  const savedDay = normalizeDayKey(economy.dailyDropDay);
  if (!savedDay || day > savedDay) {
    economy.dailyDropDay = day;
    economy.dailyDrops = 0;
  } else {
    economy.dailyDropDay = savedDay;
    economy.dailyDrops = clampInt(economy.dailyDrops, 999);
  }

  if (economy.dailyDrops >= cap) {
    return {
      points,
      droppedCaseId: null,
      droppedCaseName: null,
      guaranteed: false,
      dailyCapReached: true,
      dailyDrops: Math.min(cap, economy.dailyDrops),
      dailyDropCap: cap,
      dailyDropDay: economy.dailyDropDay,
      nextMatchGuaranteed: false,
    };
  }

  const chance = won ? ECONOMY_RATES.matchDropWinChance : ECONOMY_RATES.matchDropBaseChance;
  const guaranteed = (economy.matchesSinceDrop || 0) + 1 >= ECONOMY_RATES.matchDropPityMatches;
  const dropped = guaranteed || rng() < chance;
  let droppedCase = null;
  if (dropped) {
    droppedCase = pickMatchDropCase(rng);
    economy.cases[droppedCase.id] = Math.min(9999, (economy.cases[droppedCase.id] || 0) + 1);
    economy.matchesSinceDrop = 0;
    economy.dailyDrops = Math.min(999, economy.dailyDrops + 1);
  } else {
    economy.matchesSinceDrop = (economy.matchesSinceDrop || 0) + 1;
  }
  const cappedNow = economy.dailyDrops >= cap;
  return {
    points,
    droppedCaseId: droppedCase?.id || null,
    droppedCaseName: droppedCase?.name || null,
    guaranteed,
    dailyCapReached: false,
    dailyDrops: Math.min(cap, economy.dailyDrops),
    dailyDropCap: cap,
    dailyDropDay: economy.dailyDropDay,
    nextMatchGuaranteed: !dropped && !cappedNow && ((economy.matchesSinceDrop || 0) + 1 >= ECONOMY_RATES.matchDropPityMatches),
  };
}

/** Return exact CS2 official rarity weights for a case (independent roll, no pity distortion). */
export function effectiveCaseWeights(caseDef) {
  const base = caseDef?.weights || CS2_OFFICIAL_WEIGHTS;
  return {
    milspec: base.milspec,
    restricted: base.restricted,
    classified: base.classified,
    covert: base.covert,
    exceedingly_rare: base.exceedingly_rare,
  };
}

/** Pick one rarity tier using effective weights. */
function rollRarity(weights, rng) {
  const order = ['exceedingly_rare', 'covert', 'classified', 'restricted', 'milspec'];
  const total = order.reduce((s, k) => s + (weights[k] || 0), 0);
  let r = rng() * total;
  for (const k of order) {
    const w = weights[k] || 0;
    if (w <= 0) continue;
    r -= w;
    if (r <= 0) return k;
  }
  return 'milspec';
}

/** Resolve display details for a case item (skin, knife, or glove). */
export function describeCaseItem(entry) {
  if (!entry) return null;
  const rarityInfo = CASE_RARITIES[entry.rarity] || CASE_RARITIES.milspec;
  if (entry.kind === 'glove') {
    const glove = getGlove(entry.id);
    return {
      kind: 'glove',
      id: entry.id,
      rarity: entry.rarity,
      rarityInfo,
      title: glove?.shortName || entry.id,
      fullTitle: glove?.name || entry.id,
      subtitle: '★ 珍藏手套',
      preview: glove?.preview || '',
      weapon: 'gloves',
    };
  }
  const skin = getSkin(entry.id);
  const isKnife = skin?.weapon === 'knife';
  const weaponName = isKnife ? '★ 稀世匕首' : (getWeapon(skin?.weapon)?.name || skin?.weapon || '');
  return {
    kind: 'skin',
    id: entry.id,
    rarity: entry.rarity,
    rarityInfo,
    title: skin?.name?.replace(' · 原厂涂装', '') || entry.id,
    fullTitle: skin ? `${isKnife ? '★ ' : `${weaponName} | `}${skin.name.replace(' · 原厂涂装', '')}` : entry.id,
    subtitle: weaponName,
    preview: skin?.preview || '',
    weapon: skin?.weapon || '',
  };
}

/**
 * Roll a single item from `caseId` given owned lookup functions.
 * Does NOT mutate progress directly — returns full roll outcome & next pity counters
 * so callers (ToyProgressStore / tests) apply it atomically.
 */
export function rollCaseOutcome(caseId, {
  pityRare = 0,
  pityGold = 0,
  isOwned = () => false,
  rng = Math.random,
} = {}) {
  const caseDef = getCase(caseId);
  if (!caseDef) return null;

  const weights = effectiveCaseWeights(caseDef, { pityRare, pityGold });
  const rarity = rollRarity(weights, rng);
  const pool = caseDef.items.filter((it) => it.rarity === rarity);
  const fallbackPool = pool.length ? pool : caseDef.items;

  // Smart duplicate protection on Gold ★: pick unowned gold first if any remain in this case!
  let candidates = fallbackPool;
  if (rarity === 'exceedingly_rare') {
    const unownedGold = fallbackPool.filter((it) => !isOwned(it));
    if (unownedGold.length > 0) candidates = unownedGold;
  }

  const chosen = candidates[Math.min(candidates.length - 1, Math.floor(rng() * candidates.length))];
  const duplicate = Boolean(isOwned(chosen));
  const rarityInfo = CASE_RARITIES[chosen.rarity] || CASE_RARITIES.milspec;
  const refundPoints = duplicate ? rarityInfo.refundPoints : 0;

  const nextPityGold = chosen.rarity === 'exceedingly_rare' ? 0 : clampInt(pityGold + 1, 10000);
  const hitRareOrBetter = rarityInfo.order >= CASE_RARITIES.classified.order;
  const nextPityRare = hitRareOrBetter ? 0 : clampInt(pityRare + 1, 10000);

  return {
    caseId: caseDef.id,
    caseName: caseDef.name,
    item: chosen,
    details: describeCaseItem(chosen),
    rarity: chosen.rarity,
    rarityInfo,
    duplicate,
    refundPoints,
    pityTriggered: null,
    nextPityRare,
    nextPityGold,
  };
}

export const MAX_BATCH_OPEN_COUNT = 20;

/** List all weapon case crate icon asset paths for Toy & CDN bundling. */
export function listCaseIconAssets() {
  return CASES.map((c) => c.icon).filter(Boolean);
}

/**
 * Authentic CS2 roulette deceleration curve (calibrated to open-source CS2
 * simulator `cubic-bezier(0, 0.11, 0.33, 1)` over 6.0s with a crisp 0.16s launch):
 * - Precomputed 2048-step LUT integral of a smooth-launch polynomial-viscous profile:
 *       v(t) = (1 - exp(-t / 0.048)) * (0.60 * exp(-2.0 * t) + 0.40) * (1 - t)^1.45
 * - Properties:
 *   - f(0) = 0, f(1) = 1, strictly monotonic increasing, v(0) = v(1) = 0
 *   - Fast exhilarating initial spin (~68% distance in first 2.1s, ~84% at 3.0s)
 *   - Authentic CS2 slow-crawl suspense tail across the final 3 seconds: final 8 ticks
 *     widen smoothly (+0.17s -> +0.18s -> +0.21s -> +0.24s -> +0.28s -> +0.35s -> +0.49s
 *     -> ~1.57s gentle glide onto the winning card with edge near-miss tension).
 */
const ROULETTE_LUT_STEPS = 2048;
const ROULETTE_LAUNCH_TAU = 0.048;
const ROULETTE_FAST_DECAY = 2.0;
const ROULETTE_TAIL_WEIGHT = 0.40;
const ROULETTE_STOP_POWER = 1.45;

function rawRouletteVelocity(t) {
  if (t <= 0 || t >= 1) return 0;
  const launch = 1 - Math.exp(-t / ROULETTE_LAUNCH_TAU);
  const viscous = (1 - ROULETTE_TAIL_WEIGHT) * Math.exp(-ROULETTE_FAST_DECAY * t) + ROULETTE_TAIL_WEIGHT;
  const stop = (1 - t) ** ROULETTE_STOP_POWER;
  return launch * viscous * stop;
}

const { lut: ROULETTE_LUT, area: ROULETTE_AREA } = (() => {
  const arr = new Float64Array(ROULETTE_LUT_STEPS + 1);
  const dt = 1 / ROULETTE_LUT_STEPS;
  let acc = 0;
  for (let i = 0; i < ROULETTE_LUT_STEPS; i++) {
    const mid = (i + 0.5) * dt;
    acc += rawRouletteVelocity(mid) * dt;
    arr[i + 1] = acc;
  }
  const total = acc || 1;
  for (let i = 0; i <= ROULETTE_LUT_STEPS; i++) arr[i] /= total;
  arr[0] = 0;
  arr[ROULETTE_LUT_STEPS] = 1;
  return { lut: arr, area: total };
})();

export function cs2RouletteProgress(t) {
  if (!Number.isFinite(t) || t <= 0) return 0;
  if (t >= 1) return 1;
  const scaled = t * ROULETTE_LUT_STEPS;
  const idx = Math.floor(scaled);
  if (idx >= ROULETTE_LUT_STEPS) return 1;
  const frac = scaled - idx;
  return ROULETTE_LUT[idx] + (ROULETTE_LUT[idx + 1] - ROULETTE_LUT[idx]) * frac;
}

export function cs2RouletteVelocity(t) {
  if (!Number.isFinite(t) || t <= 0 || t >= 1) return 0;
  return rawRouletteVelocity(t) / ROULETTE_AREA;
}

/**
 * Build a horizontal CS2 roulette strip with the winning item placed at `winIndex`,
 * filled with visually exciting weighted decoys (including occasional classic near-miss golds!).
 */
export function buildRouletteStrip(caseId, winnerEntry, {
  length = 48,
  winIndex = 36,
  rng = Math.random,
} = {}) {
  const caseDef = getCase(caseId);
  if (!caseDef) return [];
  const visualWeights = caseDef.weights || CS2_OFFICIAL_WEIGHTS;
  const strip = [];
  for (let i = 0; i < length; i++) {
    if (i === winIndex) {
      strip.push({ ...winnerEntry, isWinner: true });
      continue;
    }
    const r = rollRarity(visualWeights, rng);
    const pool = caseDef.items.filter((it) => it.rarity === r);
    const chosen = pool[Math.floor(rng() * pool.length)] || caseDef.items[0];
    strip.push({ ...chosen, isWinner: false });
  }
  // Authentic CS2 visual near-miss tease on adjacent decoy slot ONLY (never alters real winner!)
  if (winnerEntry?.rarity !== 'exceedingly_rare' && winIndex >= 2 && winIndex + 2 < length) {
    const teaseRoll = rng();
    if (teaseRoll < 0.16) {
      const teaseTier = teaseRoll < 0.065 ? 'exceedingly_rare' : 'covert';
      const teasePool = caseDef.items.filter((it) => it.rarity === teaseTier);
      if (teasePool.length > 0) {
        const teaseIdx = rng() < 0.5 ? winIndex - 1 : winIndex + 1;
        const picked = teasePool[Math.floor(rng() * teasePool.length)];
        strip[teaseIdx] = { ...picked, isWinner: false };
      }
    }
  }
  return strip;
}

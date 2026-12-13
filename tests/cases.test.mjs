import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKINS, getSkin } from '../shared/skins.js';
import { GLOVES, DEFAULT_GLOVE_ID, getGlove } from '../shared/gloves.js';
import {
  CASES,
  CASE_RARITIES,
  CS2_OFFICIAL_WEIGHTS,
  ECONOMY_RATES,
  MAX_BATCH_OPEN_COUNT,
  getCase,
  getCaseSourceForSkin,
  getCaseSourceForGlove,
  effectiveCaseWeights,
  listCaseIconAssets,
  grantPendingLevelRewards,
  getBeijingDayKey,
  getDailyDropStatus,
  rollMatchDropRewards,
  rollCaseOutcome,
  buildRouletteStrip,
  cs2RouletteProgress,
  cs2RouletteVelocity,
  totalOwnedCases,
} from '../shared/cases.js';
import {
  STARTER_SKIN_SET,
  TOY_FOLLOW_SKIN_IDS,
  TOY_TRIPLE_SKIN_IDS,
  createEmptyProgress,
  mergeProgress,
  isSkinUnlocked,
  isGloveUnlocked,
  enforceUnlockedGlove,
  getSkinUnlockRequirement,
  getGloveUnlockRequirement,
} from '../shared/progression.js';
import { encodeToyCloudSnapshot, decodeToyCloudSnapshot, validateToyCloudEntries, measureToyCloudUsage } from '../shared/toy-cloud-codec.js';
import { applyRewardsToProgress } from '../shared/rewards.js';
import { ToyIdentity } from '../scripts/maps/mode-ui/toy-identity.js';
import { ToyProgressStore } from '../client/toy-cloud-progress.js';
import { createPreferenceStore } from '../client/persistence.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('all 4 themed cases contain only valid skins/gloves and cover all 109 unassigned gun skins + 7 CS2 gloves without touching growth/social locks', () => {
  assert.equal(CASES.length, 4);
  const seenNonGoldSkins = new Set();
  const seenGloves = new Set();

  for (const c of CASES) {
    assert.ok(c.price > 0);
    assert.ok(c.items.length >= 25);
    const weightSum = Object.values(c.weights).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(weightSum - 100) < 0.01, `weights for ${c.id} must sum to 100, got ${weightSum}`);

    for (const item of c.items) {
      assert.ok(Object.hasOwn(CASE_RARITIES, item.rarity), `invalid rarity ${item.rarity}`);
      if (item.kind === 'glove') {
        const g = getGlove(item.id);
        assert.ok(g && !g.builtin, `case glove ${item.id} must be a non-builtin CS2 glove`);
        assert.equal(item.rarity, 'exceedingly_rare');
        seenGloves.add(item.id);
      } else {
        const s = getSkin(item.id);
        assert.ok(s, `unknown skin ${item.id} in ${c.id}`);
        assert.equal(STARTER_SKIN_SET.has(item.id), false, `starter skin ${item.id} cannot be in case`);
        assert.equal(TOY_FOLLOW_SKIN_IDS.includes(item.id), false, `follow skin ${item.id} cannot be in case`);
        assert.equal(TOY_TRIPLE_SKIN_IDS.includes(item.id), false, `triple skin ${item.id} cannot be in case`);
        if (item.rarity !== 'exceedingly_rare') {
          assert.equal(seenNonGoldSkins.has(item.id), false, `duplicate gun skin ${item.id} across cases`);
          seenNonGoldSkins.add(item.id);
        }
      }
    }
  }

  // Every single one of the 109 unassigned skins is in a case and mapped as type: 'case'
  assert.equal(seenNonGoldSkins.size, 109);
  let caseSkinCount = 0;
  let growthSkinCount = 0;
  for (const s of SKINS) {
    const req = getSkinUnlockRequirement(s.id);
    if (req.type === 'case') {
      caseSkinCount++;
      assert.ok(getCaseSourceForSkin(s.id), `case skin ${s.id} must have a case source`);
    } else if (req.type === 'growth') {
      growthSkinCount++;
    }
  }
  assert.equal(caseSkinCount, 109);
  assert.equal(growthSkinCount, 51, 'all 51 explicit growth milestones (32 guns + 19 knives) must remain intact');

  // All 7 non-builtin CS2 gloves are case-exclusive golds; starter Hedge Maze stays free
  assert.equal(seenGloves.size, 7);
  for (const g of GLOVES) {
    const req = getGloveUnlockRequirement(g.id);
    if (g.id === DEFAULT_GLOVE_ID) {
      assert.equal(req.type, 'starter');
    } else {
      assert.equal(req.type, 'case');
      assert.ok(getCaseSourceForGlove(g.id));
    }
  }
});

test('all 4 cases use official CS2 probabilities (79.92/15.98/3.20/0.64/0.26), independent rolls with no pity distortion, authentic CS2 skin rarities, and duplicate refunds', () => {
  // 1. Official Valve / Perfect World CS2 probabilities on every case
  for (const c of CASES) {
    assert.deepEqual(c.weights, CS2_OFFICIAL_WEIGHTS);
    assert.deepEqual(effectiveCaseWeights(c, { pityRare: 99, pityGold: 99 }), CS2_OFFICIAL_WEIGHTS);
    const tierCounts = { exceedingly_rare: 0, covert: 0, classified: 0, restricted: 0, milspec: 0 };
    for (const item of c.items) tierCounts[item.rarity]++;
    assert.ok(tierCounts.exceedingly_rare >= 4, `${c.id} should have >=4 gold items`);
    assert.equal(tierCounts.covert, 3, `${c.id} should have 3 official Covert skins`);
    assert.ok(tierCounts.classified >= 8 && tierCounts.classified <= 9, `${c.id} classified count`);
    assert.ok(tierCounts.restricted >= 8 && tierCounts.restricted <= 9, `${c.id} restricted count`);
    assert.ok(tierCounts.milspec >= 7 && tierCounts.milspec <= 8, `${c.id} milspec count`);
  }

  // 2. Spot-check previously mismatched skins now match exact official Valve CS2 rarity
  assert.equal(getCaseSourceForSkin('aug-chameleon-280')?.rarity, 'covert');
  assert.equal(getCaseSourceForSkin('p250-see-ya-later')?.rarity, 'covert');
  assert.equal(getCaseSourceForSkin('sawedoff-the-kraken')?.rarity, 'covert');
  assert.equal(getCaseSourceForSkin('bizon-judgement-of-anubis')?.rarity, 'covert');
  assert.equal(getCaseSourceForSkin('cz75a-xiangliu')?.rarity, 'classified');
  assert.equal(getCaseSourceForSkin('p90-emerald-dragon')?.rarity, 'classified');
  assert.equal(getCaseSourceForSkin('sg553-integrale')?.rarity, 'classified');
  assert.equal(getCaseSourceForSkin('aug-stymphalian-690')?.rarity, 'classified');
  assert.equal(getCaseSourceForSkin('p250-franklin-295')?.rarity, 'classified');
  assert.equal(getCaseSourceForSkin('ssg08-fever-dream-956')?.rarity, 'restricted');
  assert.equal(getCaseSourceForSkin('revolver-reboot')?.rarity, 'restricted');
  assert.equal(getCaseSourceForSkin('tec9-isaac-303')?.rarity, 'milspec');
  assert.equal(getCaseSourceForSkin('mp5sd-necro-jr-1137')?.rarity, 'milspec');

  // 3. Independent rolls: even after 99 consecutive non-gold opens, worst-tail rng still rolls Mil-Spec (no fake pity)
  const independentRoll = rollCaseOutcome('case_pioneer_sport', {
    pityRare: 99,
    pityGold: 99,
    isOwned: () => false,
    rng: () => 0.9999,
  });
  assert.equal(independentRoll.rarity, 'milspec');
  assert.equal(independentRoll.pityTriggered, null);

  // 4. Rolling within Gold ★ bracket (rng < 0.0026) yields Gold ★ and prefers unowned gold inside the case
  const ownedGolds = new Set(['sporty-pandora', 'sporty-vice', 'sporty-superconductor']);
  const goldHit = rollCaseOutcome('case_pioneer_sport', {
    isOwned: (entry) => entry.kind === 'glove' && ownedGolds.has(entry.id),
    rng: () => 0.001, // 0.1% < 0.26% gold threshold
  });
  assert.equal(goldHit.rarity, 'exceedingly_rare');
  assert.equal(goldHit.pityTriggered, null);
  assert.equal(goldHit.item.kind, 'glove');
  assert.equal(goldHit.item.id, 'slick-king-snake', 'must pick the only remaining unowned gold glove');
  assert.equal(goldHit.duplicate, false);
  assert.equal(goldHit.refundPoints, 0);

  // 5. Monte Carlo verification (50,000 deterministic PRNG rolls) converges to official CS2 drop rates
  let seed = 0x12345678;
  const prng = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const N = 50000;
  const hist = { milspec: 0, restricted: 0, classified: 0, covert: 0, exceedingly_rare: 0 };
  for (let i = 0; i < N; i++) {
    const out = rollCaseOutcome('case_pioneer_sport', { rng: prng });
    hist[out.rarity]++;
  }
  const pct = (k) => (hist[k] / N) * 100;
  assert.ok(Math.abs(pct('milspec') - 79.92) < 0.8, `milspec ${pct('milspec').toFixed(2)}%`);
  assert.ok(Math.abs(pct('restricted') - 15.98) < 0.7, `restricted ${pct('restricted').toFixed(2)}%`);
  assert.ok(Math.abs(pct('classified') - 3.20) < 0.4, `classified ${pct('classified').toFixed(2)}%`);
  assert.ok(Math.abs(pct('covert') - 0.64) < 0.2, `covert ${pct('covert').toFixed(2)}%`);
  assert.ok(Math.abs(pct('exceedingly_rare') - 0.26) < 0.12, `gold ${pct('exceedingly_rare').toFixed(2)}%`);

  // 6. Duplicate pull refunds full rarity points
  const dupHit = rollCaseOutcome('case_pioneer_sport', {
    isOwned: () => true,
    rng: () => 0.9,
  });
  assert.equal(dupHit.duplicate, true);
  assert.equal(dupHit.refundPoints, CASE_RARITIES[dupHit.rarity].refundPoints);
  assert.ok(dupHit.refundPoints >= 45);

  // 7. Roulette strip places exact winner at winIndex
  const strip = buildRouletteStrip('case_pioneer_sport', goldHit.item, { length: 56, winIndex: 44, rng: () => 0.5 });
  assert.equal(strip.length, 56);
  assert.equal(strip[44].isWinner, true);
  assert.equal(strip[44].id, goldHit.item.id);
});

test('level-up grants, post-match drops (with dry-streak guarantee), points shop, and ToyProgressStore unboxing work end-to-end', () => {
  const raw = memoryStorage();
  const prefs = createPreferenceStore(raw);
  const identity = new ToyIdentity({
    storage: raw,
    window: { location: { href: 'http://127.0.0.1:4182/index.html' } },
    document: {},
  });
  const store = new ToyProgressStore({ identity, storage: prefs, now: () => 1796560000000 });

  // New player automatically receives Lv.1 welcome crate (1x Pioneer Sport Case + 100 CP)
  assert.equal(store.economy.claimedLevel, 1);
  assert.equal(store.economy.points, 100);
  assert.equal(store.economy.cases.case_pioneer_sport, 1);
  assert.equal(store.totalCases, 1);

  // Starter glove is unlocked; non-starter gloves remain locked until unboxed
  assert.equal(isGloveUnlocked(DEFAULT_GLOVE_ID, store.progress), true);
  assert.equal(isGloveUnlocked('sporty-pandora', store.progress), false);
  assert.equal(enforceUnlockedGlove('sporty-pandora', store.progress), DEFAULT_GLOVE_ID);

  // Open the free welcome crate (keyless!)
  const open1 = store.openCase('case_pioneer_sport', { rng: () => 0.0001 });
  assert.equal(open1.ok, true);
  assert.equal(open1.boughtWithPoints, false);
  assert.equal(open1.outcome.rarity, 'exceedingly_rare');
  assert.equal(open1.outcome.item.kind, 'glove');
  assert.equal(isGloveUnlocked(open1.outcome.item.id, store.progress), true);
  assert.equal(enforceUnlockedGlove(open1.outcome.item.id, store.progress), open1.outcome.item.id);
  assert.equal(store.totalCases, 0);
  assert.equal(store.economy.totalCasesOpened, 1);

  // Combat kills & rounds earn Combat Points and trigger Lv.2 level-up case grant!
  for (let i = 0; i < 22; i++) store.recordKill({ weapon: 'ak47', headshot: i < 5 });
  // 22*25 + 5*15 = 625 XP >= 600 => Lv.2 reached!
  assert.equal(store.career.level, 2);
  assert.equal(store.economy.claimedLevel, 2);
  assert.ok(store.totalCases >= 1, 'reaching Lv.2 must grant a free weapon case');
  assert.ok(store.economy.points >= 100 + 22 * ECONOMY_RATES.killPoints + 5 * ECONOMY_RATES.headshotBonusPoints + 90);

  // Post-match dry-streak guarantee: even with rng()=0.999, 2nd match ALWAYS drops a case!
  const beforeCases = store.totalCases;
  const m1 = store.recordMatchComplete({ won: false, rng: () => 0.999 });
  assert.equal(m1.matchDrop.droppedCaseId, null);
  const m2 = store.recordMatchComplete({ won: false, rng: () => 0.999 });
  assert.ok(m2.matchDrop.droppedCaseId, '2nd consecutive dry match must guarantee a case drop');
  assert.equal(m2.matchDrop.guaranteed, true);
  assert.ok(store.totalCases >= beforeCases + 1);

  // Points shop purchase
  const beforePts = store.economy.points;
  const buyRes = store.buyCase('case_tactical_spec', 1);
  assert.equal(buyRes.ok, true);
  assert.equal(store.economy.points, beforePts - getCase('case_tactical_spec').price);
  assert.ok((store.economy.cases.case_tactical_spec || 0) >= 1);

  // Cloud codec encodes economy, gloves, and history strictly within Toy 128 x 1024 B limits
  const encoded = encodeToyCloudSnapshot({ progress: store.progress });
  assert.equal(validateToyCloudEntries(encoded), true);
  const usage = measureToyCloudUsage(encoded);
  assert.equal(usage.withinLimits, true);
  const decoded = decodeToyCloudSnapshot(encoded, store.uid);
  assert.equal(decoded.progress.economy.points, store.economy.points);
  assert.equal(decoded.progress.economy.totalCasesOpened, store.economy.totalCasesOpened);
  assert.deepEqual(decoded.progress.grantedGloves, store.progress.grantedGloves);
  assert.equal(decoded.progress.economy.recentDrops.length, 1);
});

test('mergeProgress never duplicates spent cases/points while preserving unlocked skins, gloves, and mailbox case/point rewards', () => {
  const a = createEmptyProgress('u_sync');
  grantPendingLevelRewards(a.economy, 3);
  a.updatedAt = 1000;

  const b = createEmptyProgress('u_sync');
  grantPendingLevelRewards(b.economy, 3);
  // Device B opened 1 case and unlocked a glove
  b.economy.cases.case_pioneer_sport = Math.max(0, (b.economy.cases.case_pioneer_sport || 0) - 1);
  b.economy.totalCasesOpened = 1;
  b.grantedGloves.push('sporty-vice');
  b.updatedAt = 2000;

  const merged = mergeProgress(a, b, 'u_sync');
  assert.equal(merged.economy.totalCasesOpened, 1);
  assert.equal(totalOwnedCases(merged.economy), totalOwnedCases(b.economy), 'spent case must not resurrect on sync');
  assert.ok(merged.grantedGloves.includes('sporty-vice'));

  // Mailbox rewards support case, points, and glove grants cleanly
  const mailSummary = applyRewardsToProgress(merged, [
    { type: 'case', caseId: 'case_legacy_master', quantity: 2 },
    { type: 'points', amount: 500 },
    { type: 'glove', gloveId: 'specialist-fade' },
  ]);
  assert.equal(mailSummary.cases.length, 1);
  assert.equal(mailSummary.points, 500);
  assert.deepEqual(mailSummary.gloves, ['specialist-fade']);
  assert.equal(merged.economy.cases.case_legacy_master, 2);
  assert.ok(merged.grantedGloves.includes('specialist-fade'));
});

test('all 4 weapon cases have dedicated 3D crate icon WebP assets on disk', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const icons = listCaseIconAssets();
  assert.equal(icons.length, CASES.length);
  for (const c of CASES) {
    assert.ok(typeof c.icon === 'string' && c.icon.startsWith('assets/cases/') && c.icon.endsWith('.webp'));
    const fullPath = path.join(repoRoot, 'public', c.icon);
    assert.equal(fs.existsSync(fullPath), true, `missing crate icon asset: ${fullPath}`);
    assert.ok(fs.statSync(fullPath).size > 2000, `crate icon ${c.icon} unexpectedly small`);
  }
});

test('cs2RouletteProgress smoothly accelerates then slowly decelerates continuously to 0 on the final prize', () => {
  assert.equal(cs2RouletteProgress(0), 0);
  assert.equal(cs2RouletteProgress(1), 1);
  assert.equal(cs2RouletteVelocity(0), 0);
  assert.equal(cs2RouletteVelocity(1), 0);

  // Strictly monotonic increasing progress
  let prev = 0;
  for (let i = 1; i <= 100; i++) {
    const cur = cs2RouletteProgress(i / 100);
    assert.ok(cur > prev, `progress must strictly increase at step ${i}`);
    prev = cur;
  }

  // Smooth launch (accelerates early) and strictly decreasing velocity in long deceleration tail
  assert.ok(cs2RouletteVelocity(0.15) > cs2RouletteVelocity(0.02));
  const tailSamples = [0.35, 0.50, 0.65, 0.78, 0.88, 0.94, 0.98];
  for (let i = 1; i < tailSamples.length; i++) {
    assert.ok(
      cs2RouletteVelocity(tailSamples[i]) < cs2RouletteVelocity(tailSamples[i - 1]),
      `velocity must decrease monotonically from t=${tailSamples[i - 1]} to t=${tailSamples[i]}`,
    );
  }
  assert.ok(cs2RouletteVelocity(0.95) > 0, 'reel should still gently creep at t=0.95 rather than freezing early');
  assert.ok(1 - cs2RouletteProgress(0.75) >= 0.01, 'final 25% of duration should cover noticeable slow-crawl distance');
});

test('ToyProgressStore.openCases opens N cases atomically with hybrid owned+points funding and intra-batch duplicate refunds', () => {
  const raw = memoryStorage();
  const prefs = createPreferenceStore(raw);
  const identity = new ToyIdentity({
    storage: raw,
    window: { location: { href: 'http://127.0.0.1:4182/index.html' } },
    document: {},
  });
  const store = new ToyProgressStore({ identity, storage: prefs, now: () => 1796560000000 });
  // Seed 2 owned Pioneer cases + 1000 points
  store.buyCase('case_pioneer_sport', 1); // starts with 100 pts, fails; seed via reward
  applyRewardsToProgress(store._progress, [
    { type: 'case', caseId: 'case_pioneer_sport', quantity: 2 },
    { type: 'points', amount: 1000 },
  ]);
  // Now owns 3 Pioneer cases and 1100 points

  // Opening 5 without buyIfEmpty fails atomically with zero mutation
  const failNoBuy = store.openCases('case_pioneer_sport', 5, { buyIfEmpty: false });
  assert.equal(failNoBuy.ok, false);
  assert.equal(store.economy.cases.case_pioneer_sport, 3);
  assert.equal(store.economy.points, 1100);

  // Opening 10 with buyIfEmpty fails atomically when points (1100) < deficit 7 * 300 = 2100
  const failInsuff = store.openCases('case_pioneer_sport', 10, { buyIfEmpty: true });
  assert.equal(failInsuff.ok, false);
  assert.equal(failInsuff.reason, 'insufficient_points');
  assert.equal(store.economy.cases.case_pioneer_sport, 3);
  assert.equal(store.economy.points, 1100);

  // Hybrid open: 5 cases = 3 owned + 2 bought (600 pts), deterministic rng forces identical item -> 1 new + 4 duplicates!
  const batch = store.openCases('case_pioneer_sport', 5, { buyIfEmpty: true, rng: () => 0.9 });
  assert.equal(batch.ok, true);
  assert.equal(batch.count, 5);
  assert.equal(batch.outcomes.length, 5);
  assert.equal(batch.consumedOwned, 3);
  assert.equal(batch.boughtCount, 2);
  assert.equal(batch.cost, 600);
  assert.equal(batch.newUnlockCount, 1);
  assert.equal(batch.outcomes[0].duplicate, false);
  assert.equal(batch.outcomes[1].duplicate, true);
  assert.equal(batch.totalRefundPoints, 4 * CASE_RARITIES[batch.outcomes[0].rarity].refundPoints);
  assert.equal(store.economy.cases.case_pioneer_sport || 0, 0);
  assert.equal(store.economy.totalCasesOpened, 5);
  assert.equal(store.economy.points, 1100 - 600 + batch.totalRefundPoints);
  assert.equal(store.economy.recentDrops.length, 5);
  assert.ok(MAX_BATCH_OPEN_COUNT >= 10);
});

test('daily post-match case drop cap enforces 10/day (Beijing 00:00 reset), preserves Combat Points/pity/other sources, and syncs monotonically', () => {
  assert.equal(ECONOMY_RATES.dailyMatchDropCap, 10);
  const beforeMidnight = Date.UTC(2026, 11, 9, 15, 59, 59); // 2026-12-09 23:59:59 UTC+8
  const afterMidnight = Date.UTC(2026, 11, 9, 16, 0, 1);    // 2026-12-10 00:00:01 UTC+8
  assert.equal(getBeijingDayKey(beforeMidnight), '2026-12-09');
  assert.equal(getBeijingDayKey(afterMidnight), '2026-12-10');

  let clock = beforeMidnight - 60_000;
  const raw = memoryStorage();
  const prefs = createPreferenceStore(raw);
  const identity = new ToyIdentity({
    storage: raw,
    window: { location: { href: 'http://127.0.0.1:4182/index.html' } },
    document: {},
  });
  const store = new ToyProgressStore({ identity, storage: prefs, now: () => clock });
  const initialCases = store.totalCases;
  assert.deepEqual(store.dailyDropStatus, {
    day: '2026-12-09',
    count: 0,
    cap: 10,
    remaining: 10,
    reachedCap: false,
  });

  // First 9 drops succeed
  for (let i = 1; i <= 9; i++) {
    const res = store.recordMatchComplete({ won: true, rng: () => 0.01 });
    assert.ok(res.matchDrop.droppedCaseId, `drop #${i} should succeed`);
    assert.equal(res.matchDrop.dailyCapReached, false);
    assert.equal(res.matchDrop.dailyDrops, i);
    assert.equal(res.matchDrop.dailyDropCap, 10);
  }

  // Dry match does not count toward dailyDrops, sets matchesSinceDrop = 1
  const dryRes = store.recordMatchComplete({ won: false, rng: () => 0.999 });
  assert.equal(dryRes.matchDrop.droppedCaseId, null);
  assert.equal(dryRes.matchDrop.dailyCapReached, false);
  assert.equal(dryRes.matchDrop.dailyDrops, 9);
  assert.equal(dryRes.matchDrop.nextMatchGuaranteed, true);
  assert.equal(store.economy.matchesSinceDrop, 1);

  // 10th drop succeeds (guaranteed by dry streak!) and reaches 10/10
  const tenth = store.recordMatchComplete({ won: false, rng: () => 0.999 });
  assert.ok(tenth.matchDrop.droppedCaseId);
  assert.equal(tenth.matchDrop.guaranteed, true);
  assert.equal(tenth.matchDrop.dailyCapReached, false);
  assert.equal(tenth.matchDrop.dailyDrops, 10);
  // Note: 11 completed matches also earned career XP & level-up cases (which are unaffected by the daily cap!)
  assert.ok(store.totalCases >= initialCases + 10);
  assert.equal(store.dailyDropStatus.reachedCap, true);
  assert.equal(store.dailyDropStatus.remaining, 0);

  // 11th match at 23:59:59 Beijing time: capped (no case drop), Combat Points still granted, matchesSinceDrop preserved!
  clock = beforeMidnight;
  store._progress.economy.matchesSinceDrop = 1;
  const ptsBeforeCap = store.economy.points;
  const casesBeforeEleventh = store.totalCases;
  const lvBeforeEleventh = store.economy.claimedLevel;
  const eleventh = store.recordMatchComplete({ won: true, rng: () => 0.0 });
  const lvCasesOnEleventh = (eleventh.levelRewards?.cases || []).reduce((s, c) => s + (c.quantity || 1), 0);
  const lvPtsOnEleventh = eleventh.levelRewards?.points || 0;
  assert.equal(eleventh.matchDrop.droppedCaseId, null);
  assert.equal(eleventh.matchDrop.dailyCapReached, true);
  assert.equal(eleventh.matchDrop.dailyDrops, 10);
  assert.equal(eleventh.matchDrop.dailyDropCap, 10);
  assert.equal(eleventh.matchDrop.points, ECONOMY_RATES.matchBasePoints + ECONOMY_RATES.matchWinBonusPoints);
  assert.equal(store.economy.points, ptsBeforeCap + eleventh.matchDrop.points + lvPtsOnEleventh);
  assert.equal(store.totalCases, casesBeforeEleventh + lvCasesOnEleventh, 'capped match must not drop a post-match case');
  assert.equal(store.economy.matchesSinceDrop, 1, 'dry streak must be preserved while capped');

  // Level-up grants, points shop purchases, and mailbox case gifts are NOT blocked by the daily match drop cap!
  const beforeOtherSources = store.totalCases;
  const shopBuy = store.buyCase('case_pioneer_sport', 1);
  assert.equal(shopBuy.ok, true);
  assert.equal(store.totalCases, beforeOtherSources + 1);
  applyRewardsToProgress(store._progress, [{ type: 'case', caseId: 'case_cyber_neon', quantity: 2 }]);
  assert.equal(store.totalCases, beforeOtherSources + 3);
  const nextLv = Math.min(30, Math.max(lvBeforeEleventh, store.economy.claimedLevel) + 1);
  const lvGrant = grantPendingLevelRewards(store._progress.economy, nextLv);
  const lvGrantCases = lvGrant.cases.reduce((s, c) => s + c.quantity, 0);
  assert.ok(lvGrantCases >= 1);
  assert.equal(store.totalCases, beforeOtherSources + 3 + lvGrantCases);
  assert.equal(store.dailyDropStatus.count, 10);

  // Cloud codec v2 preserves dailyDropDay & dailyDrops strictly within Toy 128 x 1024 B limits
  const encoded = encodeToyCloudSnapshot({ progress: store.progress });
  assert.equal(validateToyCloudEntries(encoded), true);
  assert.equal(measureToyCloudUsage(encoded).withinLimits, true);
  const decoded = decodeToyCloudSnapshot(encoded, store.uid);
  assert.equal(decoded.progress.economy.dailyDropDay, '2026-12-09');
  assert.equal(decoded.progress.economy.dailyDrops, 10);

  // Beijing midnight rollover (00:00:01 UTC+8): quota resets to 0/10 and next match drops again!
  clock = afterMidnight;
  assert.deepEqual(store.dailyDropStatus, {
    day: '2026-12-10',
    count: 0,
    cap: 10,
    remaining: 10,
    reachedCap: false,
  });
  const nextDayDrop = store.recordMatchComplete({ won: true, rng: () => 0.01 });
  assert.ok(nextDayDrop.matchDrop.droppedCaseId);
  assert.equal(nextDayDrop.matchDrop.dailyCapReached, false);
  assert.equal(nextDayDrop.matchDrop.dailyDropDay, '2026-12-10');
  assert.equal(nextDayDrop.matchDrop.dailyDrops, 1);

  // Backward clock skew (setting local clock back to 2026-12-09) must NOT reset 2026-12-10 progress!
  store._progress.economy.dailyDrops = 10;
  clock = beforeMidnight;
  assert.equal(getDailyDropStatus(store.economy, clock).reachedCap, true);
  const skewBlocked = store.recordMatchComplete({ won: true, rng: () => 0.0 });
  assert.equal(skewBlocked.matchDrop.droppedCaseId, null);
  assert.equal(skewBlocked.matchDrop.dailyCapReached, true);

  // Cross-device mergeProgress takes max on same day and newer day across days
  const devA = createEmptyProgress('u_cap');
  devA.economy.dailyDropDay = '2026-12-09';
  devA.economy.dailyDrops = 4;
  const devB = createEmptyProgress('u_cap');
  devB.economy.dailyDropDay = '2026-12-09';
  devB.economy.dailyDrops = 9;
  const sameDayMerged = mergeProgress(devA, devB, 'u_cap');
  assert.equal(sameDayMerged.economy.dailyDropDay, '2026-12-09');
  assert.equal(sameDayMerged.economy.dailyDrops, 9);

  const devC = createEmptyProgress('u_cap');
  devC.economy.dailyDropDay = '2026-12-10';
  devC.economy.dailyDrops = 2;
  const nextDayMerged = mergeProgress(devB, devC, 'u_cap');
  assert.equal(nextDayMerged.economy.dailyDropDay, '2026-12-10');
  assert.equal(nextDayMerged.economy.dailyDrops, 2);

  // Unspent mailbox case grants on one device survive merge even when another device earned kills (+6 pts)
  const mailDev = createEmptyProgress('u_mail');
  applyRewardsToProgress(mailDev, [{ type: 'case', caseId: 'case_legacy_master', quantity: 2 }]);
  mailDev.claimedMailIds.push('mail-case-gift');
  const killDev = createEmptyProgress('u_mail');
  killDev.kills = 1;
  killDev.economy.points = 6;
  killDev.economy.totalPointsEarned = 6;
  const mailMerged = mergeProgress(mailDev, killDev, 'u_mail');
  assert.equal(mailMerged.economy.cases.case_legacy_master, 2, 'unspent mailbox cases must survive cross-device merge');

  // Reverting back to default glove (sporty-hedge-maze) serializes cleanly in Toy Cloud settings
  const defaultGloveEncoded = encodeToyCloudSnapshot({
    progress: store.progress,
    settings: { updatedAt: 1796560000000, gloveId: DEFAULT_GLOVE_ID },
  });
  assert.equal(validateToyCloudEntries(defaultGloveEncoded), true);
  const defaultGloveDecoded = decodeToyCloudSnapshot(defaultGloveEncoded, store.uid);
  assert.equal(defaultGloveDecoded.settings.gloveId, DEFAULT_GLOVE_ID);
});

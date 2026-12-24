/**
 * Toy Cloud Storage v2 + local account-scoped progression, loadout, mailbox & settings manager.
 *
 * Strictly follows official Bilibili Toy SDK limits (https://www.bilibili.com/toy/publish/sdk):
 * - Per-user per-Toy hard limit: <= 128 keys, each key /^[a-zA-Z0-9_-]{1,128}$/ (no "__" prefix),
 *   each value <= 1024 UTF-8 bytes (total theoretical quota 128 KiB).
 * - Automatically shards progress, weapon mastery, mailbox read/claimed/granted/customItems,
 *   equipped loadout (non-starter skin diffs), and player settings/controls/touch-layout
 *   across `cs2_*` keys via `shared/toy-cloud-codec.js` so NO value ever exceeds 1024 bytes.
 * - Losslessly reads & migrates legacy v1 keys (`cs_prog_v1`, `cs_loadout_v1`).
 * - Strictly follows Content Checklist §7:
 *   - Zero per-kill network spam and zero setInterval polling
 *   - Batch delta writes ONLY at key lifecycle boundaries (round end, match end, social unlock,
 *     mail claim/read, debounced loadout/settings change, pagehide, or manual sync)
 *   - Exponential backoff on 307044 rate-limit errors with clear status feedback
 *   - Monotone merge prevents progress/mail/reward loss across devices or offline sessions
 */
import { preferences } from './persistence.js';
import { ToyIdentity, getStoredOperatorUid } from '../scripts/maps/mode-ui/toy-identity.js';
import {
  createEmptyProgress,
  normalizeProgress,
  mergeProgress,
  enforceUnlockedSkinLoadout,
  enforceUnlockedAgentLoadout,
  enforceUnlockedGlove,
  isSkinUnlocked,
  isGloveUnlocked,
  diffNewUnlocks,
  computeCareerLevel,
  countUnlockedSummary,
  hasUnclaimedSocialGifts,
} from '../shared/progression.js';
import {
  getCase,
  totalOwnedCases,
  getDailyDropStatus,
  grantPendingLevelRewards,
  rollMatchDropRewards,
  rollCaseOutcome,
  ECONOMY_RATES,
  MAX_BATCH_OPEN_COUNT,
} from '../shared/cases.js';
import { GLOVE_STORAGE_KEY } from '../shared/gloves.js';
import { applyRewardsToProgress, mailHasClaimableRewards } from '../shared/rewards.js';
import { normalizeWeaponLoadout } from '../shared/weapon-loadout.js';
import {
  LEGACY_CLOUD_KEY_PROGRESS,
  LEGACY_CLOUD_KEY_LOADOUT,
  SYNCED_SETTING_KEYS,
  encodeToyCloudSnapshot,
  decodeToyCloudSnapshot,
  validateCloudRead,
  diffToyCloudEntries,
  measureToyCloudUsage,
  readLocalSettingsSnapshot,
  applySettingsSnapshotToStorage,
} from '../shared/toy-cloud-codec.js';

export const CLOUD_KEY_PROGRESS = LEGACY_CLOUD_KEY_PROGRESS;
export const CLOUD_KEY_LOADOUT = LEGACY_CLOUD_KEY_LOADOUT;
export const CLOUD_KEY_CORE = 'cs2_core';
export const CLOUD_KEY_LOADOUT_META = 'cs2_lo_meta';

const LOCAL_PROG_PREFIX = 'cs.progression.v1.';
const LOCAL_SETTINGS_TS_KEY = 'cs.settings.updatedAt.v1';
const LOCAL_LOADOUT_TS_KEY = 'cs.loadout.updatedAt.v1';
const SKINS_STORAGE_KEY = 'dust2.skins.v1';
const AGENTS_STORAGE_KEY = 'dust2.agents.v1';
const WEAPONS_STORAGE_KEY = 'dust2.weapon-loadout.v1';
const SYNCED_SETTING_SET = new Set(SYNCED_SETTING_KEYS);

export function isToyRateLimitError(error) {
  return Boolean(error && typeof error === 'object' && (error.code === 307044 || (error.type === 'http_error' && Number(error.code) === 307044)));
}

function localProgKey(uid) {
  const clean = String(uid || 'guest').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return LOCAL_PROG_PREFIX + clean;
}

// Local gameplay previews must not run cloud hydration, level grants or writebacks.
export function readLocalCareer(uid, storage=preferences) {
  try {
    const raw=storage.readJSON(localProgKey(uid),null);
    if(raw)return normalizeProgress(raw,uid);
  }catch{}
  return createEmptyProgress(uid);
}

export function readLocalEquipment(uid=getStoredOperatorUid(), storage=preferences) {
  const progress=readLocalCareer(uid,storage);
  return {
    skins:enforceUnlockedSkinLoadout(storage.readJSON(SKINS_STORAGE_KEY,{}),progress),
    agents:enforceUnlockedAgentLoadout(storage.readJSON(AGENTS_STORAGE_KEY,{}),progress),
    glove:enforceUnlockedGlove(storage.readJSON(GLOVE_STORAGE_KEY,{})?.equipped,progress)
  };
}

function awardCombatPoints(p, headshot) {
  const pts = ECONOMY_RATES.killPoints + (headshot ? ECONOMY_RATES.headshotBonusPoints : 0);
  p.economy.points += pts;
  p.economy.totalPointsEarned += pts;
}

function awardRoundPoints(p) {
  p.economy.points += ECONOMY_RATES.roundPoints;
  p.economy.totalPointsEarned += ECONOMY_RATES.roundPoints;
}

export class ToyProgressStore extends EventTarget {
  constructor({
    identity = null,
    storage = preferences,
    now = () => Date.now(),
    baseBackoffMs = 4000,
    maxBackoffMs = 60000,
    minSyncIntervalMs = 5000,
  } = {}) {
    super();
    this.identity = identity || new ToyIdentity();
    this.storage = storage;
    this._now = now;
    this._baseBackoffMs = baseBackoffMs;
    this._maxBackoffMs = maxBackoffMs;
    this._minSyncIntervalMs = minSyncIntervalMs;

    this._accountEpoch = 0;
    this._uid = this.identity.uid || getStoredOperatorUid();
    this._progress = this._readLocalProgress(this._uid);
    this._loadoutUpdatedAt = Math.max(0, Number(this.storage?.getItem?.(LOCAL_LOADOUT_TS_KEY)) || 0);
    this._settingsUpdatedAt = Math.max(0, Number(this.storage?.getItem?.(LOCAL_SETTINGS_TS_KEY)) || 0);
    this._lastCloudSnapshot = null;
    this._seenCloudCore = false;
    this._hydratingFromCloud = false;
    this._dirty = false;
    this._mutationSeq = 0;
    this._lastFlushAt = 0;
    this._cooldownUntil = 0;
    this._consecutiveRateLimits = 0;
    this._debounceTimer = null;
    this._loadPromise = null;
    this._flushPromise = null;
    this._cloudState = {
      status: this.identity.isToy ? 'idle' : 'local',
      message: this.identity.isToy ? '等待连接 Toy 云存档' : '本地存档模式（B站 Toy 内自动开启云存档）',
      lastSyncedAt: 0,
    };
    this._initPromise = null;

    // Grant initial Lv.1 welcome case or any retroactive level-up cases cleanly on boot.
    this._syncLevelRewardsInPlace(this._progress);
    this._writeLocalProgress();

    // Immediately enforce unlocked starter loadout in local preference keys so new accounts start vanilla!
    this._enforceStoredLoadouts();

    // Automatically track setting/control/touch-layout edits written through preferences.setItem
    if (typeof this.storage?.subscribe === 'function') {
      this._unsubscribePrefs = this.storage.subscribe((key) => {
        if (this._hydratingFromCloud) return;
        if (SYNCED_SETTING_SET.has(key)) {
          this.noteSettingsChanged();
        }
      });
    }

    this.identity.addEventListener('change', () => {
      const nextUid = this.identity.uid;
      if (nextUid && nextUid !== this._uid) {
        this._switchAccount(nextUid);
      }
      if (this.identity.state.authenticated && this._cloudState.status === 'idle') {
        void this.loadFromCloud();
      }
      this.dispatchEvent(new Event('change'));
    });

    if (typeof globalThis.window?.addEventListener === 'function') {
      globalThis.window.addEventListener('pagehide', () => {
        if (this._dirty) void this.flushCloud({ force: true });
      });
    }
  }

  get uid() { return this._uid; }
  get progress() { return this._progress; }
  get economy() { return this._progress.economy; }
  get totalCases() { return totalOwnedCases(this._progress.economy); }
  get dailyDropStatus() { return getDailyDropStatus(this._progress.economy, this._now()); }
  get cloudState() { return this._cloudState; }
  get isToy() { return this.identity.isToy; }
  get career() { return computeCareerLevel(this._progress); }
  get summary() { return countUnlockedSummary(this._progress); }
  get hasUnclaimedSocialGifts() { return hasUnclaimedSocialGifts(this._progress); }
  get cooldownRemainingMs() { return Math.max(0, this._cooldownUntil - this._now()); }

  _syncLevelRewardsInPlace(progress) {
    const lv = computeCareerLevel(progress).level;
    return grantPendingLevelRewards(progress.economy, lv);
  }

  _emitWindowSync() {
    if (typeof globalThis.window?.dispatchEvent === 'function') {
      globalThis.window.dispatchEvent(new CustomEvent('cs2-progression-synced', { detail: { progress: this._progress } }));
    }
  }

  _emitSettingsSync(settings) {
    if (typeof globalThis.window?.dispatchEvent === 'function') {
      globalThis.window.dispatchEvent(new CustomEvent('cs2-settings-synced', { detail: { settings } }));
    }
  }

  _readLocalProgress(uid) {
    return readLocalCareer(uid,this.storage);
  }

  _writeLocalProgress() {
    try {
      this.storage.setItem(localProgKey(this._uid), JSON.stringify(this._progress));
    } catch {}
  }

  _switchAccount(nextUid) {
    this._accountEpoch++;
    clearTimeout(this._debounceTimer);
    this._loadPromise = this._flushPromise = this._debounceTimer = null;
    this._dirty = false;
    this._lastFlushAt = this._cooldownUntil = this._consecutiveRateLimits = 0;
    this._cloudState = { status: 'idle', message: '等待同步新账号', lastSyncedAt: 0 };
    this._uid = nextUid;
    this._lastCloudSnapshot = null;
    this._seenCloudCore = false;
    this._progress = this._readLocalProgress(nextUid);
    this._syncLevelRewardsInPlace(this._progress);
    this._writeLocalProgress();
    this._enforceStoredLoadouts();
    this.dispatchEvent(new Event('change'));
    this._emitWindowSync();
  }

  _enforceStoredLoadouts() {
    this._hydratingFromCloud = true;
    try {
      const rawSkins = this.storage.readJSON(SKINS_STORAGE_KEY, {});
      const safeSkins = enforceUnlockedSkinLoadout(rawSkins, this._progress);
      const skinsChanged = Object.keys(safeSkins).some((w) => rawSkins[w] !== safeSkins[w]) || Object.keys(rawSkins).length === 0;
      if (skinsChanged) {
        try { this.storage.setItem(SKINS_STORAGE_KEY, JSON.stringify(safeSkins)); } catch {}
      }

      const rawAgents = this.storage.readJSON(AGENTS_STORAGE_KEY, {});
      const safeAgents = enforceUnlockedAgentLoadout(rawAgents, this._progress);
      const agentsChanged = Object.keys(safeAgents).some((t) => rawAgents[t] !== safeAgents[t]) || Object.keys(rawAgents).length === 0;
      if (agentsChanged) {
        try { this.storage.setItem(AGENTS_STORAGE_KEY, JSON.stringify(safeAgents)); } catch {}
      }

      const rawGloves = this.storage.readJSON(GLOVE_STORAGE_KEY, {});
      const safeGlove = enforceUnlockedGlove(rawGloves?.equipped, this._progress);
      if (rawGloves?.equipped && rawGloves.equipped !== safeGlove) {
        try { this.storage.setItem(GLOVE_STORAGE_KEY, JSON.stringify({ equipped: safeGlove })); } catch {}
      }

      return { skins: safeSkins, agents: safeAgents, glove: safeGlove };
    } finally {
      this._hydratingFromCloud = false;
    }
  }

  getEnforcedSkinLoadout() {
    return enforceUnlockedSkinLoadout(this.storage.readJSON(SKINS_STORAGE_KEY, {}), this._progress);
  }

  getEnforcedAgentLoadout() {
    return enforceUnlockedAgentLoadout(this.storage.readJSON(AGENTS_STORAGE_KEY, {}), this._progress);
  }

  getEnforcedGloveId() {
    const raw = this.storage.readJSON(GLOVE_STORAGE_KEY, {});
    return enforceUnlockedGlove(raw?.equipped, this._progress);
  }

  /** Build the current Toy-compliant sharded cloud map (guaranteed <= 128 keys, <= 1024 B/key). */
  _buildCloudPayload() {
    const loadout = {
      skins: this.getEnforcedSkinLoadout(),
      agents: this.getEnforcedAgentLoadout(),
      weapons: normalizeWeaponLoadout(this.storage.readJSON(WEAPONS_STORAGE_KEY, {})),
      updatedAt: this._loadoutUpdatedAt || this._now(),
    };
    const settings = readLocalSettingsSnapshot(this.storage, this._settingsUpdatedAt || this._now());
    return encodeToyCloudSnapshot({
      progress: this._progress,
      loadout,
      settings,
    });
  }

  /** Inspect exact Toy Cloud Storage quota usage (keys / 128, bytes / 128 KiB, max value bytes / 1024 B). */
  getCloudUsage() {
    return measureToyCloudUsage(this._buildCloudPayload());
  }

  _setCloudState(status, message, extra = {}) {
    this._cloudState = Object.freeze({ ...this._cloudState, status, message, ...extra });
    this.dispatchEvent(new Event('change'));
  }

  async init() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      await this.identity.init();
      if (this.identity.uid && this.identity.uid !== this._uid) {
        this._switchAccount(this.identity.uid);
      }
      if (this.identity.isToy && this.identity.state.authenticated) {
        await this.loadFromCloud();
      }
      return this._progress;
    })();
    return this._initPromise;
  }

  _sameCloudAccount(epoch) {
    return epoch === this._accountEpoch && this.identity.state.authenticated && this.identity.uid === this._uid;
  }

  async loadFromCloud({ fresh = false } = {}) {
    if (!this.identity.isToy) return { status: 'local', progress: this._progress };
    const epoch = this._accountEpoch;
    if (!this._sameCloudAccount(epoch)) return { status: 'unauthorized' };
    if (this._loadPromise) {
      if (!fresh) return this._loadPromise;
      await this._loadPromise.catch(() => {});
      if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
      if (this._loadPromise) return this._loadPromise;
    }
    const run = (async () => {
      try {
        const sdk = await this.identity.ensureSdk();
        if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
        if (!sdk?.getCloudStorage) {
          this._setCloudState('unsupported', '当前容器不支持 Toy 云存档，已启用本地存档');
          return { status: 'unsupported', progress: this._progress };
        }
        this._setCloudState('syncing', '正在同步 Toy 云存档…');
        // Per official Toy SDK docs, calling getCloudStorage() with no args fetches ALL user keys in 1 request.
        const data = await sdk.getCloudStorage();
        if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
        validateCloudRead(data, this._uid);
        if (this._seenCloudCore && !data.cs2_core) throw Error('Missing cloud progress');
        this._seenCloudCore = Boolean(data.cs2_core);
        const before = this._progress;
        const decoded = decodeToyCloudSnapshot(data, this._uid);

        if (decoded.progress) {
          const ids = new Set([...this._progress.claimedVideoIds, ...decoded.progress.claimedVideoIds]);
          if (ids.size > 500) throw Error('Claim history exceeds storage budget');
          this._progress = mergeProgress(this._progress, decoded.progress, this._uid);
          const lvGrant = this._syncLevelRewardsInPlace(this._progress);
          if (lvGrant.levelsGranted.length > 0) this._dirty = true;
          this._writeLocalProgress();
        }

        this._lastCloudSnapshot = { ...data };
        if (decoded.loadout) {
          const remoteTs = Number(decoded.loadout.updatedAt) || 0;
          if (remoteTs > this._loadoutUpdatedAt || this._loadoutUpdatedAt === 0) {
            this._hydratingFromCloud = true;
            try {
              if (decoded.loadout.skins) {
                const safeSkins = enforceUnlockedSkinLoadout(decoded.loadout.skins, this._progress);
                this.storage.setItem(SKINS_STORAGE_KEY, JSON.stringify(safeSkins));
              }
              if (decoded.loadout.agents) {
                const safeAgents = enforceUnlockedAgentLoadout(decoded.loadout.agents, this._progress);
                this.storage.setItem(AGENTS_STORAGE_KEY, JSON.stringify(safeAgents));
              }
              if (decoded.loadout.weapons) {
                const safeWeapons = normalizeWeaponLoadout(decoded.loadout.weapons);
                this.storage.setItem(WEAPONS_STORAGE_KEY, JSON.stringify(safeWeapons));
              }
              this._loadoutUpdatedAt = remoteTs;
              this.storage.setItem(LOCAL_LOADOUT_TS_KEY, String(remoteTs));
            } catch {} finally {
              this._hydratingFromCloud = false;
            }
          }
        }

        let hydratedSettings = null;
        if (decoded.settings) {
          const remoteSettingsTs = Number(decoded.settings.updatedAt) || 0;
          if (remoteSettingsTs > this._settingsUpdatedAt || this._settingsUpdatedAt === 0) {
            this._hydratingFromCloud = true;
            try {
              applySettingsSnapshotToStorage(this.storage, decoded.settings);
              this._settingsUpdatedAt = remoteSettingsTs || this._now();
              this.storage.setItem(LOCAL_SETTINGS_TS_KEY, String(this._settingsUpdatedAt));
            } finally {
              this._hydratingFromCloud = false;
            }
            hydratedSettings = decoded.settings;
          }
        }

        if (decoded.hasLegacyKeys) {
          this._dirty = true;
        }

        this._enforceStoredLoadouts();
        if (hydratedSettings) this._emitSettingsSync(hydratedSettings);
        const unlocked = diffNewUnlocks(before, this._progress);
        this._setCloudState('synced', 'Toy 云存档已同步', { lastSyncedAt: this._now() });
        if (unlocked.skins.length || unlocked.agents.length || unlocked.gloves.length) {
          this.dispatchEvent(new CustomEvent('unlock', { detail: unlocked }));
        }
        this._emitWindowSync();
        return { status: 'synced', progress: this._progress, settings: decoded.settings || null };
      } catch (error) {
        if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
        this._lastCloudSnapshot = null;
        if (isToyRateLimitError(error)) {
          this._enterRateLimitBackoff();
          return { status: 'rate-limited', progress: this._progress };
        }
        this._setCloudState('error', '云存档读取失败，已使用本地存档');
        return { status: 'error', progress: this._progress };
      } finally {
        if (this._loadPromise === run) this._loadPromise = null;
      }
    })();
    this._loadPromise = run;
    return run;
  }

  _enterRateLimitBackoff() {
    const delay = Math.min(this._maxBackoffMs, this._baseBackoffMs * 2 ** this._consecutiveRateLimits);
    this._consecutiveRateLimits++;
    this._cooldownUntil = this._now() + delay;
    this._setCloudState('rate-limited', '云存档同步冷却中（307044），稍后自动重试');
    return delay;
  }

  /** Batch delta-write sharded progress + loadout + mailbox + settings to Toy Cloud Storage. */
  async flushCloud({ force = false, freshSnapshot = null } = {}) {
    if (!this.identity.isToy) {
      this._dirty = false;
      return { status: 'local' };
    }
    const epoch = this._accountEpoch;
    if (!this._sameCloudAccount(epoch)) return { status: 'unauthorized' };
    while (this._flushPromise) {
      const prior = await this._flushPromise;
      if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
      if (prior.status === 'rate-limited' || (!force && !this._dirty)) return prior;
      if (this.cooldownRemainingMs > 0) return { status: 'skipped-cooldown', retryAfterMs: this.cooldownRemainingMs };
    }
    if (!force && !this._dirty) return { status: 'skipped-clean' };
    const remaining = this.cooldownRemainingMs;
    if (remaining > 0) {
      return { status: 'skipped-cooldown', retryAfterMs: remaining };
    }
    const elapsed = this._now() - this._lastFlushAt;
    if (!force && this._lastFlushAt > 0 && elapsed < this._minSyncIntervalMs) {
      return { status: 'skipped-throttle', retryAfterMs: this._minSyncIntervalMs - elapsed };
    }

    const run = (async () => {
      try {
        const sdk = await this.identity.ensureSdk();
        if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
        if (!sdk?.setCloudStorage) return { status: 'unsupported' };
        // Never save over unread progress. A claim already fetched its account snapshot.
        if (!this._lastCloudSnapshot || this._loadPromise || (this._dirty && this._lastCloudSnapshot !== freshSnapshot)) {
          const read = await this.loadFromCloud();
          if (read.status !== 'synced') return read;
          if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
        }
        const ts = this._now();
        if (!this._loadoutUpdatedAt) this._loadoutUpdatedAt = ts;
        const seqBefore = this._mutationSeq;
        const nextEntries = this._buildCloudPayload();
        const { toWrite, toDelete } = diffToyCloudEntries(this._lastCloudSnapshot, nextEntries);

        if (Object.keys(toWrite).length > 0) {
          await sdk.setCloudStorage(toWrite);
          if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
        }
        // Clean up shrunk chunks & migrated legacy v1 keys ONLY after v2 writes succeed!
        if (toDelete.length > 0 && typeof sdk.removeCloudStorage === 'function') {
          try {
            await sdk.removeCloudStorage(toDelete);
          } catch {
            // Non-fatal: new v2 keys are already safely persisted; stale keys can be cleaned next sync.
          }
        }

        if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
        this._seenCloudCore = true;
        this._lastCloudSnapshot = { ...nextEntries };
        this._dirty = this._mutationSeq !== seqBefore;
        this._lastFlushAt = ts;
        this._consecutiveRateLimits = 0;
        this._cooldownUntil = 0;
        const usage = measureToyCloudUsage(nextEntries);
        this._setCloudState('synced', 'Toy 云存档已保存', { lastSyncedAt: ts, usage });
        if (this._dirty) {
          this._scheduleDebouncedFlush();
        }
        return { status: 'synced', writtenKeys: Object.keys(toWrite).length, deletedKeys: toDelete.length, usage };
      } catch (error) {
        if (!this._sameCloudAccount(epoch)) return { status: 'account-changed' };
        this._lastCloudSnapshot = null;
        if (isToyRateLimitError(error)) {
          const retryAfterMs = this._enterRateLimitBackoff();
          return { status: 'rate-limited', retryAfterMs };
        }
        this._setCloudState('error', '云存档同步失败，进度已安全保存在本地');
        return { status: 'error', message: error?.message || 'sync failed' };
      } finally {
        if (this._flushPromise === run) this._flushPromise = null;
      }
    })();
    this._flushPromise = run;
    return run;
  }

  _scheduleDebouncedFlush() {
    this._dirty = true;
    this._mutationSeq++;
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null;
      void this.flushCloud({ force: false });
    }, 2200);
  }

  _applyProgressMutation(mutator, { flush = false, forceFlush = false } = {}) {
    const before = this._progress;
    const draft = normalizeProgress(before, this._uid);
    mutator(draft);
    const levelReward = this._syncLevelRewardsInPlace(draft);
    draft.updatedAt = this._now();
    this._progress = draft;
    this._writeLocalProgress();
    this._dirty = true;
    this._mutationSeq++;
    const unlocked = diffNewUnlocks(before, this._progress);
    this.dispatchEvent(new Event('change'));
    if (unlocked.skins.length || unlocked.agents.length || unlocked.gloves.length) {
      this.dispatchEvent(new CustomEvent('unlock', { detail: unlocked }));
    }
    if (levelReward.levelsGranted.length > 0) {
      this.dispatchEvent(new CustomEvent('level-up', { detail: levelReward }));
    }
    this._emitWindowSync();
    if (flush) {
      void this.flushCloud({ force: forceFlush });
    }
    return { ...unlocked, levelReward };
  }

  /** Mark a mailbox announcement/reward mail as read. */
  markMailRead(mailId) {
    const clean = typeof mailId === 'string' ? mailId.trim() : '';
    if (!clean || !/^[a-zA-Z0-9_.:-]{1,64}$/.test(clean)) return false;
    if (this._progress.readMailIds.includes(clean)) return false;
    this._applyProgressMutation((p) => {
      if (!p.readMailIds.includes(clean)) p.readMailIds.push(clean);
    }, { flush: true, forceFlush: false });
    return true;
  }

  async claimVideoActivity(task, fetchActivities, options = {}) {
    const epoch = this._accountEpoch;
    const claim = () => this._sameCloudAccount(epoch)
      ? this._claimVideoActivity(task, fetchActivities, options)
      : '请在 B站 Toy 内登录并授权后领取';
    // Serialize across tabs of this origin, including the read and write.
    if (globalThis.navigator?.locks?.request) return navigator.locks.request('cs2-video-claim', claim);
    return claim();
  }

  async _claimVideoActivity(task, fetchActivities, { selfConfirmed = false } = {}) {
    const epoch = this._accountEpoch;
    const sameAccount = () => this._sameCloudAccount(epoch);
    if (!this.isToy || !sameAccount()) return '请在 B站 Toy 内登录并授权后领取';
    const claimed = () => this.progress.claimedVideoIds.includes(task.bvid);
    if (claimed()) return '已领取';
    if (this.cooldownRemainingMs > 0) return '云存档正在冷却，请稍后重试';
    const mode = task.verification ?? 'toy';
    if (mode === 'self') {
      if (selfConfirmed !== true) return '请先自行确认三连';
    } else {
      const check = await this.identity.checkAuthorTriple({ bvid: task.bvid, allowAuthor: false });
      if (!check.ok || check.matchedBvid !== task.bvid) return '未能核验指定视频，请确认视频可访问并稍后重试';
      if (!check.tripled) {
        const missing = [['liked', '点赞'], ['coined', '投币'], ['favorited', '收藏']]
          .filter(([key]) => !check[key]).map(([, label]) => label);
        return '还需完成' + missing.join('、');
      }
    }
    if (!sameAccount()) return '账号已切换，请重新验证';
    if (this._flushPromise) await this._flushPromise;
    if (!sameAccount()) return '账号已切换，请重新验证';
    const current = (await fetchActivities()).find(item => item.bvid === task.bvid);
    if (!current || (current.verification ?? 'toy') !== mode || JSON.stringify(current.rewards) !== JSON.stringify(task.rewards)) {
      return '活动已结束或规则已更新，请刷新活动';
    }
    if (!sameAccount()) return '账号已切换，请重新验证';
    const synced = await this.loadFromCloud({ fresh: true });
    const freshSnapshot = this._lastCloudSnapshot;
    if (synced.status !== 'synced') return '云存档读取失败，请稍后再领';
    if (!sameAccount()) return '账号已切换，请重新验证';
    if (claimed()) return '已领取';
    if (this.progress.claimedVideoIds.length >= 500) return '活动记录已满，请联系作者';
    this._applyProgressMutation(p => {
      applyRewardsToProgress(p, current.rewards, this._now());
      p.claimedVideoIds.push(task.bvid);
    });
    const saved = await this.flushCloud({ force: true, freshSnapshot });
    if (!sameAccount()) return '账号已切换，请重新验证';
    return saved.status === 'synced' ? '活动奖励已领取' : '已在本机领取，请稍后同步存档';
  }

  /** Claim abstract rewards attached to a single mail (idempotent & cloud-synced). */
  claimMail(mail) {
    if (!mail?.id || !/^[a-zA-Z0-9_.:-]{1,64}$/.test(String(mail.id))) {
      return { ok: false, alreadyClaimed: false, summary: null, unlocked: { skins: [], agents: [] } };
    }
    if (!mailHasClaimableRewards(mail, this._progress)) {
      this.markMailRead(mail.id);
      return { ok: false, alreadyClaimed: true, summary: null, unlocked: { skins: [], agents: [] } };
    }
    let summary = null;
    const unlocked = this._applyProgressMutation((p) => {
      summary = applyRewardsToProgress(p, mail.rewards, this._now());
      if (!p.claimedMailIds.includes(mail.id)) p.claimedMailIds.push(mail.id);
      if (!p.readMailIds.includes(mail.id)) p.readMailIds.push(mail.id);
    }, { flush: true, forceFlush: true });
    return { ok: true, alreadyClaimed: false, summary, unlocked };
  }

  /** Claim all unclaimed reward mails in one atomic save + cloud sync. */
  claimAllMails(mails) {
    const claimable = (Array.isArray(mails) ? mails : []).filter((m) => mailHasClaimableRewards(m, this._progress));
    if (!claimable.length) {
      return { ok: false, count: 0, summary: null, unlocked: { skins: [], agents: [] } };
    }
    const caseTotals = new Map();
    const aggregated = { skins: [], agents: [], gloves: [], cases: [], points: 0, xp: 0, items: [], duplicates: [] };
    const unlocked = this._applyProgressMutation((p) => {
      const ts = this._now();
      for (const mail of claimable) {
        const res = applyRewardsToProgress(p, mail.rewards, ts);
        aggregated.skins.push(...res.skins);
        aggregated.agents.push(...res.agents);
        aggregated.gloves.push(...(res.gloves || []));
        for (const c of res.cases || []) {
          caseTotals.set(c.caseId, (caseTotals.get(c.caseId) || 0) + (c.quantity || 1));
        }
        aggregated.points += Number(res.points) || 0;
        aggregated.xp += res.xp;
        aggregated.items.push(...res.items);
        aggregated.duplicates.push(...res.duplicates);
        if (!p.claimedMailIds.includes(mail.id)) p.claimedMailIds.push(mail.id);
        if (!p.readMailIds.includes(mail.id)) p.readMailIds.push(mail.id);
      }
      for (const [caseId, quantity] of caseTotals) {
        aggregated.cases.push({ caseId, quantity });
      }
    }, { flush: true, forceFlush: true });
    return { ok: true, count: claimable.length, summary: aggregated, unlocked };
  }

  /** Record a credited combat kill in memory + local cache (NEVER calls cloud API directly!). */
  recordKill({ weapon = null, headshot = false } = {}) {
    return this._applyProgressMutation((p) => {
      p.kills++;
      if (headshot) p.headshots++;
      if (weapon && Object.hasOwn(p.weaponKills, weapon)) {
        p.weaponKills[weapon]++;
      } else if (weapon) {
        p.weaponKills[weapon] = 1;
      }
      awardCombatPoints(p, headshot);
    }, { flush: false });
  }

  // Consume the same deduplicated events as the infection HUD. A waiting seat belongs to a bot.
  recordInfectionEvent(event, { id, waiting, won }) {
    if (waiting || !id) return;
    if (event.kind === 'result') {
      return this._applyProgressMutation(p => {
        p.infection.rounds++;
        if (won) p.infection.wins++;
        awardRoundPoints(p);
      }, { flush: true });
    }
    if (event.by !== id || !['down', 'infect', 'eliminate'].includes(event.kind)) return;
    const headshot = event.kind === 'down' && event.head;
    return this._applyProgressMutation(p => {
      if (event.kind === 'down') p.infection.downs++;
      else if (event.kind === 'infect') p.infection.infections++;
      else p.infection.eliminations++;
      if (headshot) p.infection.headshots++;
      awardCombatPoints(p, headshot);
    });
  }

  /** Record completed round and opportunistically batch-sync to Toy Cloud Storage. */
  recordRoundComplete() {
    return this._applyProgressMutation((p) => {
      p.rounds++;
      awardRoundPoints(p);
    }, { flush: true, forceFlush: false });
  }

  /** Record completed match, award Combat Points + post-match case drop, and batch-sync to Toy Cloud. */
  recordMatchComplete({ won = false, rng = Math.random } = {}) {
    let matchDrop = null;
    const result = this._applyProgressMutation((p) => {
      p.matches++;
      if (won) p.wins++;
      matchDrop = rollMatchDropRewards(p.economy, { won, rng, now: this._now() });
    }, { flush: true, forceFlush: true });
    if (matchDrop) {
      this.dispatchEvent(new CustomEvent('match-drop', { detail: matchDrop }));
    }
    return { ...result, matchDrop };
  }

  /** Purchase one or more themed weapon cases using earned Combat Points (军需点). */
  buyCase(caseId, quantity = 1) {
    const caseDef = getCase(caseId);
    const qty = Math.max(1, Math.min(20, Math.floor(Number(quantity) || 1)));
    if (!caseDef) return { ok: false, reason: 'invalid', message: '未找到该武器箱。' };
    const cost = caseDef.price * qty;
    if ((this._progress.economy?.points || 0) < cost) {
      return { ok: false, reason: 'insufficient_points', cost, points: this._progress.economy?.points || 0, message: `军需点不足（需要 ${cost} 点，当前 ${this._progress.economy?.points || 0} 点）。` };
    }
    this._applyProgressMutation((p) => {
      p.economy.points -= cost;
      p.economy.totalPointsSpent += cost;
      p.economy.cases[caseDef.id] = Math.min(9999, (p.economy.cases[caseDef.id] || 0) + qty);
    }, { flush: true, forceFlush: true });
    return {
      ok: true,
      caseDef,
      quantity: qty,
      cost,
      remainingPoints: this._progress.economy.points,
      ownedCount: this._progress.economy.cases[caseDef.id] || 0,
      message: `已兑换「${caseDef.name}」×${qty}（消耗 ${cost} 军需点）`,
    };
  }

  /**
   * Open `count` (1..MAX_BATCH_OPEN_COUNT) themed weapon cases atomically (keyless!).
   * Uses owned cases first, and when `buyIfEmpty: true` covers any remaining deficit
   * with Combat Points in one single atomic transaction + single Toy Cloud sync write.
   * Each roll sequentially updates dual pity, unlocks, and duplicate refunds so duplicate
   * detection within a batch is exact.
   */
  openCases(caseId, count = 1, { buyIfEmpty = false, rng = Math.random } = {}) {
    const caseDef = getCase(caseId);
    if (!caseDef) return { ok: false, reason: 'invalid', message: '未找到该武器箱。' };
    const qty = Math.max(1, Math.min(MAX_BATCH_OPEN_COUNT, Math.floor(Number(count) || 1)));
    const owned = this._progress.economy?.cases?.[caseDef.id] || 0;
    const consumedOwned = Math.min(owned, qty);
    const boughtCount = qty - consumedOwned;
    const cost = boughtCount * caseDef.price;

    if (boughtCount > 0) {
      if (!buyIfEmpty) {
        return {
          ok: false,
          reason: 'no_case',
          owned,
          requested: qty,
          message: owned > 0
            ? `「${caseDef.name}」仅持有 ${owned} 个，不足以开启 ${qty} 个。`
            : `当前未持有「${caseDef.name}」，可用 ${caseDef.price} 军需点购买或通过升级/对局掉落获得。`,
        };
      }
      if ((this._progress.economy?.points || 0) < cost) {
        return {
          ok: false,
          reason: 'insufficient_points',
          cost,
          owned,
          requested: qty,
          message: `军需点不足（补齐 ${boughtCount} 箱需要 ${cost} 点，当前 ${this._progress.economy?.points || 0} 点）。`,
        };
      }
    }

    const outcomes = [];
    let totalRefundPoints = 0;
    let newUnlockCount = 0;
    const unlocked = this._applyProgressMutation((p) => {
      if (cost > 0) {
        p.economy.points -= cost;
        p.economy.totalPointsSpent += cost;
      }
      if (consumedOwned > 0) {
        const nextQty = Math.max(0, (p.economy.cases[caseDef.id] || 0) - consumedOwned);
        if (nextQty > 0) p.economy.cases[caseDef.id] = nextQty;
        else delete p.economy.cases[caseDef.id];
      }

      const now = this._now();
      const dropEntries = [];
      for (let i = 0; i < qty; i++) {
        const outcome = rollCaseOutcome(caseDef.id, {
          pityRare: p.economy.pityRare || 0,
          pityGold: p.economy.pityGold || 0,
          isOwned: (entry) => (entry.kind === 'glove' ? isGloveUnlocked(entry.id, p) : isSkinUnlocked(entry.id, p)),
          rng,
        });
        outcomes.push(outcome);
        p.economy.totalCasesOpened = (p.economy.totalCasesOpened || 0) + 1;
        p.economy.pityRare = outcome.nextPityRare;
        p.economy.pityGold = outcome.nextPityGold;

        if (outcome.duplicate) {
          totalRefundPoints += outcome.refundPoints;
          p.economy.points += outcome.refundPoints;
          p.economy.totalPointsEarned += outcome.refundPoints;
        } else {
          newUnlockCount++;
          if (outcome.item.kind === 'glove') {
            if (!p.grantedGloves.includes(outcome.item.id)) p.grantedGloves.push(outcome.item.id);
          } else if (!p.grantedSkins.includes(outcome.item.id)) {
            p.grantedSkins.push(outcome.item.id);
          }
        }

        dropEntries.unshift({
          caseId: caseDef.id,
          kind: outcome.item.kind,
          itemId: outcome.item.id,
          rarity: outcome.rarity,
          duplicate: outcome.duplicate,
          refund: outcome.refundPoints,
          at: now + i,
        });
      }

      p.economy.recentDrops = [
        ...dropEntries,
        ...(p.economy.recentDrops || []),
      ].slice(0, 12);
    }, { flush: true, forceFlush: true });

    const bestOutcome = outcomes.reduce((best, cur) => (
      !best || (cur.rarityInfo?.order || 0) > (best.rarityInfo?.order || 0) ? cur : best
    ), outcomes[0] || null);
    const boughtWithPoints = boughtCount > 0;

    this.dispatchEvent(new CustomEvent('case-opened', {
      detail: { outcome: bestOutcome, outcomes, count: qty, boughtWithPoints, boughtCount, cost },
    }));
    return {
      ok: true,
      count: qty,
      caseId: caseDef.id,
      caseName: caseDef.name,
      outcome: outcomes.length === 1 ? outcomes[0] : bestOutcome,
      bestOutcome,
      outcomes,
      consumedOwned,
      boughtCount,
      boughtWithPoints,
      cost,
      totalRefundPoints,
      newUnlockCount,
      unlocked,
      remainingPoints: this._progress.economy.points,
      ownedCount: this._progress.economy.cases[caseDef.id] || 0,
    };
  }

  /**
   * Open one themed weapon case (keyless!).
   */
  openCase(caseId, { buyIfEmpty = false, rng = Math.random } = {}) {
    return this.openCases(caseId, 1, { buyIfEmpty, rng });
  }

  /** Record a skin/agent/weapon loadout save and schedule a debounced batch cloud sync. */
  noteLoadoutChanged() {
    this._loadoutUpdatedAt = Math.max(this._now(), (Number(this._loadoutUpdatedAt) || 0) + 1);
    try { this.storage.setItem(LOCAL_LOADOUT_TS_KEY, String(this._loadoutUpdatedAt)); } catch {}
    this._scheduleDebouncedFlush();
    this.dispatchEvent(new Event('change'));
  }

  /** Record a settings / keybind / mobile touch layout save and schedule a debounced batch cloud sync. */
  noteSettingsChanged() {
    this._settingsUpdatedAt = Math.max(this._now(), (Number(this._settingsUpdatedAt) || 0) + 1);
    this._hydratingFromCloud = true;
    try { this.storage.setItem(LOCAL_SETTINGS_TS_KEY, String(this._settingsUpdatedAt)); } catch {} finally {
      this._hydratingFromCloud = false;
    }
    this._scheduleDebouncedFlush();
    this.dispatchEvent(new Event('change'));
  }

  /** Verify Bilibili Toy Follow (关注 UP 主), unlock follow rewards, and flush to cloud. */
  async verifyToyFollow() {
    const result = await this.identity.checkAuthorFollow();
    if (result.followed) {
      const unlocked = this._applyProgressMutation((p) => {
        p.social.followed = true;
        p.social.checkedAt = this._now();
      }, { flush: true, forceFlush: true });
      return { ...result, unlocked };
    }
    return { ...result, unlocked: { skins: [], agents: [] } };
  }

  /** Verify Bilibili Toy Triple (一键三连 on bound video), unlock triple rewards, and flush to cloud. */
  async verifyToyTriple(options = {}) {
    const result = await this.identity.checkAuthorTriple(options);
    if (result.ok) {
      const unlocked = this._applyProgressMutation((p) => {
        const nextLiked = Boolean(result.liked || result.tripled);
        const nextCoined = Boolean(result.coined || result.tripled);
        const nextFavorited = Boolean(result.favorited || result.tripled);
        const completed = Boolean(result.tripled || (nextLiked && nextCoined && nextFavorited));
        p.social.tripled = p.social.tripled || completed;
        p.social.liked = p.social.tripled || nextLiked;
        p.social.coined = p.social.tripled || nextCoined;
        p.social.favorited = p.social.tripled || nextFavorited;
        p.social.checkedAt = this._now();
      }, { flush: Boolean(result.tripled), forceFlush: Boolean(result.tripled) });
      return { ...result, unlocked };
    }
    return { ...result, unlocked: { skins: [], agents: [] } };
  }
}

let sharedStore = null;
export function getSharedToyProgress(identity = null) {
  if (!sharedStore) {
    sharedStore = new ToyProgressStore({ identity: identity || undefined });
  }
  return sharedStore;
}

/**
 * CS2 Case Workshop modal (#case-menu):
 * - Clean, clutter-free 3-tab hub:
 *     1. 箱子仓库 (Warehouse): spacious CS2-style crate inventory grid with 3D crate icons & ×N badges
 *     2. 军需箱商店 (Shop): exchange Combat Points for any of the 4 themed weapon cases
 *     3. 开箱记录 (History & Earn Guide): recent drops and free progression earning rules
 * - Clicking any crate opens a dedicated centered Immersive Opener Popup:
 *     - Quantity picker (×1 / ×3 / ×5 / ×10 / 全开 / − +)
 *     - Ultra-slow CS2 long-tail deceleration roulette (9.2s single / parallel multi-lane ×2..×5)
 *     - On-demand 「箱内物品」 tab right inside the popup so the warehouse & opening views stay focused
 */
import {
  CASES,
  CASE_RARITIES,
  RARITY_ORDER,
  MAX_BATCH_OPEN_COUNT,
  getCase,
  describeCaseItem,
  buildRouletteStrip,
  cs2RouletteProgress,
  rewardForCareerLevel,
  totalOwnedCases,
  getDailyDropStatus,
} from '../shared/cases.js';
import { getSkin } from '../shared/skins.js';
import { getGlove, GLOVE_STORAGE_KEY } from '../shared/gloves.js';
import { isSkinUnlocked, isGloveUnlocked } from '../shared/progression.js';
import { getSharedToyProgress } from './toy-cloud-progress.js';
import { preferences } from './persistence.js';
import { skinPreviewURL } from './skin-preview.js';
import { imageAssetURL } from './image-asset-url.js';
import './cases.css';

const SLOT_WIDTH = 148;
const COMPACT_SLOT_WIDTH = 114;
const SLOT_GAP = 8;
const STRIP_LENGTH = 48;
const WIN_INDEX = 36;
const UNLOCK_ANTICIPATION_MS = 220;
const SPIN_DURATION_MS = 6000;
const MULTI_BASE_DURATION_MS = 5400;
const MULTI_STAGGER_MS = 340;
const SETTLE_HOLD_MS = 420;
const WAREHOUSE_MIN_SLOTS = 8;

const CASE_SFX_PATHS = Object.freeze({
  drop: 'assets/audio/cases/case_drop.mp3',
  unlock: 'assets/audio/cases/case_unlock.mp3',
  scroll: 'assets/audio/cases/case_scroll.mp3',
  milspec: 'assets/audio/cases/case_awarded_milspec.mp3',
  restricted: 'assets/audio/cases/case_awarded_restricted.mp3',
  classified: 'assets/audio/cases/case_awarded_classified.mp3',
  covert: 'assets/audio/cases/case_awarded_covert.mp3',
  equip: 'assets/audio/cases/case_equip.mp3',
});

function readMasterVolume() {
  try {
    const raw = preferences.getItem('dust2.volume');
    if (raw === null || raw === undefined || String(raw).trim() === '') return 0.72;
    const v = Number(raw);
    if (Number.isFinite(v)) return Math.max(0, Math.min(1, v));
  } catch {}
  return 0.72;
}

/**
 * Authentic CS2 case-opening sound engine:
 * - Preloads and decodes real CS2 Panorama case MP3 samples via Web Audio API
 *   (loaded from local Toy bundle via imageAssetURL for zero-latency playback).
 * - Gracefully falls back to crisp Web Audio synthesis if audio decoding is unavailable.
 */
function createCaseSounder() {
  let ctx = null;
  const decoded = new Map();
  const loading = new Map();
  const activeVoices = new Map();

  const ensure = () => {
    try {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) return null;
      if (!ctx) ctx = new AC({ latencyHint: 'interactive' });
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      return ctx;
    } catch {
      return null;
    }
  };

  const loadKey = (key) => {
    const ac = ensure();
    if (!ac) return Promise.resolve(null);
    if (decoded.has(key)) return Promise.resolve(decoded.get(key));
    if (loading.has(key)) return loading.get(key);
    const relPath = CASE_SFX_PATHS[key];
    if (!relPath) return Promise.resolve(null);
    const url = imageAssetURL(relPath);
    const p = fetch(url, { cache: 'force-cache' })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => ac.decodeAudioData(buf))
      .then((audioBuf) => {
        decoded.set(key, audioBuf);
        return audioBuf;
      })
      .catch(() => null)
      .finally(() => {
        loading.delete(key);
      });
    loading.set(key, p);
    return p;
  };

  const playBuffer = (key, { volume = 0.85, rate = 1, maxInstances = 6, delay = 0, waitResume = false } = {}) => {
    const ac = ensure();
    const master = readMasterVolume();
    if (!ac || master <= 0.001) return false;
    const buf = decoded.get(key);
    if (!buf) {
      void loadKey(key);
      return false;
    }
    const startNow = () => {
      try {
        const list = activeVoices.get(key) || [];
        while (list.length >= maxInstances) {
          const old = list.shift();
          try { old.stop(); } catch {}
        }
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = rate;
        const gain = ac.createGain();
        gain.gain.value = Math.max(0.001, Math.min(1.2, volume * master));
        src.connect(gain).connect(ac.destination);
        list.push(src);
        activeVoices.set(key, list);
        src.onended = () => {
          const idx = list.indexOf(src);
          if (idx >= 0) list.splice(idx, 1);
          try { gain.disconnect(); } catch {}
        };
        src.start(ac.currentTime + delay);
      } catch {}
    };
    if (ac.state === 'suspended' && waitResume) {
      void ac.resume().then(startNow).catch(() => {});
      return true;
    }
    startNow();
    return true;
  };

  const synthTick = (progress = 0, soft = false) => {
    try {
      const ac = ensure();
      const master = readMasterVolume();
      if (!ac || ac.state === 'closed' || master <= 0.001) return;
      const now = ac.currentTime;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'triangle';
      const freq = 980 - Math.min(340, progress * 340);
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(210, now + 0.028);
      const peak = Math.max(0.0002, (soft ? 0.04 : (0.068 + progress * 0.02)) * master);
      gain.gain.setValueAtTime(peak, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
      osc.connect(gain).connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.034);
    } catch {}
  };

  const synthGoldShimmer = () => {
    try {
      const ac = ensure();
      const master = readMasterVolume();
      if (!ac || ac.state === 'closed' || master <= 0.001) return;
      const now = ac.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98];
      const peak = Math.max(0.0002, 0.065 * master);
      notes.forEach((freq, idx) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'sine';
        const t0 = now + 0.08 + idx * 0.05;
        osc.frequency.setValueAtTime(freq, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(peak, t0 + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.85);
        osc.connect(gain).connect(ac.destination);
        osc.start(t0);
        osc.stop(t0 + 0.9);
      });
    } catch {}
  };

  const synthRevealFallback = (rarity) => {
    try {
      const ac = ensure();
      const master = readMasterVolume();
      if (!ac || ac.state === 'closed' || master <= 0.001) return;
      const now = ac.currentTime;
      const chords = {
        milspec: [440, 554.37],
        restricted: [523.25, 659.25],
        classified: [587.33, 739.99, 880],
        covert: [523.25, 659.25, 783.99, 1046.5],
        exceedingly_rare: [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98],
      };
      const notes = chords[rarity] || chords.milspec;
      const peak = Math.max(0.0002, (rarity === 'exceedingly_rare' ? 0.09 : 0.055) * master);
      notes.forEach((freq, idx) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = rarity === 'exceedingly_rare' ? 'sine' : 'triangle';
        const t0 = now + idx * 0.05;
        osc.frequency.setValueAtTime(freq, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(peak, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + (rarity === 'exceedingly_rare' ? 0.72 : 0.36));
        osc.connect(gain).connect(ac.destination);
        osc.start(t0);
        osc.stop(t0 + 0.8);
      });
    } catch {}
  };

  return {
    preload() {
      const ac = ensure();
      if (!ac) return;
      for (const key of Object.keys(CASE_SFX_PATHS)) {
        void loadKey(key);
      }
    },
    drop() {
      if (!playBuffer('drop', { volume: 0.78, maxInstances: 2, waitResume: true })) {
        void loadKey('drop').then((ok) => { if (ok) playBuffer('drop', { volume: 0.78, maxInstances: 2, waitResume: true }); });
      }
    },
    unlock() {
      if (!playBuffer('unlock', { volume: 0.95, maxInstances: 2, waitResume: true })) {
        void loadKey('unlock');
        synthTick(0, false);
      }
    },
    tick(progress = 0, soft = false) {
      // Micro pitch/gain modulation mimics mechanical wheel deceleration while using authentic CS2 tick audio
      const rate = 1.03 - Math.min(0.07, progress * 0.07) + (Math.random() - 0.5) * 0.016;
      const vol = soft ? 0.58 : (0.82 + progress * 0.24);
      if (!playBuffer('scroll', { volume: vol, rate, maxInstances: 8 })) {
        synthTick(progress, soft);
      }
    },
    settle(rarity) {
      const isHigh = rarity === 'exceedingly_rare' || rarity === 'covert' || rarity === 'classified';
      if (!playBuffer('scroll', { volume: isHigh ? 1.0 : 0.82, rate: isHigh ? 1.06 : 0.94, maxInstances: 4 })) {
        synthTick(1, false);
      }
    },
    reveal(rarity) {
      const keyMap = {
        milspec: 'milspec',
        restricted: 'restricted',
        classified: 'classified',
        covert: 'covert',
        exceedingly_rare: 'covert',
      };
      const key = keyMap[rarity] || 'milspec';
      const vol = rarity === 'exceedingly_rare' ? 1.05 : (rarity === 'covert' ? 0.98 : 0.88);
      if (!playBuffer(key, { volume: vol, maxInstances: 2, waitResume: true })) {
        void loadKey(key);
        synthRevealFallback(rarity);
      }
      if (rarity === 'exceedingly_rare') {
        synthGoldShimmer();
      }
    },
    equip() {
      if (!playBuffer('equip', { volume: 0.85, maxInstances: 2, waitResume: true })) {
        void loadKey('equip').then((ok) => { if (ok) playBuffer('equip', { volume: 0.85, maxInstances: 2, waitResume: true }); });
      }
    },
  };
}

/**
 * Lightweight 60fps Canvas particle + shockwave VFX engine for rarity reveals.
 */
function createCaseVfxEngine(canvas) {
  let raf = 0;
  let particles = [];
  let rings = [];
  let lastNow = 0;

  const stop = () => {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    particles = [];
    rings = [];
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  const resize = () => {
    if (!canvas) return { w: 0, h: 0, dpr: 1 };
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    return { w, h, dpr };
  };

  const burst = (rarity, originXRatio = 0.5, originYRatio = 0.42) => {
    if (!canvas) return;
    const { w, h, dpr } = resize();
    if (!w || !h) return;

    const paletteByRarity = {
      milspec: { count: 22, colors: ['#4b69ff', '#7da2ff', '#c7dbff'], rings: 1, speed: 300, gold: false },
      restricted: { count: 36, colors: ['#8847ff', '#b48bff', '#e2d0ff'], rings: 1, speed: 350, gold: false },
      classified: { count: 56, colors: ['#d32ce6', '#f472b6', '#fbcfe8', '#ffffff'], rings: 2, speed: 420, gold: false },
      covert: { count: 84, colors: ['#eb4b4b', '#ff7b54', '#ffd166', '#ffffff'], rings: 2, speed: 490, gold: false },
      exceedingly_rare: { count: 132, colors: ['#ffd700', '#ffe97f', '#f59e0b', '#fff8d6', '#ffffff'], rings: 3, speed: 560, gold: true },
    };
    const cfg = paletteByRarity[rarity] || paletteByRarity.milspec;
    const ox = w * originXRatio;
    const oy = h * originYRatio;

    for (let r = 0; r < cfg.rings; r++) {
      rings.push({
        x: ox,
        y: oy,
        radius: 16 + r * 14,
        maxRadius: Math.max(w, h) * (cfg.gold ? 0.52 + r * 0.14 : 0.34 + r * 0.1),
        color: cfg.colors[r % cfg.colors.length],
        alpha: cfg.gold ? 0.85 : 0.65,
        width: cfg.gold ? 4 - r : 2.5,
        delay: r * 0.08,
        age: 0,
        duration: cfg.gold ? 0.78 + r * 0.16 : 0.55 + r * 0.12,
      });
    }

    for (let i = 0; i < cfg.count; i++) {
      const angle = (Math.PI * 2 * i) / cfg.count + (Math.random() - 0.5) * 0.35;
      const spd = cfg.speed * (0.28 + Math.random() * 0.85);
      const isSpark = Math.random() < (cfg.gold ? 0.48 : 0.62);
      particles.push({
        x: ox + (Math.random() - 0.5) * 24,
        y: oy + (Math.random() - 0.5) * 16,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd - (cfg.gold ? 95 : 55),
        gravity: cfg.gold ? 310 : 380,
        drag: isSpark ? 0.94 : 0.96,
        size: isSpark ? (2 + Math.random() * 3.5) : (3.5 + Math.random() * 5),
        length: isSpark ? (8 + Math.random() * 14) : 0,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 10,
        color: cfg.colors[Math.floor(Math.random() * cfg.colors.length)],
        life: 0,
        maxLife: (cfg.gold ? 1.15 : 0.75) + Math.random() * (cfg.gold ? 0.85 : 0.45),
        spark: isSpark,
        twinkle: cfg.gold && Math.random() < 0.55,
      });
    }

    if (!raf) {
      lastNow = performance.now();
      const ctx = canvas.getContext('2d');
      const tick = (now) => {
        const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
        lastNow = now;
        const dims = resize();
        ctx.setTransform(dims.dpr, 0, 0, dims.dpr, 0, 0);
        ctx.clearRect(0, 0, dims.w, dims.h);

        // Shockwave rings
        for (let i = rings.length - 1; i >= 0; i--) {
          const ring = rings[i];
          ring.age += dt;
          if (ring.age < ring.delay) continue;
          const p = (ring.age - ring.delay) / ring.duration;
          if (p >= 1) {
            rings.splice(i, 1);
            continue;
          }
          const eased = 1 - (1 - p) ** 3;
          const rad = ring.radius + (ring.maxRadius - ring.radius) * eased;
          ctx.save();
          ctx.globalAlpha = ring.alpha * (1 - p);
          ctx.strokeStyle = ring.color;
          ctx.lineWidth = Math.max(1, ring.width * (1 - p * 0.6));
          ctx.shadowColor = ring.color;
          ctx.shadowBlur = 14;
          ctx.beginPath();
          ctx.arc(ring.x, ring.y, rad, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // Particles & spark streaks
        for (let i = particles.length - 1; i >= 0; i--) {
          const pt = particles[i];
          pt.life += dt;
          if (pt.life >= pt.maxLife) {
            particles.splice(i, 1);
            continue;
          }
          const damp = Math.pow(pt.drag, dt * 60);
          pt.vx *= damp;
          pt.vy = pt.vy * damp + pt.gravity * dt;
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          pt.rot += pt.vrot * dt;

          const p = pt.life / pt.maxLife;
          let alpha = p < 0.12 ? p / 0.12 : (1 - p) ** 1.3;
          if (pt.twinkle) alpha *= 0.55 + 0.45 * Math.sin(pt.life * 28);

          ctx.save();
          ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
          ctx.fillStyle = pt.color;
          ctx.strokeStyle = pt.color;
          if (pt.spark) {
            const ang = Math.atan2(pt.vy, pt.vx);
            ctx.lineWidth = Math.max(1.2, pt.size * 0.65);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(pt.x, pt.y);
            ctx.lineTo(pt.x - Math.cos(ang) * pt.length, pt.y - Math.sin(ang) * pt.length);
            ctx.stroke();
          } else {
            ctx.translate(pt.x, pt.y);
            ctx.rotate(pt.rot);
            ctx.fillRect(-pt.size * 0.5, -pt.size * 0.32, pt.size, pt.size * 0.64);
          }
          ctx.restore();
        }

        if (particles.length > 0 || rings.length > 0) {
          raf = requestAnimationFrame(tick);
        } else {
          raf = 0;
          ctx.clearRect(0, 0, dims.w, dims.h);
        }
      };
      raf = requestAnimationFrame(tick);
    }
  };

  return { burst, stop };
}

function previewUrlForItem(item) {
  if (!item) return '';
  if (item.kind === 'glove') {
    const glove = getGlove(item.id);
    return glove?.preview ? imageAssetURL(glove.preview) : '';
  }
  const skin = getSkin(item.id);
  return skin ? skinPreviewURL(skin) : '';
}

function caseIconUrl(caseDef) {
  if (caseDef?.icon) return imageAssetURL(caseDef.icon);
  return previewUrlForItem({ kind: caseDef?.featuredGoldKind, id: caseDef?.featuredGoldId });
}

export class CaseMenu {
  constructor({
    progressStore = null,
    onOpenSkins = () => {},
    onOpenLoadout = () => {},
    onOpenProgression = () => {},
    onEquipSkin = null,
    onEquipGlove = null,
  } = {}) {
    this.store = progressStore || getSharedToyProgress();
    this.onOpenSkins = onOpenSkins;
    this.onOpenLoadout = onOpenLoadout;
    this.onOpenProgression = onOpenProgression;
    this.onEquipSkin = onEquipSkin;
    this.onEquipGlove = onEquipGlove;

    this.activeTab = 'warehouse'; // 'warehouse' | 'shop' | 'history'
    this.selectedCaseId = CASES[0].id;
    this.openerOpen = false;
    this.openerView = 'stage'; // 'stage' | 'pool'
    this.openCount = 1;
    this.fastMode = false;
    this.spinning = false;
    this._raf = 0;
    this._unlockTimer = 0;
    this._settleTimer = 0;
    this._needleTimers = new WeakMap();
    this._spinState = null;
    this.lastResult = null;
    this.lastBatch = null;
    this.sounder = createCaseSounder();

    const modal = document.createElement('div');
    modal.id = 'case-menu';
    modal.className = 'overlay';
    modal.hidden = true;
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'case-menu-title');
    modal.innerHTML = `
      <section class="case-card">
        <header class="case-header">
          <div>
            <span class="eyebrow">CASE WORKSHOP</span>
            <h2 id="case-menu-title">开箱工坊</h2>
          </div>
          <div class="case-header-nav">
            <button type="button" class="case-nav-btn selected" aria-current="page">开箱</button>
            <button type="button" class="case-nav-btn" data-case-jump="progression">福利</button>
            <button type="button" class="case-nav-btn" data-case-jump="skins">皮肤</button>
            <button type="button" class="case-nav-btn" data-case-jump="loadout">配装</button>
            <button type="button" class="case-close" aria-label="关闭开箱工坊">返回 ×</button>
          </div>
        </header>

        <div class="case-wallet-bar">
          <div class="case-wallet-metrics">
            <span class="case-pill is-points">军需点 <strong data-case-points>0</strong></span>
            <span class="case-pill is-crates">武器箱 <strong data-case-total>0</strong></span>
            <span class="case-pill"><strong data-case-level>Lv.1</strong><small data-case-next-lv></small></span>
          </div>
          <div class="case-subtabs" role="tablist" aria-label="开箱工坊视图切换">
            <button type="button" class="case-subtab-btn selected" role="tab" aria-selected="true" data-subtab="warehouse">
              仓库 <span class="case-subtab-count" data-tab-warehouse-count>0</span>
            </button>
            <button type="button" class="case-subtab-btn" role="tab" aria-selected="false" data-subtab="shop">
              商店
            </button>
            <button type="button" class="case-subtab-btn" role="tab" aria-selected="false" data-subtab="history">
              记录
            </button>
          </div>
          <div class="case-pity-chips">
            <span class="case-pity-chip">CS2 官方概率 · 无保底</span>
            <span class="case-pity-chip" data-wallet-daily-chip title="在线与离线人机对局共享每日战后掉箱上限，北京时间次日 0:00 重置；升级赠箱、军需点兑换和邮箱赠箱不受限制">今日掉箱 <b data-wallet-daily-drops>0/10</b></span>
            <span class="case-pity-chip">累计已开 <b data-wallet-opened>0</b></span>
          </div>
        </div>

        <div class="case-body">
          <!-- Tab 1: Clean Spacious Warehouse Inventory Grid -->
          <section class="case-warehouse-panel" data-panel-warehouse aria-label="我的武器箱仓库">
            <div class="case-section-head">
              <h3>武器箱仓库 <small data-warehouse-summary></small></h3>
              <button type="button" class="case-btn-secondary case-btn-sm" data-goto-shop>＋ 兑换武器箱</button>
            </div>
            <div class="case-warehouse-grid" data-warehouse-grid></div>
          </section>

          <!-- Tab 2: Clean Case Shop Grid -->
          <section class="case-shop-panel" data-panel-shop hidden aria-label="军需武器箱商店">
            <div class="case-section-head">
              <h3>军需箱商店</h3>
              <button type="button" class="case-btn-secondary case-btn-sm" data-goto-warehouse>← 返回仓库</button>
            </div>
            <div class="case-shop-grid" data-shop-grid></div>
          </section>

          <!-- Tab 3: History & Earn Guide -->
          <section class="case-history-panel" data-panel-history hidden aria-label="开箱记录与获取途径">
            <div class="case-section-head">
              <h3>开箱记录 <small data-total-opened>累计 0 箱</small></h3>
              <button type="button" class="case-btn-secondary case-btn-sm" data-goto-warehouse-2>← 返回仓库</button>
            </div>
            <div class="case-info-split">
              <section class="case-panel-box">
                <h4>近期掉落</h4>
                <div class="case-history-list" data-case-history></div>
              </section>
              <section class="case-panel-box">
                <h4>获取方式</h4>
                <div class="case-earn-grid">
                  <div class="case-earn-item">
                    <b>升级赠箱</b>
                    <span>每级送箱与点数，逢 5 级赠高阶箱</span>
                  </div>
                  <div class="case-earn-item">
                    <b>对局掉落</b>
                    <span>完赛 55%（胜局 75%）掉箱，2 局保底；每日上限 10 箱（在线/人机共享，0 点重置）</span>
                  </div>
                  <div class="case-earn-item">
                    <b>实战返点</b>
                    <span>击杀/回合赚点，重复皮肤自动返点</span>
                  </div>
                </div>
              </section>
            </div>
          </section>
        </div>

        <footer class="case-footer">
          <span>免钥匙开启 · 同步 CS2 官方概率（独立随机）</span>
          <span class="case-status" role="status" aria-live="polite" data-case-status>点击箱子开启</span>
        </footer>
      </section>

      <!-- Dedicated Centered Immersive Case Opener Popup -->
      <div class="case-opener-backdrop" data-opener-backdrop hidden>
        <section class="case-opener-dialog" data-opener-dialog role="dialog" aria-modal="true" aria-labelledby="case-opener-title">
          <canvas class="case-vfx-canvas" data-vfx-canvas aria-hidden="true"></canvas>
          <header class="case-opener-head">
            <div class="case-stage-crate-id">
              <div class="case-stage-icon-wrap"><img data-stage-icon alt=""></div>
              <div>
                <div class="case-opener-title-row">
                  <h3 id="case-opener-title" data-stage-title>先驱运动武器箱</h3>
                  <span class="case-opener-stock" data-opener-stock>仓库持有 0 个</span>
                </div>
                <p data-stage-sub></p>
              </div>
            </div>
            <div class="case-opener-head-right">
              <div class="case-opener-viewtabs" role="tablist" aria-label="弹窗视图切换">
                <button type="button" class="case-opener-viewbtn selected" role="tab" aria-selected="true" data-opener-viewtab="stage">开箱滚轮</button>
                <button type="button" class="case-opener-viewbtn" role="tab" aria-selected="false" data-opener-viewtab="pool">箱内物品 <small data-pool-progress>0/32</small></button>
              </div>
              <button type="button" class="case-opener-close" data-opener-close aria-label="返回箱子仓库">返回仓库 ×</button>
            </div>
          </header>

          <div class="case-opener-meta">
            <div class="case-odds-strip" data-stage-odds></div>
            <div class="case-opener-wallet">
              <span>军需点 <strong data-opener-points>0</strong></span>
              <span>已开 <b data-opener-opened>0</b> 箱</span>
              <span>CS2 官方概率</span>
            </div>
          </div>

          <div class="case-opener-body" data-opener-body>
            <!-- Opener View A: Pure Focused Roulette & Reveal -->
            <div class="case-opener-stage-pane" data-opener-pane="stage">
              <div class="case-roulette-stage" data-roulette-stage>
                <div class="case-roulette-banner" data-roulette-banner hidden></div>
                <div class="case-roulette-shell" data-roulette-shell>
                  <div class="case-roulette-track" data-roulette-track></div>
                  <div class="case-roulette-flash" data-roulette-flash aria-hidden="true"></div>
                  <div class="case-roulette-needle" data-roulette-needle aria-hidden="true"></div>
                </div>
                <div class="case-multi-reels" data-multi-reels hidden></div>
              </div>

              <!-- Single-case Reveal Card -->
              <div class="case-reveal" data-case-reveal hidden>
                <div class="case-reveal-rays" aria-hidden="true"></div>
                <div class="case-reveal-sheen" aria-hidden="true"></div>
                <div class="case-reveal-art"><img data-reveal-img alt=""></div>
                <div class="case-reveal-info">
                  <div class="case-reveal-tags">
                    <span class="case-reveal-rarity" data-reveal-rarity></span>
                    <span class="case-reveal-badge" data-reveal-badge></span>
                  </div>
                  <h4 data-reveal-title></h4>
                  <p data-reveal-sub></p>
                  <div class="case-reveal-actions">
                    <button type="button" class="case-btn-primary" data-reveal-equip hidden>立即装备</button>
                    <button type="button" class="case-btn-secondary" data-reveal-again>再开一次</button>
                  </div>
                </div>
              </div>

              <!-- Multi-case Batch Reveal Grid -->
              <div class="case-batch-reveal" data-case-batch-reveal hidden>
                <div class="case-batch-head">
                  <div>
                    <h4 data-batch-title>连开结果汇总</h4>
                    <p data-batch-sub></p>
                  </div>
                  <div class="case-batch-actions">
                    <button type="button" class="case-btn-primary case-btn-sm" data-batch-again>再来一轮</button>
                    <button type="button" class="case-btn-secondary case-btn-sm" data-batch-dismiss>收起</button>
                  </div>
                </div>
                <div class="case-batch-grid" data-batch-grid></div>
              </div>
            </div>

            <!-- Opener View B: On-demand Case Pool Inspector -->
            <div class="case-opener-pool-pane" data-opener-pane="pool" hidden>
              <div class="case-pool-grid" data-case-pool></div>
            </div>
          </div>

          <footer class="case-opener-footer">
            <div class="case-action-row">
              <div class="case-action-left">
                <div class="case-qty-picker" role="group" aria-label="选择开启数量">
                  <span class="case-qty-label">开启数量</span>
                  <div class="case-qty-presets">
                    <button type="button" class="case-qty-chip" data-qty-preset="1">×1</button>
                    <button type="button" class="case-qty-chip" data-qty-preset="3">×3</button>
                    <button type="button" class="case-qty-chip" data-qty-preset="5">×5</button>
                    <button type="button" class="case-qty-chip" data-qty-preset="10">×10</button>
                    <button type="button" class="case-qty-chip" data-qty-all>全开</button>
                  </div>
                  <div class="case-qty-stepper">
                    <button type="button" class="case-qty-step" data-qty-dec aria-label="减少开启数量">−</button>
                    <span class="case-qty-val" data-qty-val>1</span>
                    <button type="button" class="case-qty-step" data-qty-inc aria-label="增加开启数量">＋</button>
                  </div>
                </div>
                <button type="button" class="case-btn-primary" data-action-open>开启武器箱</button>
                <button type="button" class="case-btn-secondary" data-action-skip hidden>跳过动画 ⏭</button>
              </div>
              <div class="case-action-right">
                <button type="button" class="case-btn-secondary case-btn-sm" data-action-quick-buy>兑换 +1 箱</button>
                <label class="case-fast-toggle">
                  <input type="checkbox" data-fast-toggle>
                  <span>极速开箱</span>
                </label>
              </div>
            </div>
            <div class="case-opener-status" role="status" aria-live="polite" data-opener-status>选择开启数量后点击「开启武器箱」开始滚轮。</div>
          </footer>
        </section>
      </div>
    `;

    document.body.append(modal);
    this.element = modal;
    this.vfx = createCaseVfxEngine(modal.querySelector('[data-vfx-canvas]'));

    modal.querySelector('.case-close').onclick = () => this.close();
    modal.querySelector('[data-case-jump="progression"]').onclick = () => { this.close(); this.onOpenProgression(); };
    modal.querySelector('[data-case-jump="skins"]').onclick = () => { this.close(); this.onOpenSkins(); };
    modal.querySelector('[data-case-jump="loadout"]').onclick = () => { this.close(); this.onOpenLoadout(); };

    for (const tabBtn of modal.querySelectorAll('[data-subtab]')) {
      tabBtn.onclick = () => this.setTab(tabBtn.dataset.subtab);
    }
    modal.querySelector('[data-goto-shop]').onclick = () => this.setTab('shop');
    modal.querySelector('[data-goto-warehouse]').onclick = () => this.setTab('warehouse');
    modal.querySelector('[data-goto-warehouse-2]').onclick = () => this.setTab('warehouse');
    const gotoHist = modal.querySelector('[data-goto-history]');
    if (gotoHist) gotoHist.onclick = () => this.setTab('history');

    // Opener modal controls
    const backdrop = modal.querySelector('[data-opener-backdrop]');
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !this.spinning) {
        this.closeCrateDialog();
      }
    });
    modal.querySelector('[data-opener-close]').onclick = () => this.closeCrateDialog();
    for (const vBtn of modal.querySelectorAll('[data-opener-viewtab]')) {
      vBtn.onclick = () => this.setOpenerView(vBtn.dataset.openerViewtab);
    }

    for (const presetBtn of modal.querySelectorAll('[data-qty-preset]')) {
      presetBtn.onclick = () => this.setOpenCount(Number(presetBtn.dataset.qtyPreset));
    }
    modal.querySelector('[data-qty-all]').onclick = () => {
      const owned = this._ownedForSelected();
      if (owned > 0) this.setOpenCount(Math.min(MAX_BATCH_OPEN_COUNT, owned));
      else this.setOpenCount(1);
    };
    modal.querySelector('[data-qty-dec]').onclick = () => this.setOpenCount(this.openCount - 1);
    modal.querySelector('[data-qty-inc]').onclick = () => this.setOpenCount(this.openCount + 1);

    modal.querySelector('[data-action-open]').onclick = () => this.triggerOpen();
    modal.querySelector('[data-reveal-again]').onclick = () => this.triggerOpen();
    modal.querySelector('[data-batch-again]').onclick = () => this.triggerOpen();
    modal.querySelector('[data-batch-dismiss]').onclick = () => this._clearReveals();
    modal.querySelector('[data-action-skip]').onclick = () => this.finishSpinNow();
    modal.querySelector('[data-action-quick-buy]').onclick = () => this.handleBuy(this.selectedCaseId, 1);
    modal.querySelector('[data-fast-toggle]').onchange = (e) => {
      this.fastMode = Boolean(e.target.checked);
    };
    modal.querySelector('[data-reveal-equip]').onclick = () => {
      if (this.lastResult) void this.handleEquipOutcome(this.lastResult, modal.querySelector('[data-reveal-equip]'));
    };

    modal.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.handleEscape();
      }
    });

    this._midnightTimer = 0;
    this._onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !this.element.hidden && !this.spinning) {
        this.render();
        this._scheduleMidnightRefresh();
      }
    };
    this._onStoreChange = () => {
      if (!this.element.hidden && !this.spinning) this.render();
    };
    this.store.addEventListener('change', this._onStoreChange);
  }

  _ownedForSelected() {
    return this.store.economy?.cases?.[this.selectedCaseId] || 0;
  }

  _clearReveals() {
    this.lastResult = null;
    this.lastBatch = null;
    this.vfx?.stop();
    const singleBox = this.element.querySelector('[data-case-reveal]');
    const batchBox = this.element.querySelector('[data-case-batch-reveal]');
    const dialog = this.element.querySelector('[data-opener-dialog]');
    if (singleBox) {
      singleBox.hidden = true;
      delete singleBox.dataset.rarity;
    }
    if (batchBox) {
      batchBox.hidden = true;
      delete batchBox.dataset.rarity;
    }
    if (dialog) {
      dialog.classList.remove('is-shake-covert', 'is-shake-gold', 'is-gold-aura');
    }
  }

  _pulseNeedle(needleEl) {
    if (!needleEl) return;
    needleEl.classList.remove('is-tick');
    void needleEl.offsetWidth;
    needleEl.classList.add('is-tick');
    const prev = this._needleTimers.get(needleEl);
    if (prev) clearTimeout(prev);
    this._needleTimers.set(needleEl, setTimeout(() => {
      needleEl.classList.remove('is-tick');
    }, 95));
  }

  _triggerStageFlash(rarityInfo, isGold = false) {
    const flash = this.element.querySelector('[data-roulette-flash]');
    if (!flash) return;
    flash.style.setProperty('--flash-color', rarityInfo?.color || '#ffd700');
    flash.classList.remove('is-active', 'is-gold');
    void flash.offsetWidth;
    flash.classList.add('is-active');
    if (isGold) flash.classList.add('is-gold');
  }

  status(text) {
    const el = this.element.querySelector('[data-case-status]');
    if (el) el.textContent = text;
    const opEl = this.element.querySelector('[data-opener-status]');
    if (opEl) opEl.textContent = text;
  }

  setTab(tab) {
    if (this.spinning) return;
    if (tab === 'shop' || tab === 'history') this.activeTab = tab;
    else this.activeTab = 'warehouse';
    const body = this.element?.querySelector('.case-body');
    if (body) body.scrollTop = 0;
    this.render();
  }

  setOpenerView(view) {
    if (this.spinning) return;
    this.openerView = view === 'pool' ? 'pool' : 'stage';
    const opBody = this.element?.querySelector('[data-opener-body]');
    if (opBody) opBody.scrollTop = 0;
    this.render();
  }

  setOpenCount(n) {
    if (this.spinning) return;
    const clean = Math.max(1, Math.min(MAX_BATCH_OPEN_COUNT, Math.floor(Number(n) || 1)));
    this.openCount = clean;
    this.render();
  }

  _scheduleMidnightRefresh() {
    if (this._midnightTimer) {
      clearTimeout(this._midnightTimer);
      this._midnightTimer = 0;
    }
    if (this.element.hidden) return;
    const BEIJING_OFFSET = 8 * 60 * 60 * 1000;
    const DAY_MS = 24 * 60 * 60 * 1000;
    const msUntilMidnight = DAY_MS - ((Date.now() + BEIJING_OFFSET) % DAY_MS) + 250;
    this._midnightTimer = setTimeout(() => {
      this._midnightTimer = 0;
      if (!this.element.hidden && !this.spinning) {
        this.render();
      }
      this._scheduleMidnightRefresh();
    }, msUntilMidnight);
  }

  _clearMidnightRefresh() {
    if (this._midnightTimer) {
      clearTimeout(this._midnightTimer);
      this._midnightTimer = 0;
    }
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
  }

  handleEscape() {
    if (this.element.hidden) return false;
    if (this.spinning) {
      this.finishSpinNow({ silent: false });
      return true;
    }
    if (this.openerOpen) {
      this.closeCrateDialog();
      return true;
    }
    this.close();
    return true;
  }

  open(caseId = null) {
    const cases = this.store.economy?.cases || {};
    this.activeTab = 'warehouse';
    this._clearReveals();
    this.sounder.preload();
    const body = this.element.querySelector('.case-body');
    if (body) body.scrollTop = 0;
    this.element.hidden = false;
    document.addEventListener('visibilitychange', this._onVisibilityChange);
    this._scheduleMidnightRefresh();

    if (caseId && getCase(caseId)) {
      this.openCrateDialog(caseId);
    } else {
      if (!(cases[this.selectedCaseId] > 0)) {
        const firstOwned = CASES.find((c) => (cases[c.id] || 0) > 0);
        if (firstOwned) this.selectedCaseId = firstOwned.id;
      }
      this.openerOpen = false;
      this.openerView = 'stage';
      this.render();
      this.element.querySelector('.case-close')?.focus();
    }
  }

  close() {
    this._clearMidnightRefresh();
    if (this.spinning) this.finishSpinNow({ silent: true });
    this._clearReveals();
    this.openerOpen = false;
    this.element.hidden = true;
  }

  openCrateDialog(caseId) {
    if (this.spinning || !getCase(caseId)) return;
    this.selectedCaseId = caseId;
    this.openerOpen = true;
    this.openerView = 'stage';
    const owned = this._ownedForSelected();
    if (owned > 0 && this.openCount > owned) {
      this.openCount = Math.min(MAX_BATCH_OPEN_COUNT, owned);
    } else if (owned <= 0) {
      this.openCount = 1;
    }
    this._clearReveals();
    this.sounder.preload();
    this.sounder.drop();
    this.render();
    this.renderIdleStrip();
    const opBody = this.element.querySelector('[data-opener-body]');
    if (opBody) opBody.scrollTop = 0;
    const caseDef = getCase(caseId);
    this.status(`已打开「${caseDef?.name || ''}」· 选择数量后点击「开启武器箱」即可开箱`);
    this.element.querySelector('[data-action-open]')?.focus();
  }

  closeCrateDialog() {
    if (this.spinning) this.finishSpinNow({ silent: true });
    this.openerOpen = false;
    this._clearReveals();
    this.render();
    this.element.querySelector('.case-close')?.focus();
  }

  handleBuy(caseId, qty) {
    if (this.spinning) return;
    const res = this.store.buyCase(caseId, qty);
    if (res.ok) {
      this.selectedCaseId = caseId;
    }
    this.status(res.message);
    this.render();
  }

  triggerOpen() {
    if (this.spinning) return;
    const caseDef = getCase(this.selectedCaseId);
    if (!caseDef) return;
    if (!this.openerOpen) {
      this.openCrateDialog(caseDef.id);
    }
    if (this.openerView !== 'stage') {
      this.openerView = 'stage';
    }
    const qty = Math.max(1, Math.min(MAX_BATCH_OPEN_COUNT, Math.floor(this.openCount) || 1));
    const owned = this._ownedForSelected();
    const buyIfEmpty = owned < qty;

    const res = this.store.openCases(caseDef.id, qty, { buyIfEmpty });
    if (!res.ok) {
      this.status(res.message);
      this.render();
      return;
    }

    if (res.ownedCount > 0 && this.openCount > res.ownedCount) {
      this.openCount = Math.min(MAX_BATCH_OPEN_COUNT, res.ownedCount);
    } else if (res.ownedCount === 0) {
      this.openCount = 1;
    }

    this.lastBatch = res;
    this.lastResult = res.outcome;

    const actionLabel = res.boughtCount > 0
      ? (res.consumedOwned > 0
        ? `使用 ${res.consumedOwned} 箱 + ${res.cost} 点补齐 ${res.boughtCount} 箱，开启 ×${res.count}`
        : `消耗 ${res.cost} 点兑换并开启 ×${res.count}`)
      : `正在开启 ×${res.count}`;
    this.status(`${actionLabel}「${caseDef.name}」…`);

    const opBody = this.element.querySelector('[data-opener-body]');
    if (opBody) opBody.scrollTop = 0;

    if (this.fastMode) {
      this.sounder.unlock();
      this.renderIdleStrip();
      this._presentBatchOrSingle(res);
      this.render();
      return;
    }

    // Play authentic CS2 crate unlock latch + crate icon pulse
    this.sounder.unlock();
    const iconWrap = this.element.querySelector('.case-stage-icon-wrap');
    if (iconWrap) {
      iconWrap.classList.remove('is-unlocking');
      void iconWrap.offsetWidth;
      iconWrap.classList.add('is-unlocking');
    }

    if (res.count === 1) {
      this.startSingleRouletteAnimation(caseDef, res);
    } else if (res.count <= 5) {
      this.startMultiReelAnimation(caseDef, res);
    } else {
      this.startSingleRouletteAnimation(caseDef, res, {
        bannerText: `批量连开 ×${res.count} · 正在展示本次最高稀有度滚轮`,
      });
    }
    this.element.querySelector('[data-action-skip]')?.focus();
  }

  _buildSlotNode(entry, { revealGold = false, compact = false } = {}) {
    const info = describeCaseItem(entry);
    const rarity = info?.rarityInfo || CASE_RARITIES.milspec;
    const isGold = entry.rarity === 'exceedingly_rare';
    const node = document.createElement('div');
    node.className = `case-slot${isGold ? ' is-gold' : ''}${compact ? ' is-compact' : ''}`;
    node.style.setProperty('--rarity-color', rarity.color);
    if (isGold && !revealGold) {
      node.innerHTML = `
        <div class="case-slot-art case-slot-mystery">
          <span class="case-gold-star">★</span>
          <span class="case-gold-label">罕见特殊物品</span>
        </div>
        <div class="case-slot-text">
          <small>★ 珍藏手套 / 稀世匕首</small>
          <b>罕见金色物品</b>
        </div>
      `;
    } else {
      const imgSrc = previewUrlForItem(entry);
      node.innerHTML = `
        <div class="case-slot-art">
          <img src="${imgSrc}" alt="${info?.title || ''}" decoding="async">
        </div>
        <div class="case-slot-text">
          <small>${info?.subtitle || ''}</small>
          <b>${info?.title || entry.id}</b>
        </div>
      `;
    }
    return node;
  }

  renderIdleStrip() {
    const shell = this.element.querySelector('[data-roulette-shell]');
    const multiEl = this.element.querySelector('[data-multi-reels]');
    const banner = this.element.querySelector('[data-roulette-banner]');
    const track = this.element.querySelector('[data-roulette-track]');
    if (!track) return;
    if (shell) {
      shell.hidden = false;
      shell.classList.remove('is-spinning', 'is-unfolding');
    }
    if (multiEl) {
      multiEl.hidden = true;
      multiEl.replaceChildren();
    }
    if (banner) banner.hidden = true;

    const caseDef = getCase(this.selectedCaseId) || CASES[0];
    track.style.transition = 'none';
    track.style.transform = 'translate3d(0px, 0, 0)';
    track.replaceChildren();
    const sorted = [...caseDef.items].sort(
      (a, b) => (CASE_RARITIES[b.rarity]?.order || 0) - (CASE_RARITIES[a.rarity]?.order || 0),
    );
    for (let i = 0; i < Math.min(14, sorted.length); i++) {
      track.append(this._buildSlotNode(sorted[i], { revealGold: true }));
    }
  }

  startSingleRouletteAnimation(caseDef, batchResult, { bannerText = '' } = {}) {
    const shell = this.element.querySelector('[data-roulette-shell]');
    const multiEl = this.element.querySelector('[data-multi-reels]');
    const banner = this.element.querySelector('[data-roulette-banner]');
    const track = this.element.querySelector('[data-roulette-track]');
    const needle = this.element.querySelector('[data-roulette-needle]');
    const singleReveal = this.element.querySelector('[data-case-reveal]');
    const batchReveal = this.element.querySelector('[data-case-batch-reveal]');
    const heroOutcome = batchResult.outcome;
    if (!shell || !track || !heroOutcome) {
      this._presentBatchOrSingle(batchResult);
      this.render();
      return;
    }

    this.spinning = true;
    this.vfx?.stop();
    const dialog = this.element.querySelector('[data-opener-dialog]');
    dialog?.classList.remove('is-shake-covert', 'is-shake-gold', 'is-gold-aura');
    if (singleReveal) singleReveal.hidden = true;
    if (batchReveal) batchReveal.hidden = true;
    if (multiEl) {
      multiEl.hidden = true;
      multiEl.replaceChildren();
    }
    shell.hidden = false;
    shell.classList.remove('is-unfolding', 'is-spinning');
    void shell.offsetWidth;
    shell.classList.add('is-unfolding');
    if (banner) {
      banner.hidden = !bannerText;
      banner.textContent = bannerText;
    }
    this.render();

    const strip = buildRouletteStrip(caseDef.id, heroOutcome.item, {
      length: STRIP_LENGTH,
      winIndex: WIN_INDEX,
    });
    const nodes = strip.map((entry) => this._buildSlotNode(entry, { revealGold: false }));
    track.replaceChildren(...nodes);
    track.style.transform = 'translate3d(0px, 0, 0)';

    const shellWidth = shell.clientWidth || 760;
    const slotW = nodes[0]?.offsetWidth || SLOT_WIDTH;
    const stride = slotW + SLOT_GAP;
    // Authentic wide CS2 sub-tile landing jitter (-42% .. +42% of tile width) for edge near-miss drama!
    const jitter = (Math.random() - 0.5) * slotW * 0.84;
    const targetX = (WIN_INDEX * stride) + (slotW / 2) - (shellWidth / 2) + jitter;

    let lastTickSlot = Math.floor((shellWidth / 2) / stride);
    let settled = false;
    const winNode = nodes[WIN_INDEX] || null;

    this._spinState = {
      batchResult,
      reels: [{ track, targetX, winNode, outcome: heroOutcome }],
    };

    const launchSpin = () => {
      if (!this.spinning) return;
      shell.classList.add('is-spinning');
      const startTime = performance.now();

      const step = (now) => {
        if (!this.spinning) return;
        const elapsed = now - startTime;
        const t = Math.min(1, elapsed / SPIN_DURATION_MS);
        const eased = cs2RouletteProgress(t);
        const currentX = targetX * eased;
        track.style.transform = `translate3d(${-currentX}px, 0, 0)`;

        const centerSlot = Math.floor((currentX + shellWidth / 2) / stride);
        if (centerSlot !== lastTickSlot) {
          lastTickSlot = centerSlot;
          this.sounder.tick(t, false);
          this._pulseNeedle(needle);
        }

        if (t < 1) {
          this._raf = requestAnimationFrame(step);
        } else if (!settled) {
          settled = true;
          shell.classList.remove('is-spinning');
          track.style.transform = `translate3d(${-targetX}px, 0, 0)`;
          this._markWinnerTile(winNode, heroOutcome);
          this._triggerStageFlash(heroOutcome.rarityInfo, heroOutcome.rarity === 'exceedingly_rare');
          this.sounder.settle(heroOutcome.rarity);
          this._settleTimer = setTimeout(() => {
            this._settleTimer = 0;
            if (this.spinning) this.finishSpinNow();
          }, SETTLE_HOLD_MS);
        }
      };
      this._raf = requestAnimationFrame(step);
    };

    this._unlockTimer = setTimeout(() => {
      this._unlockTimer = 0;
      launchSpin();
    }, UNLOCK_ANTICIPATION_MS);
  }

  startMultiReelAnimation(caseDef, batchResult) {
    const shell = this.element.querySelector('[data-roulette-shell]');
    const multiEl = this.element.querySelector('[data-multi-reels]');
    const banner = this.element.querySelector('[data-roulette-banner]');
    const singleReveal = this.element.querySelector('[data-case-reveal]');
    const batchReveal = this.element.querySelector('[data-case-batch-reveal]');
    if (!multiEl) {
      this._presentBatchOrSingle(batchResult);
      this.render();
      return;
    }

    this.spinning = true;
    this.vfx?.stop();
    const dialog = this.element.querySelector('[data-opener-dialog]');
    dialog?.classList.remove('is-shake-covert', 'is-shake-gold', 'is-gold-aura');
    if (singleReveal) singleReveal.hidden = true;
    if (batchReveal) batchReveal.hidden = true;
    if (shell) shell.hidden = true;
    if (banner) {
      banner.hidden = false;
      banner.textContent = `同时开启 ${batchResult.count} 个「${caseDef.name}」 · CS2 经典减速揭晓`;
    }
    multiEl.hidden = false;
    multiEl.replaceChildren();
    this.render();

    const reels = [];
    const totalCount = batchResult.outcomes.length;
    for (let i = 0; i < totalCount; i++) {
      const outcome = batchResult.outcomes[i];
      const lane = document.createElement('div');
      lane.className = 'case-multi-lane is-unfolding';
      lane.innerHTML = `
        <span class="case-multi-index">#${i + 1}</span>
        <div class="case-roulette-needle" aria-hidden="true"></div>
        <div class="case-roulette-track"></div>
      `;
      const track = lane.querySelector('.case-roulette-track');
      const needle = lane.querySelector('.case-roulette-needle');
      const strip = buildRouletteStrip(caseDef.id, outcome.item, {
        length: STRIP_LENGTH,
        winIndex: WIN_INDEX,
      });
      const nodes = strip.map((entry) => this._buildSlotNode(entry, { revealGold: false, compact: true }));
      track.replaceChildren(...nodes);
      multiEl.append(lane);

      const laneWidth = lane.clientWidth || 760;
      const slotW = nodes[0]?.offsetWidth || COMPACT_SLOT_WIDTH;
      const stride = slotW + SLOT_GAP;
      const jitter = (Math.random() - 0.5) * slotW * 0.80;
      const targetX = (WIN_INDEX * stride) + (slotW / 2) - (laneWidth / 2) + jitter;

      reels.push({
        track,
        needle,
        laneWidth,
        stride,
        targetX,
        winNode: nodes[WIN_INDEX] || null,
        outcome,
        durationMs: MULTI_BASE_DURATION_MS + i * MULTI_STAGGER_MS,
        lastTickSlot: Math.floor((laneWidth / 2) / stride),
        settled: false,
      });
    }

    this._spinState = { batchResult, reels };
    let lastSoundAt = 0;

    const launchMulti = () => {
      if (!this.spinning) return;
      const startTime = performance.now();

      const step = (now) => {
        if (!this.spinning) return;
        const elapsed = now - startTime;
        let allDone = true;

        for (let i = 0; i < reels.length; i++) {
          const r = reels[i];
          const t = Math.min(1, elapsed / r.durationMs);
          const eased = cs2RouletteProgress(t);
          const currentX = r.targetX * eased;
          r.track.style.transform = `translate3d(${-currentX}px, 0, 0)`;

          const centerSlot = Math.floor((currentX + r.laneWidth / 2) / r.stride);
          if (centerSlot !== r.lastTickSlot) {
            r.lastTickSlot = centerSlot;
            this._pulseNeedle(r.needle);
            if (i === reels.length - 1 || now - lastSoundAt >= 32) {
              lastSoundAt = now;
              this.sounder.tick(t, i !== reels.length - 1);
            }
          }

          if (t < 1) {
            allDone = false;
          } else if (!r.settled) {
            r.settled = true;
            r.track.style.transform = `translate3d(${-r.targetX}px, 0, 0)`;
            this._markWinnerTile(r.winNode, r.outcome);
            this.sounder.settle(r.outcome.rarity);
          }
        }

        if (!allDone) {
          this._raf = requestAnimationFrame(step);
        } else {
          this._settleTimer = setTimeout(() => {
            this._settleTimer = 0;
            if (this.spinning) this.finishSpinNow();
          }, SETTLE_HOLD_MS);
        }
      };
      this._raf = requestAnimationFrame(step);
    };

    this._unlockTimer = setTimeout(() => {
      this._unlockTimer = 0;
      launchMulti();
    }, UNLOCK_ANTICIPATION_MS);
  }

  _markWinnerTile(node, outcome) {
    if (!node || !outcome) return;
    node.classList.add('is-winner-landed');
    if (outcome.rarity === 'exceedingly_rare') {
      const info = outcome.details || describeCaseItem(outcome.item);
      const art = node.querySelector('.case-slot-art');
      if (art) {
        art.replaceChildren();
        const img = document.createElement('img');
        img.src = previewUrlForItem(outcome.item);
        img.alt = info?.title || '';
        art.append(img);
      }
      const sub = node.querySelector('.case-slot-text small');
      const title = node.querySelector('.case-slot-text b');
      if (sub) sub.textContent = info?.subtitle || '★ 罕见特殊物品';
      if (title) title.textContent = info?.title || outcome.item.id;
    }
  }

  finishSpinNow({ silent = false } = {}) {
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
    if (this._unlockTimer) {
      clearTimeout(this._unlockTimer);
      this._unlockTimer = 0;
    }
    if (this._settleTimer) {
      clearTimeout(this._settleTimer);
      this._settleTimer = 0;
    }
    const shell = this.element.querySelector('[data-roulette-shell]');
    if (shell) {
      shell.classList.remove('is-spinning');
    }
    const state = this._spinState;
    this._spinState = null;
    this.spinning = false;
    if (state?.reels) {
      for (const r of state.reels) {
        const finalTx = `translate3d(${-r.targetX}px, 0, 0)`;
        if (r.track) r.track.style.transform = finalTx;
        this._markWinnerTile(r.winNode, r.outcome);
      }
    }
    if (!silent && state?.batchResult) {
      this._presentBatchOrSingle(state.batchResult);
    }
    if (!this.element.hidden) {
      this.render();
      if (!silent) {
        (this.element.querySelector('[data-reveal-again]:not([hidden])')
          || this.element.querySelector('[data-batch-again]:not([hidden])')
          || this.element.querySelector('[data-opener-close]'))?.focus();
      }
    }
  }

  _presentBatchOrSingle(batchResult) {
    if (!batchResult) return;
    if (batchResult.count <= 1) {
      this.presentReveal(batchResult.outcome);
    } else {
      this.presentBatchReveal(batchResult);
    }
  }

  presentReveal(outcome) {
    const box = this.element.querySelector('[data-case-reveal]');
    const batchBox = this.element.querySelector('[data-case-batch-reveal]');
    if (batchBox) batchBox.hidden = true;
    if (!box || !outcome) return;
    const info = outcome.details || describeCaseItem(outcome.item);
    const rarity = outcome.rarityInfo || CASE_RARITIES.milspec;

    box.style.setProperty('--rarity-color', rarity.color);
    box.style.setProperty('--rarity-glow', rarity.glow);
    box.dataset.rarity = outcome.rarity;
    box.hidden = false;
    box.classList.remove('is-animating');
    void box.offsetWidth;
    box.classList.add('is-animating');

    const dialog = this.element.querySelector('[data-opener-dialog]');
    if (dialog) {
      dialog.classList.remove('is-shake-covert', 'is-shake-gold', 'is-gold-aura');
      if (outcome.rarity === 'exceedingly_rare') {
        void dialog.offsetWidth;
        dialog.classList.add('is-shake-gold', 'is-gold-aura');
      } else if (outcome.rarity === 'covert') {
        void dialog.offsetWidth;
        dialog.classList.add('is-shake-covert');
      }
    }
    this.vfx?.burst(outcome.rarity, 0.5, 0.52);

    const img = box.querySelector('[data-reveal-img]');
    img.src = previewUrlForItem(outcome.item);
    img.alt = info?.fullTitle || '';

    box.querySelector('[data-reveal-rarity]').textContent = rarity.label;
    const badge = box.querySelector('[data-reveal-badge]');
    badge.classList.toggle('is-dup', outcome.duplicate);
    badge.textContent = outcome.duplicate
      ? `♻ 重复自动分解 +${outcome.refundPoints} 军需点`
      : '✨ NEW · 永久解锁入库';

    box.querySelector('[data-reveal-title]').textContent = info?.fullTitle || outcome.item.id;
    box.querySelector('[data-reveal-sub]').textContent = outcome.duplicate
      ? `已拥有该物品，已自动折算返还 ${outcome.refundPoints} 军需点至账户`
      : `${outcome.caseName} 产出 · 已写入云端仓库，可立即装备`;

    const equipBtn = box.querySelector('[data-reveal-equip]');
    equipBtn.hidden = outcome.duplicate;
    equipBtn.disabled = false;
    equipBtn.textContent = outcome.item.kind === 'glove' ? '立即装备手套' : '立即装备皮肤';

    this.sounder.reveal(outcome.rarity);
    this.status(
      outcome.duplicate
        ? `开出重复「${info?.fullTitle}」，已自动分解返还 +${outcome.refundPoints} 军需点！`
        : `🎉 恭喜获得 ${rarity.label}「${info?.fullTitle}」！`,
    );
  }

  presentBatchReveal(batchResult) {
    const singleBox = this.element.querySelector('[data-case-reveal]');
    const box = this.element.querySelector('[data-case-batch-reveal]');
    if (singleBox) singleBox.hidden = true;
    if (!box || !batchResult?.outcomes?.length) return;

    const best = batchResult.bestOutcome || batchResult.outcomes[0];
    const bestRarity = best?.rarityInfo || CASE_RARITIES.milspec;
    box.style.setProperty('--rarity-color', bestRarity.color);
    box.style.setProperty('--rarity-glow', bestRarity.glow);
    box.dataset.rarity = best?.rarity || 'milspec';
    box.hidden = false;

    const dialog = this.element.querySelector('[data-opener-dialog]');
    if (dialog) {
      dialog.classList.remove('is-shake-covert', 'is-shake-gold', 'is-gold-aura');
      if (best?.rarity === 'exceedingly_rare') {
        void dialog.offsetWidth;
        dialog.classList.add('is-shake-gold', 'is-gold-aura');
      } else if (best?.rarity === 'covert') {
        void dialog.offsetWidth;
        dialog.classList.add('is-shake-covert');
      }
    }
    this.vfx?.burst(best?.rarity || 'milspec', 0.5, 0.48);

    const goldCount = batchResult.outcomes.filter((o) => o.rarity === 'exceedingly_rare').length;
    const titleEl = box.querySelector('[data-batch-title]');
    const subEl = box.querySelector('[data-batch-sub]');
    if (titleEl) {
      titleEl.textContent = goldCount > 0
        ? `★ 连开 ×${batchResult.count} 出金大吉！（共 ${goldCount} 件罕见金）`
        : `🎉 连开 ×${batchResult.count} 完成 · ${batchResult.caseName}`;
    }
    if (subEl) {
      const parts = [
        `新解锁 ${batchResult.newUnlockCount} 件`,
        batchResult.totalRefundPoints > 0 ? `重复自动分解 +${batchResult.totalRefundPoints} 军需点` : '无重复分解',
        `最高品质：${bestRarity.label}`,
      ];
      subEl.textContent = parts.join(' · ');
    }

    const sorted = [...batchResult.outcomes].sort(
      (a, b) => (b.rarityInfo?.order || 0) - (a.rarityInfo?.order || 0),
    );
    const grid = box.querySelector('[data-batch-grid]');
    grid.replaceChildren();
    for (const outcome of sorted) {
      const info = outcome.details || describeCaseItem(outcome.item);
      const rarity = outcome.rarityInfo || CASE_RARITIES.milspec;
      const isGold = outcome.rarity === 'exceedingly_rare';
      const card = document.createElement('div');
      card.className = `case-batch-item${isGold ? ' is-gold' : ''}${outcome.duplicate ? ' is-dup' : ' is-new'}`;
      card.style.setProperty('--rarity-color', rarity.color);
      card.innerHTML = `
        <div class="case-batch-item-top">
          <span class="case-batch-rarity">${rarity.label}</span>
          <span class="case-batch-tag${outcome.duplicate ? ' is-dup' : ''}">${outcome.duplicate ? `♻ +${outcome.refundPoints}点` : '✨ NEW'}</span>
        </div>
        <div class="case-batch-art"><img src="${previewUrlForItem(outcome.item)}" alt="${info?.title || ''}" decoding="async"></div>
        <div class="case-batch-meta">
          <small>${info?.subtitle || ''}</small>
          <b>${info?.title || outcome.item.id}</b>
        </div>
      `;
      if (!outcome.duplicate) {
        const eqBtn = document.createElement('button');
        eqBtn.type = 'button';
        eqBtn.className = 'case-batch-equip-btn';
        eqBtn.textContent = outcome.item.kind === 'glove' ? '装备手套' : '立即装备';
        eqBtn.onclick = () => { void this.handleEquipOutcome(outcome, eqBtn); };
        card.append(eqBtn);
      }
      grid.append(card);
    }

    this.sounder.reveal(best?.rarity || 'milspec');
    this.status(
      `连开 ×${batchResult.count} 完成：新解锁 ${batchResult.newUnlockCount} 件`
      + (batchResult.totalRefundPoints > 0 ? `，重复返还 +${batchResult.totalRefundPoints} 军需点！` : '！'),
    );
  }

  async handleEquipOutcome(outcome, equipBtn = null) {
    if (!outcome || outcome.duplicate) return;
    if (equipBtn) equipBtn.disabled = true;
    try {
      if (outcome.item.kind === 'glove') {
        const glove = getGlove(outcome.item.id);
        if (!glove) {
          if (equipBtn) equipBtn.disabled = false;
          return;
        }
        if (typeof this.onEquipGlove === 'function') await this.onEquipGlove(glove, glove.id);
        preferences.setItem(GLOVE_STORAGE_KEY, JSON.stringify({ equipped: glove.id }));
        this.status(`✓ 已立即装备珍藏手套：${glove.name}！`);
      } else {
        const skin = getSkin(outcome.item.id);
        if (!skin) {
          if (equipBtn) equipBtn.disabled = false;
          return;
        }
        if (typeof this.onEquipSkin === 'function') await this.onEquipSkin(skin);
        const saved = this.store.getEnforcedSkinLoadout();
        saved[skin.weapon] = skin.id;
        preferences.setItem('dust2.skins.v1', JSON.stringify(saved));
        this.store.noteLoadoutChanged();
        this.status(`✓ 已立即装备皮肤：${skin.name}！`);
      }
      if (equipBtn) equipBtn.textContent = '✓ 已装备';
      this.sounder.equip();
    } catch (err) {
      if (equipBtn) equipBtn.disabled = false;
      this.status(`装备失败：${err?.message || '请前往皮肤库重试'}`);
    }
  }

  render() {
    if (this.element.hidden) return;
    const p = this.store.progress;
    const econ = p.economy;
    const career = this.store.career;
    const caseDef = getCase(this.selectedCaseId) || CASES[0];
    const ownedCases = econ.cases?.[caseDef.id] || 0;
    const totalOwned = totalOwnedCases(econ);
    const points = econ.points || 0;

    // Top wallet bar
    this.element.querySelector('[data-case-points]').textContent = String(points);
    this.element.querySelector('[data-case-total]').textContent = String(totalOwned);
    this.element.querySelector('[data-tab-warehouse-count]').textContent = String(totalOwned);
    this.element.querySelector('[data-case-level]').textContent = `Lv.${career.level}`;
    const nextLvReward = career.level < 30 ? rewardForCareerLevel(career.level + 1) : null;
    const nextLvEl = this.element.querySelector('[data-case-next-lv]');
    if (nextLvEl) {
      nextLvEl.textContent = nextLvReward
        ? ` · 升 Lv.${nextLvReward.level} 送 ${nextLvReward.cases.reduce((s, c) => s + c.quantity, 0)} 箱+${nextLvReward.points}点`
        : ' · 已满级';
    }
    const dailyDrop = this.store.dailyDropStatus || getDailyDropStatus(econ);
    const dailyDropsEl = this.element.querySelector('[data-wallet-daily-drops]');
    if (dailyDropsEl) dailyDropsEl.textContent = `${dailyDrop.count}/${dailyDrop.cap}`;
    const dailyChipEl = this.element.querySelector('[data-wallet-daily-chip]');
    if (dailyChipEl) dailyChipEl.classList.toggle('is-capped', dailyDrop.reachedCap);
    const walletOpenedEl = this.element.querySelector('[data-wallet-opened]');
    if (walletOpenedEl) walletOpenedEl.textContent = String(econ.totalCasesOpened || 0);

    // Hub subtabs
    for (const tabBtn of this.element.querySelectorAll('[data-subtab]')) {
      const isActive = tabBtn.dataset.subtab === this.activeTab;
      tabBtn.classList.toggle('selected', isActive);
      tabBtn.setAttribute('aria-selected', String(isActive));
      tabBtn.disabled = this.spinning;
    }
    this.element.querySelector('[data-panel-warehouse]').hidden = this.activeTab !== 'warehouse';
    this.element.querySelector('[data-panel-shop]').hidden = this.activeTab !== 'shop';
    this.element.querySelector('[data-panel-history]').hidden = this.activeTab !== 'history';

    // 1. Spacious Warehouse Inventory Grid
    const ownedDefs = CASES.filter((c) => (econ.cases?.[c.id] || 0) > 0);
    const unownedDefs = CASES.filter((c) => !(econ.cases?.[c.id] > 0));
    const whSummary = this.element.querySelector('[data-warehouse-summary]');
    if (whSummary) {
      whSummary.textContent = ownedDefs.length > 0
        ? `共持有 ${totalOwned} 个武器箱 · ${ownedDefs.length} 种款式`
        : '当前仓库暂无武器箱，可直接兑换或打局掉落';
    }

    const whGrid = this.element.querySelector('[data-warehouse-grid]');
    whGrid.replaceChildren();

    for (const c of ownedDefs) {
      const qty = econ.cases?.[c.id] || 0;
      const ownedItemsCount = c.items.filter((it) => (it.kind === 'glove' ? isGloveUnlocked(it.id, p) : isSkinUnlocked(it.id, p))).length;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'case-inv-slot has-stock';
      btn.style.setProperty('--crate-accent', c.accent);
      btn.dataset.caseId = c.id;
      btn.disabled = this.spinning;
      btn.innerHTML = `
        <div class="case-inv-top">
          <span class="case-inv-tag">${c.badge}</span>
          <span class="case-inv-qty">×${qty}</span>
        </div>
        <div class="case-inv-art">
          <img src="${caseIconUrl(c)}" alt="${c.name}" decoding="async">
        </div>
        <div class="case-inv-meta">
          <strong>${c.name}</strong>
          <div class="case-inv-subrow">
            <small>收集 ${ownedItemsCount}/${c.items.length}</small>
            <span class="case-inv-cta-pill">开启 →</span>
          </div>
        </div>
      `;
      btn.onclick = () => this.openCrateDialog(c.id);
      whGrid.append(btn);
    }

    for (const c of unownedDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'case-inv-slot is-unowned';
      btn.style.setProperty('--crate-accent', c.accent);
      btn.dataset.caseId = c.id;
      btn.disabled = this.spinning;
      btn.innerHTML = `
        <div class="case-inv-top">
          <span class="case-inv-tag">${c.badge}</span>
          <span class="case-inv-qty is-zero">未持有</span>
        </div>
        <div class="case-inv-art">
          <img src="${caseIconUrl(c)}" alt="${c.name}" decoding="async">
        </div>
        <div class="case-inv-meta">
          <strong>${c.name}</strong>
          <div class="case-inv-subrow">
            <small>${c.price} 点可换</small>
            <span class="case-inv-cta-pill is-ghost">查看 →</span>
          </div>
        </div>
      `;
      btn.onclick = () => this.openCrateDialog(c.id);
      whGrid.append(btn);
    }

    const filledSlots = ownedDefs.length + unownedDefs.length;
    const extraSlots = Math.max(2, WAREHOUSE_MIN_SLOTS - filledSlots);
    for (let i = 0; i < extraSlots; i++) {
      if (i === 0) {
        const shopSlot = document.createElement('button');
        shopSlot.type = 'button';
        shopSlot.className = 'case-inv-slot is-shop-cta';
        shopSlot.disabled = this.spinning;
        shopSlot.innerHTML = `
          <div class="case-inv-cta-inner">
            <span class="case-inv-plus">＋</span>
            <strong>兑换更多武器箱</strong>
            <small>军需点 ${points} 可用</small>
          </div>
        `;
        shopSlot.onclick = () => this.setTab('shop');
        whGrid.append(shopSlot);
      } else {
        const emptySlot = document.createElement('div');
        emptySlot.className = 'case-inv-slot is-empty';
        emptySlot.setAttribute('aria-hidden', 'true');
        emptySlot.innerHTML = `<span class="case-inv-empty-label">空仓位</span>`;
        whGrid.append(emptySlot);
      }
    }

    // 2. Case Shop Grid
    const shopGrid = this.element.querySelector('[data-shop-grid]');
    shopGrid.replaceChildren();
    for (const c of CASES) {
      const qty = econ.cases?.[c.id] || 0;
      const ownedItemsCount = c.items.filter((it) => (it.kind === 'glove' ? isGloveUnlocked(it.id, p) : isSkinUnlocked(it.id, p))).length;
      const featuredPreview = previewUrlForItem({ kind: c.featuredGoldKind, id: c.featuredGoldId });
      const card = document.createElement('div');
      card.className = 'case-shop-card';
      card.style.setProperty('--crate-accent', c.accent);
      card.innerHTML = `
        <div class="case-crate-top">
          <span class="case-crate-badge">${c.badge}</span>
          <span class="case-crate-owned${qty > 0 ? ' has-stock' : ''}">${qty > 0 ? `库存 ×${qty}` : '未持有'}</span>
        </div>
        <div class="case-shop-visual">
          <img class="case-shop-crate-img" src="${caseIconUrl(c)}" alt="${c.name}" decoding="async">
          <div class="case-shop-gold-pill" title="本箱代表性罕见金">
            <span>★</span>
            <img src="${featuredPreview}" alt="" decoding="async">
          </div>
        </div>
        <div class="case-shop-info">
          <strong>${c.name}</strong>
          <small>${c.subtitle}</small>
        </div>
        <div class="case-crate-meta">
          <span>收集 ${ownedItemsCount}/${c.items.length}</span>
          <span class="case-crate-price">${c.price} 军需点/箱</span>
        </div>
        <div class="case-shop-btns">
          <button type="button" class="case-btn-secondary case-btn-xs" data-shop-buy="1" ${points < c.price || this.spinning ? 'disabled' : ''}>兑换 ×1</button>
          <button type="button" class="case-btn-secondary case-btn-xs" data-shop-buy="5" ${points < c.price * 5 || this.spinning ? 'disabled' : ''}>兑换 ×5</button>
          <button type="button" class="case-btn-primary case-btn-xs" data-shop-open ${this.spinning ? 'disabled' : ''}>${qty > 0 ? '去开启' : '查看'}</button>
        </div>
      `;
      card.querySelector('[data-shop-buy="1"]').onclick = (e) => { e.stopPropagation(); this.handleBuy(c.id, 1); };
      card.querySelector('[data-shop-buy="5"]').onclick = (e) => { e.stopPropagation(); this.handleBuy(c.id, 5); };
      card.querySelector('[data-shop-open]').onclick = (e) => { e.stopPropagation(); this.openCrateDialog(c.id); };
      card.onclick = () => this.openCrateDialog(c.id);
      shopGrid.append(card);
    }

    // 3. Recent Drops History
    this.element.querySelector('[data-total-opened]').textContent = `累计已开 ${econ.totalCasesOpened || 0} 箱`;
    const histEl = this.element.querySelector('[data-case-history]');
    histEl.replaceChildren();
    const drops = econ.recentDrops || [];
    if (!drops.length) {
      histEl.innerHTML = '<span class="case-history-empty">尚未开启武器箱，回到「箱子仓库」点选任意武器箱试试手气吧！</span>';
    } else {
      for (const d of drops.slice(0, 12)) {
        const info = describeCaseItem({ kind: d.kind, id: d.itemId, rarity: d.rarity });
        const rarity = CASE_RARITIES[d.rarity] || CASE_RARITIES.milspec;
        const chip = document.createElement('span');
        chip.className = 'case-history-chip';
        chip.style.setProperty('--rarity-color', rarity.color);
        chip.innerHTML = `${info?.fullTitle || d.itemId}${d.duplicate ? ` <em>+${d.refund}点</em>` : ''}`;
        histEl.append(chip);
      }
    }

    // 4. Dedicated Centered Opener Popup
    const backdrop = this.element.querySelector('[data-opener-backdrop]');
    backdrop.hidden = !this.openerOpen;
    if (!this.openerOpen) return;

    const dialog = this.element.querySelector('[data-opener-dialog]');
    dialog.style.setProperty('--crate-accent', caseDef.accent);

    const stageIcon = this.element.querySelector('[data-stage-icon]');
    if (stageIcon) {
      stageIcon.src = caseIconUrl(caseDef);
      stageIcon.alt = caseDef.name;
    }
    this.element.querySelector('[data-stage-title]').textContent = caseDef.name;
    const stockBadge = this.element.querySelector('[data-opener-stock]');
    stockBadge.classList.toggle('has-stock', ownedCases > 0);
    stockBadge.textContent = ownedCases > 0 ? `仓库持有 ×${ownedCases}` : `未持有 · ${caseDef.price} 点/个`;
    this.element.querySelector('[data-stage-sub]').textContent = caseDef.subtitle;

    this.element.querySelector('[data-opener-points]').textContent = String(points);
    const openerOpenedEl = this.element.querySelector('[data-opener-opened]');
    if (openerOpenedEl) openerOpenedEl.textContent = String(econ.totalCasesOpened || 0);

    // Opener internal view toggle (Roulette vs Case Contents)
    for (const vBtn of this.element.querySelectorAll('[data-opener-viewtab]')) {
      const active = vBtn.dataset.openerViewtab === this.openerView;
      vBtn.classList.toggle('selected', active);
      vBtn.setAttribute('aria-selected', String(active));
      vBtn.disabled = this.spinning;
    }
    this.element.querySelector('[data-opener-pane="stage"]').hidden = this.openerView !== 'stage';
    this.element.querySelector('[data-opener-pane="pool"]').hidden = this.openerView !== 'pool';

    const oddsStrip = this.element.querySelector('[data-stage-odds]');
    oddsStrip.replaceChildren();
    for (const rKey of ['milspec', 'restricted', 'classified', 'covert', 'exceedingly_rare']) {
      const rInfo = CASE_RARITIES[rKey];
      const pill = document.createElement('span');
      pill.className = 'case-odd-pill';
      pill.style.setProperty('--rarity-color', rInfo.color);
      pill.textContent = `${rInfo.shortLabel} ${Number(caseDef.weights[rKey]).toFixed(2)}%`;
      oddsStrip.append(pill);
    }

    // Quantity picker & Open controls
    const qty = Math.max(1, Math.min(MAX_BATCH_OPEN_COUNT, Math.floor(this.openCount) || 1));
    this.openCount = qty;
    const deficit = Math.max(0, qty - ownedCases);
    const extraCost = deficit * caseDef.price;
    const canExecuteOpen = deficit === 0 || points >= extraCost;

    this.element.querySelector('[data-qty-val]').textContent = String(qty);
    const decBtn = this.element.querySelector('[data-qty-dec]');
    const incBtn = this.element.querySelector('[data-qty-inc]');
    const allBtn = this.element.querySelector('[data-qty-all]');
    decBtn.disabled = this.spinning || qty <= 1;
    incBtn.disabled = this.spinning || qty >= MAX_BATCH_OPEN_COUNT;
    allBtn.disabled = this.spinning || ownedCases <= 0;
    allBtn.textContent = ownedCases > 0
      ? (ownedCases > MAX_BATCH_OPEN_COUNT ? `全开 (${MAX_BATCH_OPEN_COUNT})` : `全开 (${ownedCases})`)
      : '全开';
    allBtn.classList.toggle('selected', ownedCases > 0 && qty === Math.min(MAX_BATCH_OPEN_COUNT, ownedCases) && ![1, 3, 5, 10].includes(qty));

    for (const presetBtn of this.element.querySelectorAll('[data-qty-preset]')) {
      const val = Number(presetBtn.dataset.qtyPreset);
      presetBtn.classList.toggle('selected', val === qty);
      presetBtn.disabled = this.spinning;
    }

    const openBtn = this.element.querySelector('[data-action-open]');
    const skipBtn = this.element.querySelector('[data-action-skip]');
    const quickBuyBtn = this.element.querySelector('[data-action-quick-buy]');
    const fastChk = this.element.querySelector('[data-fast-toggle]');
    if (fastChk) fastChk.checked = this.fastMode;

    if (this.spinning) {
      openBtn.disabled = true;
      openBtn.textContent = '滚轮减速开箱中…';
      skipBtn.hidden = false;
      quickBuyBtn.disabled = true;
    } else {
      skipBtn.hidden = true;
      openBtn.disabled = !canExecuteOpen;
      if (deficit === 0) {
        openBtn.textContent = qty === 1
          ? `开启武器箱（免钥匙 · 余 ${ownedCases}）`
          : `连开 ×${qty} 个武器箱（免钥匙 · 余 ${ownedCases}）`;
      } else if (ownedCases > 0) {
        openBtn.textContent = canExecuteOpen
          ? `开启 ×${qty}（用 ${ownedCases} 箱 + 补 ${extraCost} 点）`
          : `余 ${ownedCases} 箱，补齐 ${deficit} 箱需 ${extraCost} 点`;
      } else {
        openBtn.textContent = canExecuteOpen
          ? `${extraCost} 点兑换并开启 ×${qty}`
          : `军需点不足（需 ${extraCost} 点）`;
      }
      quickBuyBtn.disabled = points < caseDef.price;
      quickBuyBtn.textContent = `兑换 +1 箱（${caseDef.price} 点）`;
    }

    // Pool inspector progress + items (rendered cleanly on demand)
    const orderedItems = [...caseDef.items].sort(
      (a, b) => RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity),
    );
    let ownedPoolCount = 0;
    for (const it of orderedItems) {
      if (it.kind === 'glove' ? isGloveUnlocked(it.id, p) : isSkinUnlocked(it.id, p)) ownedPoolCount++;
    }
    this.element.querySelector('[data-pool-progress]').textContent = `${ownedPoolCount}/${orderedItems.length}`;

    if (this.openerView === 'pool') {
      const poolEl = this.element.querySelector('[data-case-pool]');
      poolEl.replaceChildren();
      for (const rKey of RARITY_ORDER) {
        const tierItems = orderedItems.filter((it) => it.rarity === rKey);
        if (!tierItems.length) continue;
        const rInfo = CASE_RARITIES[rKey] || CASE_RARITIES.milspec;
        const tierOdds = Number(caseDef.weights[rKey] || 0);
        const eachOdds = tierOdds / tierItems.length;
        const head = document.createElement('div');
        head.className = 'case-pool-tier-head';
        head.style.setProperty('--rarity-color', rInfo.color);
        head.innerHTML = `
          <span class="case-pool-tier-title"><i></i><strong>${rInfo.label}</strong></span>
          <span class="case-pool-tier-meta">官方概率 <b>${tierOdds.toFixed(2)}%</b> · ${tierItems.length} 件（单件 ${eachOdds.toFixed(3)}%）</span>
        `;
        poolEl.append(head);

        for (const it of tierItems) {
          const info = describeCaseItem(it);
          const rarity = info?.rarityInfo || rInfo;
          const owned = it.kind === 'glove' ? isGloveUnlocked(it.id, p) : isSkinUnlocked(it.id, p);
          const card = document.createElement('div');
          card.className = `case-pool-item${it.rarity === 'exceedingly_rare' ? ' is-gold' : ''}${owned ? ' owned' : ''}`;
          card.style.setProperty('--rarity-color', rarity.color);
          card.innerHTML = `
            <div class="case-pool-top">
              <span class="case-pool-rarity">${rarity.label}</span>
              ${owned ? '<span class="case-pool-owned">✓ 已拥有</span>' : ''}
            </div>
            <div class="case-pool-art"><img src="${previewUrlForItem(it)}" alt="${info?.title || ''}" loading="lazy" decoding="async"></div>
            <div class="case-pool-meta">
              <small>${info?.subtitle || ''}</small>
              <b>${info?.title || it.id}</b>
            </div>
          `;
          poolEl.append(card);
        }
      }
    }
  }
}

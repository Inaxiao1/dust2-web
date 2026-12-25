import {matchModes, modeLabels, mountRoomDirectory, directoryJoinPath, formatBroadRegion} from './room-directory.js';
import {ToyIdentity, seenVideos, videoNoticeKey} from './toy-identity.js';
import {bindCheckedText, checkToyText} from './toy-input-safety.js';
import {mountToyContainer} from './toy-container.js';
import {fetchGameApi} from './origin-failover.js';
import {
  REPORT_REASONS,
  MAX_REPORT_NOTE_LEN,
  MAX_REPORT_REASONS,
  readRecentPlayers,
  readReportedTargets,
  markTargetReported,
  formatRelativeEncounterTime,
  formatCombatSummary,
} from './recent-players.js';

const ROOM_PASSWORD_KEY = 'cs.room.password.v1';
const MAIL_CACHE_KEY = 'cs.mail.cache.v1';

const $ = (id) => document.getElementById(id);
const RT = globalThis.__CS2_STATIC_RUNTIME__ && typeof globalThis.__CS2_STATIC_RUNTIME__ === 'object'
  ? globalThis.__CS2_STATIC_RUNTIME__
  : null;
const RT_BUNDLED_ASSETS = new Set(Array.isArray(RT?.bundledAssets) ? RT.bundledAssets : []);
const apiJson = async (p, timeoutMs = 3500) => {
  const { response } = await fetchGameApi(p, { cache: 'no-store', timeoutMs });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
};
const staticUrl = (rel) => {
  const clean = String(rel || '').replace(/^\/+/, '');
  return RT ? './' + clean : '/perf/' + clean;
};
const assetUrl = (assetRel) => {
  const clean = String(assetRel || '').replace(/^\/+/, '');
  if (!RT) return '/perf/' + clean;
  if (RT_BUNDLED_ASSETS.has(clean)) return './' + clean;
  if (RT.assetBaseURL && clean.startsWith('assets/')) return new URL(clean.slice('assets/'.length), RT.assetBaseURL).href;
  return './' + clean;
};
const toLocalMatchUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let u;
  try { u = new URL(rawUrl, location.href); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol)) return null;
  const local = u.origin === location.origin ? u.href : null;
  if (!RT) return local;
  const m = /^\/perf\/(quality\/)?play\/(de_[a-z0-9_]+)\/$/.exec(u.pathname);
  if (!m) return local;
  const q = new URLSearchParams(u.search);
  q.set('map', m[2]);
  if (m[1]) q.set('quality', '1');
  return (RT.staticPlayPath || './play.html') + '?' + q.toString();
};
const matchRouteUrl = (mapId, params) => {
  const qs = params instanceof URLSearchParams ? params.toString() : String(params || '');
  if (!RT) return '/perf/play/' + mapId + '/' + (qs ? '?' + qs : '');
  const q = new URLSearchParams(qs);
  q.set('map', mapId);
  return (RT.staticPlayPath || './play.html') + '?' + q.toString();
};

const storageKey = 'duskrain.map-graphics.v1';
const knownMode = mode => Object.hasOwn(modeLabels, mode) ? mode : 'defuse';
const rules = matchModes.modes;
const supportsMode = (map, mode) => mode === 'any'
  ? matchModes.ids.some(id => matchModes.supports(map,id))
  : matchModes.supports(map,knownMode(mode));
const mapPreferences = new Map();
function mapForMode(mode) {
  const preferred = mapPreferences.get(mode) || selected;
  return preferred && supportsMode(preferred, mode) ? preferred : maps.find(map => supportsMode(map, mode));
}
function quickRule() {
  const map = mapForMode(quickMode);
  return quickMode === 'any' && map?.modes?.length === 1 ? map.modes[0] : quickMode;
}
function selectMap(map) {
  if (!map.modes) mapPreferences.delete('any');
  else if (quickMode === 'any') mapPreferences.set('any', map);
  if (map.modes) {
    for (const mode of map.modes) mapPreferences.set(mode, map);
  } else selected = map;
  updateSelectedMap();
  remember();
}
let primary = 'ak47';
const teamLabels = { auto: '自动平衡', T: 'T · 恐怖分子', CT: 'CT · 反恐精英' };
const targetOptionFor = matchModes.target;
const ensureWinTargetParam = (urlStr, target) => {
  if (typeof urlStr !== 'string' || !urlStr || !target) return urlStr;
  const qIdx = urlStr.indexOf('?');
  const base = qIdx >= 0 ? urlStr.slice(0, qIdx) : urlStr;
  const qs = new URLSearchParams(qIdx >= 0 ? urlStr.slice(qIdx + 1) : '');
  if (!qs.has('winTarget')) qs.set('winTarget', String(target));
  return base + '?' + qs.toString();
};
const query = new URLSearchParams(location.search);

const AGENT_SHOWCASE = {
  'ct-sas': { team: 'CT', name: '默认反恐精英 · SAS', en: 'SAS', img: assetUrl('assets/characters-cs2/previews/ct-sas.webp') },
  't-phoenix': { team: 'T', name: '默认恐怖分子 · 凤凰战士', en: 'Phoenix', img: assetUrl('assets/characters-cs2/previews/t-phoenix.webp') },
  'ct-ava': { team: 'CT', name: '特别探员艾娃 · 联邦调查局', en: 'Special Agent Ava | FBI', img: assetUrl('assets/characters-cs2/previews/ct-ava.webp') },
  't-miami': { team: 'T', name: '迈阿密达里尔爵士 · 专业人士', en: 'Sir Bloody Miami Darryl', img: assetUrl('assets/characters-cs2/previews/t-miami.webp') },
  'ct-syfers': { team: 'CT', name: '迈克·赛弗斯 | FBI 狙击手', en: 'Michael Syfers | FBI Sniper', img: assetUrl('assets/characters-cs2/popular/ct-syfers/portrait-d31a4bb10887.webp') },
  'ct-ricksaw': { team: 'CT', name: '海军上尉里克索尔 | 海豹部队', en: 'Lt. Commander Ricksaw | SEAL', img: assetUrl('assets/characters-cs2/popular/ct-ricksaw/portrait-31b70d1a6dbf.webp') },
  'ct-operator': { team: 'CT', name: '特种兵 | FBI 特警', en: 'Operator | FBI SWAT', img: assetUrl('assets/characters-cs2/popular/ct-operator/portrait-c96d669698b2.webp') },
  't-number-k': { team: 'T', name: '老K | 专业人士', en: 'Number K | The Professionals', img: assetUrl('assets/characters-cs2/popular/t-number-k/portrait-2189df87326f.webp') },
  't-silent-darryl': { team: 'T', name: '残酷的达里尔爵士（沉默）', en: 'Sir Bloody Silent Darryl', img: assetUrl('assets/characters-cs2/popular/t-silent-darryl/portrait-a4685d65236d.webp') },
  't-enforcer': { team: 'T', name: '执行者 | 凤凰战士', en: 'Enforcer | Phoenix', img: assetUrl('assets/characters-cs2/popular/t-enforcer/portrait-909fe8d4460e.webp') },
};

let saved = {};
try { saved = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch {}
let quickMode = Object.hasOwn(modeLabels, saved.quickMode) ? saved.quickMode : 'any';
let customMatchType = saved.customMatchType === 'offline' ? 'offline' : 'online';
let customMode = knownMode(saved.customMode);
const customTargets = Object.fromEntries(matchModes.ids.filter(id=>rules[id].quickTarget).map(id=>[
  id, targetOptionFor(id, saved.customTargets?.[id] ?? saved[rules[id].savedTarget]).value
]));
let customTeam = ['auto', 'T', 'CT'].includes(saved.customTeam) ? saved.customTeam : 'auto';
const activeCustomTarget = () => customTargets[customMode];
let customBots = Number.isInteger(saved.customBots) && saved.customBots >= 0 && saved.customBots <= 9 ? saved.customBots : 9;
let customDifficulty = ['easy', 'normal', 'hard', 'vitality'].includes(saved.customDifficulty) ? saved.customDifficulty : 'normal';
let previewFaction = saved.previewFaction === 'T' ? 'T' : 'CT';
const difficultyLabels = { easy: '轻松', normal: '普通', hard: '困难', vitality: 'Vitality 挑战' };
let maps = [];
let selected;
let images = {};
let stageTiles = [];
let modalMapCards = [];
let recommendationRequest = 0;
let controlPlaneEnabled = false;
let activeBackdropLayer = 'A';
let hasActiveBackdrop = false;
let backdropSwapSeq = 0;
let currentBackdropSrc = '';
let heroSwitchSeq = 0;
let heroSwitchTimer = 0;
let currentHeroSrc = '';
const failedFiles = new Set();

function stageJoinTicket(ticket) {
  if (!ticket?.workerWsUrl || !ticket?.joinToken) return;
  try {
    sessionStorage.setItem('cs.join.ticket.v1', JSON.stringify({
      action: ticket.action || 'join',
      roomCode: ticket.roomCode || '',
      mapId: ticket.mapId || '',
      mode: ticket.mode || 'defuse',
      workerId: ticket.workerId || '',
      workerWsUrl: ticket.workerWsUrl,
      joinToken: ticket.joinToken,
      expiresAt: ticket.expiresAt || 0,
    }));
  } catch {}
}

async function postApiJson(path, body) {
  const { response } = await fetchGameApi(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error || '请求失败');
  return data;
}

/* 1. Bilibili Toy SDK Identity & Cloud Progression (Zero-UGC) */
const TOY_ID_KEY = Symbol.for('cs2.toyIdentity');
const toyIdentity = globalThis[TOY_ID_KEY] || new ToyIdentity();
globalThis[TOY_ID_KEY] = toyIdentity;
const syncLobbyViewport = () => {
  const height = Math.max(1, Math.round(globalThis.visualViewport?.height || window.innerHeight || 0));
  if (height > 0) document.documentElement.style.setProperty('--app-height', `${height}px`);
};
syncLobbyViewport();
window.addEventListener('resize', syncLobbyViewport);
window.addEventListener('orientationchange', () => {
  syncLobbyViewport();
  setTimeout(syncLobbyViewport, 180);
});
globalThis.visualViewport?.addEventListener?.('resize', syncLobbyViewport);
const toyContainer = mountToyContainer({ autoLandscapeImmersive: true, onViewportRefresh: syncLobbyViewport });
let lobbyProgressSummary = '';

function readLocalProgressRecord(uid) {
  try {
    const clean = String(uid || 'guest').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    const raw = JSON.parse(localStorage.getItem('cs.progression.v1.' + clean) || 'null');
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function readLocalCareerSummary(uid) {
  try {
    const raw = readLocalProgressRecord(uid);
    if (!raw) return 'Lv.1 · 0 杀';
    const kills = Math.max(0, Math.floor(Number(raw.kills) || 0));
    const headshots = Math.max(0, Math.floor(Number(raw.headshots) || 0));
    const rounds = Math.max(0, Math.floor(Number(raw.rounds) || 0));
    const matches = Math.max(0, Math.floor(Number(raw.matches) || 0));
    const wins = Math.max(0, Math.floor(Number(raw.wins) || 0));
    const bonusXp = Math.max(0, Math.floor(Number(raw.bonusXp) || 0));
    const bio = raw.infection;
    const count = key => Math.max(0, Math.floor(Number(bio?.[key]) || 0));
    const infectionXp = (count('downs') + count('infections') + count('eliminations')) * 25
      + count('headshots') * 15 + count('rounds') * 20;
    const xp = infectionXp + kills * 25 + headshots * 15 + rounds * 20 + matches * 120 + wins * 80 + bonusXp;
    let level = 1, floorXp = 0, stepXp = 600;
    while (level < 30 && xp >= floorXp + stepXp) { floorXp += stepXp; level++; stepXp = Math.round(600 + (level - 1) * 260); }
    return `Lv.${level} · ${kills} 杀 · ${matches} 局`;
  } catch {
    return 'Lv.1 · 0 杀';
  }
}

let latestLobbyMails = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(MAIL_CACHE_KEY) || 'null');
    return Array.isArray(raw?.mails) ? raw.mails : [];
  } catch {
    return [];
  }
})();

let lobbyVideos = [];
let loadingVideos = false;
async function refreshVideoNotices() {
  if (document.hidden || loadingVideos) return;
  loadingVideos = true;
  try {
    const data = await apiJson('/perf/activities.json?self=1');
    if (data.ok && Array.isArray(data.activities)) {
      lobbyVideos = data.activities;
      updateProgressionRedDot();
      window.dispatchEvent(new CustomEvent('cs2-activities-updated', {detail:data.activities}));
    }
  } catch {
    // A temporary outage should not clear an existing notification.
  } finally {
    loadingVideos = false;
  }
}

function updateProgressionRedDot(progressOverride = null) {
  const dot = $('progRedDot');
  const p = progressOverride || readLocalProgressRecord(toyIdentity.uid);
  if (dot) {
    const followed = Boolean(p?.social?.followed);
    const tripled = Boolean(p?.social?.tripled || (p?.social?.liked && p?.social?.coined && p?.social?.favorited));
    const seen = seenVideos(toyIdentity.uid);
    const pending = lobbyVideos.filter(t => !p?.claimedVideoIds?.includes(t.bvid));
    const unread = pending.filter(t => !seen.has(t.bvid)).length;
    const promo = $('stagePromo');
    const task = pending.find(t => t.pinned) || pending.find(t => !seen.has(t.bvid)) || pending[0];
    promo.hidden = !task;
    if (task) {
      promo.dataset.bvid = task.bvid;
      promo.querySelector('[data-promo-label]').textContent =
        task.copy?.lobbyLabel ?? (task.verification === 'self' ? '视频福利' : '视频三连福利');
      promo.querySelector('strong').textContent = task.title;
      promo.querySelector('i').hidden = seen.has(task.bvid);
      const art = promo.querySelector('img');
      const url = task.preview?.startsWith('assets/') ? assetUrl(task.preview) : task.coverURL;
      if (url !== art.getAttribute('src')) {
        art.hidden = !url;
        art.onerror = () => { art.hidden = true; };
        if (url) art.src = url;
        else art.removeAttribute('src');
      }
    }
    dot.hidden = !unread && followed && tripled;
    dot.classList.toggle('video-notice', unread > 0);
    dot.textContent = unread ? (unread > 9 ? '9+' : String(unread)) : '';
    dot.setAttribute('aria-label', unread ? '有 ' + unread + ' 条新活动' : '有未领取福利');
  }
  const caseDot = $('caseRedDot');
  if (caseDot) {
    const casesMap = p?.economy?.cases;
    let total = 0;
    if (casesMap && typeof casesMap === 'object') {
      for (const qty of Object.values(casesMap)) total += Math.max(0, Math.floor(Number(qty) || 0));
    }
    // New accounts with no saved record yet receive 1 starter Pioneer Case on hub init
    const hasPendingStarter = !p || !(Number(p?.economy?.claimedLevel) >= 1);
    caseDot.hidden = total <= 0 && !hasPendingStarter;
  }
}

function computeMailAttentionCount(mails, progress) {
  const readSet = new Set(Array.isArray(progress?.readMailIds) ? progress.readMailIds : []);
  const claimedSet = new Set(Array.isArray(progress?.claimedMailIds) ? progress.claimedMailIds : []);
  let unclaimed = 0;
  let attention = 0;
  for (const mail of Array.isArray(mails) ? mails : []) {
    if (!mail?.id) continue;
    const isUnclaimed = Array.isArray(mail.rewards) && mail.rewards.length > 0 && !claimedSet.has(mail.id);
    const isUnread = !readSet.has(mail.id);
    if (isUnclaimed) unclaimed++;
    if (isUnclaimed || isUnread) attention++;
  }
  return { unclaimed, attention };
}

function updateMailRedDot(progressOverride = null, badgesOverride = null) {
  const badge = $('mailRedDot');
  if (!badge) return;
  const counts = badgesOverride || computeMailAttentionCount(
    latestLobbyMails,
    progressOverride || readLocalProgressRecord(toyIdentity.uid),
  );
  const n = Number(counts?.attention) || 0;
  badge.hidden = n <= 0;
  if (n > 0) {
    badge.classList.toggle('dot-only', false);
    badge.textContent = n > 9 ? '9+' : String(n);
  }
}

async function refreshLobbyMailBadge() {
  try {
    const uid = toyIdentity.uid || '';
    const q = uid ? '?uid=' + encodeURIComponent(uid) : '';
    const data = await apiJson('/perf/mail.json' + q, 3500);
    if (Array.isArray(data?.mails)) {
      latestLobbyMails = data.mails;
      try { localStorage.setItem(MAIL_CACHE_KEY, JSON.stringify({ updatedAt: Date.now(), mails: latestLobbyMails })); } catch {}
    }
  } catch {
    // Keep cached mails if offline.
  }
  updateMailRedDot();
}

function stageRoomPassword(payload) {
  try {
    if (!payload || !payload.password) {
      sessionStorage.removeItem(ROOM_PASSWORD_KEY);
      return;
    }
    sessionStorage.setItem(ROOM_PASSWORD_KEY, JSON.stringify({ ...payload, at: Date.now() }));
  } catch {}
}

function renderToyCard() {
  const s = toyIdentity.state;
  const nameEl = $('toyPlayerName');
  const idEl = $('toyPlayerId');
  const avatarEl = $('toyPlayerAvatar');
  const authBtn = $('toyAuthBtn');
  if (nameEl) nameEl.textContent = s.displayName;
  const careerTag = lobbyProgressSummary || readLocalCareerSummary(s.uid);
  if (idEl) idEl.textContent = s.source === 'toy' && s.authenticated
    ? `B站干员 · ${careerTag}`
    : `本地干员 · ${careerTag}`;
  if (avatarEl) {
    const avatarKey = s.avatar ? `img:${s.avatar}` : `txt:${(s.displayName || '').replace(/^干员#?/, '').trim().slice(0, 1) || 'OP'}`;
    if (avatarEl.dataset.avatarKey !== avatarKey) {
      avatarEl.dataset.avatarKey = avatarKey;
      if (s.avatar) {
        const img = new Image();
        img.src = s.avatar;
        img.alt = '';
        avatarEl.replaceChildren(img);
      } else {
        const span = document.createElement('span');
        span.textContent = (s.displayName || '').replace(/^干员#?/, '').trim().slice(0, 1) || 'OP';
        avatarEl.replaceChildren(span);
      }
    }
  }
  if (authBtn) {
    authBtn.hidden = !(s.inToy && !s.authenticated && !s.previewWithoutId);
    authBtn.disabled = s.status === 'authorizing';
    authBtn.textContent = s.status === 'authorizing' ? '授权中…' : '授权 Toy';
  }
}
toyIdentity.addEventListener('change', () => {
  renderToyCard();
  updateProgressionRedDot();
  void refreshLobbyMailBadge();
  if (toyIdentity.state.inToy && toyIdentity.state.authenticated) {
    void syncLobbyCloudProgression();
  }
});
$('toyAuthBtn')?.addEventListener('click', (e) => { e.stopPropagation(); toyIdentity.authorize(); });
$('toyPlayerCard')?.addEventListener('click', (e) => {
  if (e.target.closest('#toyAuthBtn')) return;
  void openHub('progression');
});
const playerCardEl = $('toyPlayerCard');
if (playerCardEl) { playerCardEl.style.cursor = 'pointer'; playerCardEl.title = '点击查看成长任务与 Toy 云存档'; }
window.addEventListener('cs2-progression-synced', (ev) => {
  lobbyProgressSummary = '';
  const progress = ev?.detail?.progress || null;
  renderToyCard();
  updateProgressionRedDot(progress);
  updateMailRedDot(progress);
  renderHeroAgent(false);
});
window.addEventListener('cs2-activities-seen', () => updateProgressionRedDot());
window.addEventListener('storage', event => {
  if (event.key === videoNoticeKey(toyIdentity.uid)) updateProgressionRedDot();
});
document.addEventListener('visibilitychange', refreshVideoNotices);
setInterval(refreshVideoNotices, 60000);
void refreshVideoNotices();
window.addEventListener('cs2-mail-updated', (ev) => {
  if (Array.isArray(ev?.detail?.mails)) latestLobbyMails = ev.detail.mails;
  updateMailRedDot(null, ev?.detail?.badges || null);
});
renderToyCard();
updateProgressionRedDot();
updateMailRedDot();
toyIdentity.init().then((s) => {
  updateProgressionRedDot();
  void refreshLobbyMailBadge();
  if (s?.inToy && s?.authenticated) void syncLobbyCloudProgression();
});

let lobbyCloudSyncPromise = null;
async function syncLobbyCloudProgression() {
  if (lobbyCloudSyncPromise) return lobbyCloudSyncPromise;
  lobbyCloudSyncPromise = (async () => {
    try {
      if (!hubLoader) hubLoader = import(new URL(staticUrl('assets/lobby-hub.js'), document.baseURI).href);
      const mod = await hubLoader;
      const initProg = mod?.initHubProgression || globalThis.__CS2_LOBBY_HUB__?.initHubProgression;
      if (typeof initProg === 'function') {
        const store = await initProg(toyContainer);
        const updateMeta = () => {
          const c = store.career;
          const p = store.progress;
          lobbyProgressSummary = `Lv.${c.level} · ${p.kills} 杀 · ${p.matches} 局`;
          renderToyCard();
          updateProgressionRedDot(p);
          updateMailRedDot(p);
          renderHeroAgent(false);
        };
        store.addEventListener('change', updateMeta);
        updateMeta();
      }
    } catch {
      lobbyCloudSyncPromise = null;
    }
  })();
  return lobbyCloudSyncPromise;
}

/* 2. Equipped Hero Agent Showcase (Synced Live with Agent Warehouse) */
function readEquippedAgents() {
  try {
    const raw = JSON.parse(localStorage.getItem('dust2.agents.v1') || '{}');
    return {
      CT: AGENT_SHOWCASE[raw?.CT]?.team === 'CT' ? raw.CT : 'ct-sas',
      T: AGENT_SHOWCASE[raw?.T]?.team === 'T' ? raw.T : 't-phoenix',
    };
  } catch {
    return { CT: 'ct-sas', T: 't-phoenix' };
  }
}

function renderHeroAgent(animate = false) {
  const loadout = readEquippedAgents();
  const agent = AGENT_SHOWCASE[loadout[previewFaction]] || AGENT_SHOWCASE['ct-sas'];
  document.body.dataset.faction = previewFaction;
  document.querySelectorAll('[data-preview-faction]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.previewFaction === previewFaction);
  });
  const img = $('heroAgentImg');
  const nameEl = $('heroAgentName');
  const enEl = $('heroAgentEn');
  if (nameEl) nameEl.textContent = agent.name;
  if (enEl) enEl.textContent = agent.en;
  if (!img || currentHeroSrc === agent.img) return;

  currentHeroSrc = agent.img;
  const seq = ++heroSwitchSeq;
  clearTimeout(heroSwitchTimer);

  const applyAndReveal = () => {
    if (seq !== heroSwitchSeq) return;
    let settled = false;
    const finish = () => {
      if (settled || seq !== heroSwitchSeq) return;
      settled = true;
      img.onload = null;
      img.onerror = null;
      const reveal = () => {
        if (seq !== heroSwitchSeq) return;
        img.classList.remove('is-loading', 'switching');
      };
      if (typeof img.decode === 'function') {
        img.decode().then(reveal, reveal);
      } else {
        reveal();
      }
    };
    img.onload = finish;
    img.onerror = finish;
    if (img.dataset.agentSrc !== agent.img) {
      img.dataset.agentSrc = agent.img;
      img.src = agent.img;
    }
    if (img.complete && img.naturalWidth > 0) finish();
  };

  if (animate) {
    img.classList.add('switching');
    heroSwitchTimer = setTimeout(applyAndReveal, 95);
  } else {
    applyAndReveal();
  }
}

document.querySelectorAll('[data-preview-faction]').forEach((btn) => {
  btn.addEventListener('click', () => {
    previewFaction = btn.dataset.previewFaction === 'T' ? 'T' : 'CT';
    renderHeroAgent(true);
    remember();
  });
});
window.addEventListener('cs2-agent-updated', (event) => {
  const team = event?.detail?.agent?.team;
  if (team === 'CT' || team === 'T') previewFaction = team;
  renderHeroAgent(true);
});
renderHeroAgent(false);

/* 3. Live Online Rooms Directory (Docked Full-Height Right Sidebar) */
let pendingLockedRoom = null;
const roomPasswordModal = $('roomPasswordModal');
const roomPasswordInput = $('roomPasswordInput');
const roomPasswordError = $('roomPasswordError');

function openRoomPasswordModal(room) {
  if (!roomPasswordModal || !room) return;
  pendingLockedRoom = room;
  const mapLabel = room.mapNameZh || room.mapName || room.mapId;
  const modeLabel = modeLabels[room.mode] || '对战';
  const meta = $('pwModalRoomMeta');
  if (meta) meta.textContent = `${mapLabel} · ${modeLabel} · 房间 ${room.code}（已设密码，输入正确密码后进入）`;
  if (roomPasswordInput) roomPasswordInput.value = '';
  if (roomPasswordError) { roomPasswordError.hidden = true; roomPasswordError.textContent = ''; }
  roomPasswordModal.hidden = false;
  setTimeout(() => roomPasswordInput?.focus(), 20);
}

function closeRoomPasswordModal() {
  if (!roomPasswordModal || roomPasswordModal.hidden) return;
  roomPasswordModal.hidden = true;
  pendingLockedRoom = null;
}

async function navigateToRoom(room) {
  if (controlPlaneEnabled && room.mode !== 'infection') {
    try {
      const ticket = await postApiJson('/perf/api/rooms/' + encodeURIComponent(room.code) + '/join', {
        playerName: toyIdentity.playerName,
        playerUid: toyIdentity.uid || '',
      });
      stageJoinTicket({ ...ticket, action: 'join' });
      location.assign(toLocalMatchUrl(ticket.joinUrl) || matchRouteUrl(room.mapId, new URLSearchParams({ room: room.code, join: '1', matchMode: room.mode })));
      return;
    } catch {}
  }
  const href = directoryJoinPath(room, 'performance')
    || matchRouteUrl(room.mapId, new URLSearchParams({ room: room.code, join: '1', matchMode: room.mode }));
  location.assign(href);
}

$('closeRoomPasswordModal')?.addEventListener('click', closeRoomPasswordModal);
$('cancelRoomPasswordBtn')?.addEventListener('click', closeRoomPasswordModal);
roomPasswordModal?.addEventListener('click', (event) => {
  if (event.target === roomPasswordModal) closeRoomPasswordModal();
});
$('roomPasswordForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!pendingLockedRoom) return;
  const pw = (roomPasswordInput?.value || '').trim().slice(0, 24);
  if (!pw) {
    if (roomPasswordError) {
      roomPasswordError.textContent = '请输入房间密码。';
      roomPasswordError.hidden = false;
    }
    roomPasswordInput?.focus();
    return;
  }
  const targetRoom = pendingLockedRoom;
  stageRoomPassword({ mode: 'join', mapId: targetRoom.mapId, room: targetRoom.code, password: pw });
  closeRoomPasswordModal();
  await navigateToRoom(targetRoom);
});

const directory = mountRoomDirectory($('onlineRooms'), {
  visible: () => maps.length > 0,
  thumbnail: id => images[id]?.thumbnail ? imageURL(images[id].thumbnail) : null,
  graphics: () => 'performance',
  onJoin: async (event, room) => {
    if (room?.locked) {
      event.preventDefault();
      openRoomPasswordModal(room);
      return;
    }
    stageRoomPassword(null);
    if (!controlPlaneEnabled) return;
    event.preventDefault();
    await navigateToRoom(room);
  },
  onCount: (rooms, humans, cluster) => {
    const statusText = $('serverStatusText');
    if (statusText) {
      if (cluster?.full && cluster?.totalCapacity) {
        statusText.textContent = `全服满载 · ${humans}/${cluster.totalCapacity} 人在线`;
      } else if (rooms > 0) {
        const cap = cluster?.totalCapacity ? `/${cluster.totalCapacity}` : '';
        statusText.textContent = `${humans}${cap} 人在线 · ${rooms} 个活跃房间`;
      } else {
        statusText.textContent = '服务在线 · 实时联网';
      }
    }
    refreshQuickJoin();
    refreshMapActivity();
  },
});

/* 4. Folded Custom Room Modal Controls */
const customModal = $('customModal');
let lastFocusedBeforeModal = null;

function openCustomModal() {
  if (!customModal) return;
  closeReportModal();
  lastFocusedBeforeModal = document.activeElement;
  if (quickRule() !== 'any') customMode = quickRule();
  if (!rules[customMode].offline) customMatchType = 'online';
  syncCustomUI();
  customModal.hidden = false;
  $('closeCustomModal')?.focus();
}
function closeCustomModal() {
  if (!customModal || customModal.hidden) return;
  customModal.hidden = true;
  if (selected) setStageMapVisual(mapForMode(quickMode));
  if (lastFocusedBeforeModal?.isConnected) lastFocusedBeforeModal.focus?.({ preventScroll: true });
}

/* 4b. Recent Match Player Report Modal Controls */
const MAP_ZH_FALLBACK = {
  de_dust2: '炙热沙城 II',
  de_mirage: '荒漠迷城',
  de_inferno: '炼狱小镇',
  de_nuke: '核子危机',
  de_overpass: '死亡游乐园',
  de_ancient: '远古遗迹',
  de_anubis: '阿努比斯',
  de_train: '列车停放站',
  de_vertigo: '殒命大厦',
};
const reportModal = $('reportModal');
const reportPlayerListEl = $('reportPlayerList');
const reportEmptyStateEl = $('reportEmptyState');
const reportRecentCountEl = $('reportRecentCount');
const reportSearchInput = $('reportSearchInput');
// Older cached lobby markup only contains the input. Fill in missing controls only.
const reportSearchBtn = $('reportSearchBtn') || document.createElement('button');
const reportSearchStatus = $('reportSearchStatus') || document.createElement('div');
if (reportSearchInput && !reportSearchBtn.id) {
  reportSearchBtn.id = 'reportSearchBtn';
  reportSearchBtn.className = 'cs-chip';
  reportSearchBtn.type = 'button';
  reportSearchBtn.textContent = '搜索';
  reportSearchInput.after(reportSearchBtn);
}
if (reportSearchInput && !reportSearchStatus.id) {
  reportSearchStatus.id = 'reportSearchStatus';
  reportSearchStatus.setAttribute('role', 'status');
  reportSearchInput.setAttribute('aria-describedby', reportSearchStatus.id);
  reportSearchInput.parentElement.after(reportSearchStatus);
}
let reportFilter = '';
const reportSearch = reportSearchInput && bindCheckedText({
  scene: 'report_search', input: reportSearchInput, button: reportSearchBtn, status: reportSearchStatus,
  apply(text) {
    setReportFilter(text.toLowerCase());
  },
});
const reportSelectedCardEl = $('reportSelectedCard');
const reportReasonGridEl = $('reportReasonGrid');
const reportReasonCountEl = $('reportReasonCount');
const reportNoteInput = $('reportNoteInput');
const reportNoteCountEl = $('reportNoteCount');
const reportFeedbackEl = $('reportFeedback');
const reportSubmitBtn = $('reportSubmitBtn');

let reportRecentCache = [];
let reportReportedMap = {};
let reportSelectedKey = '';
let reportSelectedReasons = new Set();
let reportSubmission = null;

function mapNameZhFor(mapId) {
  const fromCatalog = maps.find((m) => m.id === mapId);
  return fromCatalog?.nameZh || MAP_ZH_FALLBACK[mapId] || mapId || '未知地图';
}

function setReportFeedback(text, kind = '') {
  if (!reportFeedbackEl) return;
  if (!text) {
    reportFeedbackEl.hidden = true;
    reportFeedbackEl.textContent = '';
    reportFeedbackEl.className = 'cs-report-feedback';
    return;
  }
  reportFeedbackEl.textContent = text;
  reportFeedbackEl.className = 'cs-report-feedback' + (kind ? ` is-${kind}` : '');
  reportFeedbackEl.hidden = false;
}

function matchesReportFilter(entry) {
  if (!reportFilter) return true;
  return [entry.name, entry.room, entry.mapId, mapNameZhFor(entry.mapId)]
    .some(value => value.toLowerCase().includes(reportFilter));
}

function setReportFilter(value) {
  reportFilter = value;
  setReportFeedback('');
  renderReportPlayerList();
  renderReportSelectedCard();
  renderReportReasonChips();
  syncReportSubmitState();
}

function getSelectedEncounter() {
  return reportRecentCache.find(e => e.key === reportSelectedKey && matchesReportFilter(e)) || null;
}

function syncReportSubmitState() {
  const target = getSelectedEncounter();
  const already = target ? Boolean(reportReportedMap[target.key]) : false;
  if (reportReasonCountEl) reportReasonCountEl.textContent = `已选 ${reportSelectedReasons.size} 项`;
  if (reportNoteInput) reportNoteInput.readOnly = !target || !!reportSubmission;
  if (reportSearchInput) reportSearchInput.readOnly = !!reportSubmission;
  if (reportNoteCountEl && reportNoteInput) {
    reportNoteCountEl.textContent = `${reportNoteInput.value.length} / ${MAX_REPORT_NOTE_LEN}`;
  }
  if (!reportSubmitBtn) return;
  if (reportSubmission) {
    reportSubmitBtn.disabled = true;
    reportSubmitBtn.textContent = '提交中…';
  } else if (already) {
    reportSubmitBtn.disabled = true;
    reportSubmitBtn.textContent = '已举报 ✓';
  } else {
    reportSubmitBtn.disabled = !target || reportSelectedReasons.size === 0;
    reportSubmitBtn.textContent = '提交举报 →';
  }
}

function renderReportReasonChips() {
  if (!reportReasonGridEl) return;
  const target = getSelectedEncounter();
  const already = target ? Boolean(reportReportedMap[target.key]) : false;
  const nodes = REPORT_REASONS.map((r) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cs-report-reason' + (reportSelectedReasons.has(r.id) ? ' active' : '');
    btn.dataset.reason = r.id;
    btn.setAttribute('aria-pressed', String(reportSelectedReasons.has(r.id)));
    btn.disabled = !target || already || !!reportSubmission;
    const title = document.createElement('strong');
    title.textContent = r.label;
    const desc = document.createElement('small');
    desc.textContent = r.desc;
    btn.append(title, desc);
    btn.addEventListener('click', () => {
      if (reportSelectedReasons.has(r.id)) {
        reportSelectedReasons.delete(r.id);
      } else if (reportSelectedReasons.size < MAX_REPORT_REASONS) {
        reportSelectedReasons.add(r.id);
      }
      renderReportReasonChips();
      syncReportSubmitState();
    });
    return btn;
  });
  reportReasonGridEl.replaceChildren(...nodes);
}

function renderReportSelectedCard() {
  if (!reportSelectedCardEl) return;
  const target = getSelectedEncounter();
  if (!target) {
    reportSelectedCardEl.className = 'cs-report-selected is-empty';
    const hint = document.createElement('span');
    hint.className = 'cs-report-selected-hint';
    hint.textContent = '请先选择一名最近遇到的玩家';
    reportSelectedCardEl.replaceChildren(hint);
    return;
  }
  const stats = formatCombatSummary(target);
  const already = reportReportedMap[target.key];
  reportSelectedCardEl.className = 'cs-report-selected';
  const head = document.createElement('div');
  head.className = 'cs-report-selected-head';
  const nm = document.createElement('strong');
  nm.textContent = target.name;
  head.append(nm);
  if (already) {
    const badge = document.createElement('span');
    badge.className = 'cs-rp-done';
    badge.textContent = already.reportId ? `已举报 · ${already.reportId}` : '已举报 ✓';
    head.append(badge);
  }
  const sub = document.createElement('div');
  sub.className = 'cs-report-selected-sub';
  const relLabel = target.team && target.myTeam ? (target.team === target.myTeam ? '同队' : '对手') : '';
  sub.textContent = [
    relLabel,
    mapNameZhFor(target.mapId),
    modeLabels[target.mode] || '对战',
    `房间 ${target.room}`,
    `K/D/A ${stats.kills}/${stats.deaths}/${stats.assists}`,
    `爆头 ${stats.hsPct}%`,
  ].filter(Boolean).join(' · ');
  reportSelectedCardEl.replaceChildren(head, sub);
}

function renderReportPlayerList() {
  if (!reportPlayerListEl || !reportEmptyStateEl) return;
  const q = reportFilter;
  const filtered = reportRecentCache.filter(matchesReportFilter);
  if (reportRecentCountEl) {
    reportRecentCountEl.textContent = q
      ? `${filtered.length} / ${reportRecentCache.length} 人`
      : `${reportRecentCache.length} 人`;
  }
  if (filtered.length === 0) {
    reportPlayerListEl.replaceChildren();
    reportPlayerListEl.hidden = true;
    reportEmptyStateEl.hidden = false;
    const titleEl = reportEmptyStateEl.querySelector('strong');
    const descEl = reportEmptyStateEl.querySelector('p');
    if (reportRecentCache.length > 0 && q) {
      if (titleEl) titleEl.textContent = '没有匹配的玩家记录';
      if (descEl) descEl.textContent = '请更换关键词，或清空搜索框查看最近 7 天内的全部对局遭遇。';
    } else {
      if (titleEl) titleEl.textContent = '暂无可举报的近期对局记录';
      if (descEl) descEl.textContent = '完成或参与一局在线联机对战后，同局遇到的真人队友和对手会自动记录在这里，方便返回大厅后随时举报异常玩家。';
    }
    return;
  }

  reportEmptyStateEl.hidden = true;
  reportPlayerListEl.hidden = false;
  const now = Date.now();
  const cards = filtered.map((entry) => {
    const isSelected = entry.key === reportSelectedKey;
    const reported = Boolean(reportReportedMap[entry.key]);
    const stats = formatCombatSummary(entry);
    const isEnemy = entry.team && entry.myTeam && entry.team !== entry.myTeam;
    const suspect = stats.kills >= 8 && (stats.hsPct >= 75 || stats.kd >= 5);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cs-report-player' + (isSelected ? ' active' : '') + (reported ? ' is-reported' : '');
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(isSelected));

    const top = document.createElement('div');
    top.className = 'cs-rp-top';
    const nameWrap = document.createElement('div');
    nameWrap.className = 'cs-rp-name-wrap';
    const nameEl = document.createElement('span');
    nameEl.className = 'cs-rp-name';
    nameEl.textContent = entry.name;
    nameWrap.append(nameEl);
    if (entry.team && entry.myTeam) {
      const rel = document.createElement('span');
      rel.className = 'cs-rp-rel' + (isEnemy ? ' is-enemy' : '');
      rel.textContent = isEnemy ? '对手' : '同队';
      nameWrap.append(rel);
    }
    top.append(nameWrap);
    if (reported) {
      const done = document.createElement('span');
      done.className = 'cs-rp-done';
      done.textContent = '已举报 ✓';
      top.append(done);
    } else {
      const timeEl = document.createElement('span');
      timeEl.className = 'cs-rp-time';
      timeEl.textContent = formatRelativeEncounterTime(entry.lastSeenAt, now);
      top.append(timeEl);
    }

    const meta = document.createElement('div');
    meta.className = 'cs-rp-meta';
    meta.textContent = `${mapNameZhFor(entry.mapId)} · ${modeLabels[entry.mode] || '对战'} · 房间 ${entry.room}`;

    const statsRow = document.createElement('div');
    statsRow.className = 'cs-rp-stats';
    const kdaPill = document.createElement('span');
    kdaPill.className = 'cs-rp-pill';
    kdaPill.textContent = `K/D/A ${stats.kills}/${stats.deaths}/${stats.assists}`;
    const kdPill = document.createElement('span');
    kdPill.className = 'cs-rp-pill' + (suspect && stats.kd >= 5 ? ' is-suspect' : '');
    kdPill.textContent = `KD ${stats.kd}`;
    const hsPill = document.createElement('span');
    hsPill.className = 'cs-rp-pill' + (suspect && stats.hsPct >= 75 ? ' is-suspect' : '');
    hsPill.textContent = `爆头 ${stats.hsPct}%`;
    statsRow.append(kdaPill, kdPill, hsPill);

    btn.append(top, meta, statsRow);
    btn.addEventListener('click', () => {
      if (reportSubmission) return;
      reportSelectedKey = entry.key;
      reportSelectedReasons = new Set();
      if (reportNoteInput) reportNoteInput.value = '';
      setReportFeedback('');
      renderReportPlayerList();
      renderReportSelectedCard();
      renderReportReasonChips();
      syncReportSubmitState();
    });
    return btn;
  });
  reportPlayerListEl.replaceChildren(...cards);
}

function openReportModal() {
  if (!reportModal || reportSubmission) return;
  closeCustomModal();
  closeRoomPasswordModal();
  lastFocusedBeforeModal = document.activeElement;
  reportRecentCache = readRecentPlayers();
  reportReportedMap = readReportedTargets();
  const firstUnreported = reportRecentCache.find((e) => !reportReportedMap[e.key]);
  reportSelectedKey = firstUnreported?.key || reportRecentCache[0]?.key || '';
  reportSelectedReasons = new Set();
  reportSearch?.cancel();
  reportFilter = '';
  reportSearchBtn.disabled = false;
  if (reportSearchInput) reportSearchInput.value = '';
  reportSearchStatus.textContent = '';
  if (reportNoteInput) reportNoteInput.value = '';
  setReportFeedback('');
  renderReportPlayerList();
  renderReportSelectedCard();
  renderReportReasonChips();
  syncReportSubmitState();
  reportModal.hidden = false;
  $('closeReportModal')?.focus();
}

function closeReportModal() {
  if (!reportModal || reportModal.hidden) return;
  reportSearch?.cancel();
  if (!reportSubmission?.sent) reportSubmission = null;
  reportModal.hidden = true;
  if (lastFocusedBeforeModal?.isConnected) lastFocusedBeforeModal.focus?.({ preventScroll: true });
}

async function checkReportNote(text, current) {
  if (!text) return '';
  const warning = await checkToyText('report_note', text, current);
  return warning ? warning + '也可清空补充说明后提交。' : '';
}

async function submitPlayerReport() {
  const target = getSelectedEncounter();
  if (!target || reportSelectedReasons.size === 0 || reportSubmission) return;
  if (reportSearchBtn.disabled) {
    setReportFeedback('请等待搜索完成，再确认举报对象。', 'warn');
    return;
  }
  const submission = {sent:false};
  reportSubmission = submission;
  reportSearchBtn.disabled = true;
  const current = () => reportSubmission === submission && !reportModal.hidden;
  setReportFeedback('');
  renderReportReasonChips();
  syncReportSubmitState();

  try {
    const note = (reportNoteInput?.value || '').trim().slice(0, MAX_REPORT_NOTE_LEN);
    if (note) setReportFeedback('正在检测补充说明…');
    const warning = await checkReportNote(note, current);
    if (!current()) return;
    if (warning) {
      setReportFeedback(warning, 'warn');
      return;
    }
    setReportFeedback('');
    const stats = formatCombatSummary(target);
    const identityToken = await toyIdentity.getIdentityToken({ timeoutMs: 1200 }).catch(() => null);
    if (!current()) return;
    submission.sent = true;
    const payload = {
      reporterUid: toyIdentity.uid || '',
      reporterName: toyIdentity.playerName || '',
      ...(identityToken ? { identityToken } : {}),
      targetPlayerId: target.playerId,
      targetName: target.name,
      room: target.room,
      mapId: target.mapId,
      mode: target.mode,
      reasons: [...reportSelectedReasons],
      note,
      stats: {
        kills: stats.kills,
        deaths: stats.deaths,
        assists: stats.assists,
        headshots: stats.headshots,
      },
    };
    let response = null;
    if (target.nodeOrigin) {
      try {
        response = await fetch(target.nodeOrigin + '/perf/api/reports', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          cache: 'no-store',
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        response = null;
      }
    }
    if (!response || response.status >= 500) {
      const res = await fetchGameApi('/perf/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        cache: 'no-store',
        timeoutMs: 5000,
      });
      response = res.response;
    }
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.ok) {
      reportReportedMap = markTargetReported(target.key, data.reportId || '');
      reportSelectedReasons = new Set();
      if (reportNoteInput) reportNoteInput.value = '';
      setReportFeedback(
        `举报已受理（编号 ${data.reportId || '已登记'}）。系统已关联该局战绩与服务端反作弊数据进行核查，感谢维护公平竞技！`,
        'success',
      );
      renderReportPlayerList();
      renderReportSelectedCard();
    } else if (response.status === 409 || data.code === 'ALREADY_REPORTED') {
      reportReportedMap = markTargetReported(target.key, data.reportId || '');
      setReportFeedback(data.message || '你近期已经举报过该玩家，系统已受理无需重复提交。', 'warn');
      renderReportPlayerList();
      renderReportSelectedCard();
    } else {
      setReportFeedback(data.message || '提交失败，请稍后重试。', 'error');
    }
  } catch {
    setReportFeedback('网络连接失败，请稍后重试。', 'error');
  } finally {
    if (reportSubmission === submission) {
      reportSubmission = null;
      reportSearchBtn.disabled = false;
      renderReportReasonChips();
      syncReportSubmitState();
    }
  }
}

$('reportNavBtn')?.addEventListener('click', () => {
  globalThis.__CS2_LOBBY_HUB__?.closeHub();
  openReportModal();
});
$('closeReportModal')?.addEventListener('click', closeReportModal);
reportModal?.addEventListener('click', (event) => {
  if (event.target === reportModal) closeReportModal();
});
reportSearchInput?.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.repeat) return;
  event.preventDefault();
  void reportSearch.submit();
});
reportSearchInput?.addEventListener('input', () => {
  if (reportFilter) setReportFilter('');
});
reportNoteInput?.addEventListener('input', syncReportSubmitState);
reportSubmitBtn?.addEventListener('click', () => { void submitPlayerReport(); });
window.addEventListener('pageshow', () => {
  if (reportModal && !reportModal.hidden) {
    reportRecentCache = readRecentPlayers();
    reportReportedMap = readReportedTargets();
    renderReportPlayerList();
    renderReportSelectedCard();
  }
});

$('openCustomModal')?.addEventListener('click', openCustomModal);
$('openCustomFromBar')?.addEventListener('click', openCustomModal);
$('closeCustomModal')?.addEventListener('click', closeCustomModal);
customModal?.addEventListener('click', (event) => {
  if (event.target === customModal) closeCustomModal();
});
document.addEventListener('keydown', (event) => {
  if (event.code === 'Escape') {
    if (roomPasswordModal && !roomPasswordModal.hidden) {
      event.preventDefault();
      closeRoomPasswordModal();
    } else if (reportModal && !reportModal.hidden) {
      event.preventDefault();
      closeReportModal();
    } else if (customModal && !customModal.hidden) {
      event.preventDefault();
      closeCustomModal();
    }
  }
});
if (location.hash === '#custom' || location.hash === '#maps') openCustomModal();

/* 5. Lazy-Loaded Armory, Agents, Skins & Settings Modals right on Homepage */
let hubLoader = null;
async function openHub(panel, triggerBtn) {
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    closeCustomModal();
    closeReportModal();
    if (!hubLoader) {
      hubLoader = import(new URL(staticUrl('assets/lobby-hub.js'), document.baseURI).href);
    }
    const mod = await hubLoader;
    const opener = mod?.openHubPanel || globalThis.__CS2_LOBBY_HUB__?.openHubPanel;
    if (typeof opener !== 'function') throw new Error('lobby-hub entrypoint unavailable');
    await opener(panel, triggerBtn?.dataset.bvid, toyContainer);
  } catch (err) {
    console.error('Failed to open hub panel:', err);
    hubLoader = null;
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}
$('stagePromo').addEventListener('click', event => openHub('progression', event.currentTarget));
document.querySelectorAll('[data-hub]').forEach((btn) => {
  btn.addEventListener('click', () => openHub(btn.dataset.hub, btn));
});
document.querySelector('[data-tab-home]')?.addEventListener('click', () => {
  closeCustomModal();
  closeReportModal();
  globalThis.__CS2_LOBBY_HUB__?.closeHub();
});

async function json(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function remember() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      map: selected?.id || 'de_dust2',
      mode: 'performance',
      quickMode,
      primary,
      customMatchType,
      customMode,
      customTargets,
      ...Object.fromEntries(matchModes.ids.filter(id=>rules[id].savedTarget).map(id=>[rules[id].savedTarget,customTargets[id]])),
      customTeam,
      customBots,
      customDifficulty,
      previewFaction,
    }));
  } catch {}
}

function imageURL(file) {
  if (typeof file !== 'string' || !/^[a-z0-9][a-z0-9_.-]*\.(webp|avif|jpe?g|png)$/i.test(file) || failedFiles.has(file)) return null;
  const base = staticUrl('mode-previews/' + file);
  return RT ? base : base + '?v=pbr3';
}

/* 6. Dual-Layer Crossfade Living Map Stage */
function setStageMapVisual(map) {
  if (!map) return;
  if ($('stageMapZh')) $('stageMapZh').textContent = map.nameZh;
  if ($('stageMapEn')) $('stageMapEn').textContent = map.name;
  if ($('stageMapSize')) {
    $('stageMapSize').textContent = map.modes && rules[map.modes[0]] ? rules[map.modes[0]].info.label+' · '+modeLabels[map.modes[0]] : Number.isFinite(map.gzipBytes)
      ? `极速加载 · ${(map.gzipBytes / 1e6).toFixed(1)} MB`
      : '5v5 经典地图';
  }
  const file = images[map.id]?.performance;
  const url = imageURL(file) || staticUrl('radars/' + map.id + '.png');
  if (url === currentBackdropSrc) return;
  currentBackdropSrc = url;

  const nextLayer = !hasActiveBackdrop ? 'A' : (activeBackdropLayer === 'A' ? 'B' : 'A');
  const incoming = nextLayer === 'A' ? $('backdropA') : $('backdropB');
  const outgoing = nextLayer === 'A' ? $('backdropB') : $('backdropA');
  if (!incoming || !outgoing) return;

  const seq = ++backdropSwapSeq;
  let settled = false;
  const commit = () => {
    if (settled || seq !== backdropSwapSeq) return;
    settled = true;
    incoming.onload = null;
    incoming.onerror = null;
    const reveal = () => {
      if (seq !== backdropSwapSeq) return;
      incoming.classList.add('active');
      outgoing.classList.remove('active');
      activeBackdropLayer = nextLayer;
      hasActiveBackdrop = true;
    };
    if (typeof incoming.decode === 'function') {
      incoming.decode().then(reveal, reveal);
    } else {
      reveal();
    }
  };

  incoming.onload = commit;
  incoming.onerror = () => {
    if (settled || seq !== backdropSwapSeq) return;
    settled = true;
    incoming.onload = null;
    incoming.onerror = null;
    if (file) failedFiles.add(file);
    const fallbackUrl = staticUrl('radars/' + map.id + '.png');
    if (url !== fallbackUrl) {
      currentBackdropSrc = '';
      setStageMapVisual(map);
    }
  };

  if (incoming.dataset.backdropSrc === url && incoming.complete && incoming.naturalWidth > 0) {
    commit();
    return;
  }
  incoming.dataset.backdropSrc = url;
  incoming.src = url;
  if (incoming.complete && incoming.naturalWidth > 0) commit();
}

/* 7. Quick Join Recommendation */
function renderQuickJoinUI(rec) {
  if ($("quickJoinBtn").disabled) return;
  const title = $('quickJoinTitle');
  const hint = $('quickJoinHint');
  if (!rec || !title || !hint) return;
  if (rec.action === 'full' || rec.clusterFull) {
    title.textContent = rec.unavailable ? '当前模式暂不可用' : '全服人数已满 · 暂缓进局';
    hint.textContent = rec.message || '所有战区节点已达上限，请稍后再试';
    return;
  }
  if (rec.action === 'join' && rec.room) {
    const r = rec.room;
    const mapLabel = r.mapNameZh || r.mapName || r.mapId;
    const modeLabel = modeLabels[r.mode] || '对战';
    const targetTag = matchModes.targetTag(r.mode,r.winTarget);
    const regionLabel = formatBroadRegion(r.nodeLabel, r.nodeId);
    const nodeTag = regionLabel ? `${regionLabel} · ` : '';
    title.textContent = `快速加入 · ${mapLabel}`;
    hint.textContent = `${nodeTag}${modeLabel}${targetTag} · ${r.humans}/${r.capacity} 真人 · 满员自动换房`;
  } else {
    const mapObj = maps.find(m => m.id === rec.mapId) || selected;
    const mapLabel = mapObj?.nameZh || '炙热沙城 II';
    const modeKey = knownMode(rec.mode);
    const modeLabel = modeLabels[modeKey] || '竞技爆破';
    const opt = targetOptionFor(modeKey, rec.winTarget || rules[modeKey].quickTarget);
    const regionLabel = formatBroadRegion(rec.nodeLabel, rec.nodeId);
    const nodeTag = regionLabel ? `${regionLabel} · ` : '';
    title.textContent = `快速开战 · ${mapLabel}`;
    hint.textContent = `${nodeTag}秒开「${modeLabel} · ${opt.label}」新战局 · ${opt.sub}`;
  }
}

async function refreshQuickJoin() {
  const request = ++recommendationRequest;
  const preferredMap = mapForMode(quickMode)?.id || 'de_dust2';
  const params = new URLSearchParams({ mode: quickRule(), preferredMap });
  try {
    const rec = await apiJson('/perf/quick-join.json?' + params);
    if (request !== recommendationRequest) return;
    if (rec?.joinUrl) {
      rec.joinUrl = toLocalMatchUrl(rec.joinUrl);
      if (rec.action === 'create') {
        const modeKey = knownMode(rec.mode);
        const qt = rules[modeKey].quickTarget;
        rec.winTarget = qt;
        rec.joinUrl = ensureWinTargetParam(rec.joinUrl, qt);
      }
    }
    renderQuickJoinUI(rec);
  } catch {
    if (request !== recommendationRequest || $('quickJoinBtn').disabled) return;
    $('quickJoinTitle').textContent = '重试联机';
    $('quickJoinHint').textContent = '暂时无法连接，可先进入人机练习';
  }
}

async function refreshMapActivity() {
  try {
    const data = await apiJson('/perf/rooms.json');
    const counts = new Map();
    for (const room of data.rooms || []) {
      const prev = counts.get(room.mapId) || { rooms: 0, humans: 0 };
      prev.rooms += 1;
      prev.humans += room.humans || 0;
      counts.set(room.mapId, prev);
    }
    for (const tile of stageTiles) {
      const badge = tile.querySelector('.tile-live');
      if (!badge) continue;
      const info = counts.get(tile.dataset.map);
      badge.hidden = !info;
      if (info) badge.textContent = `${info.humans}人`;
    }
    for (const card of modalMapCards) {
      const badge = card.querySelector('.cs-map-live');
      if (!badge) continue;
      const info = counts.get(card.dataset.map);
      badge.hidden = !info;
      if (info) badge.textContent = `${info.humans} 人`;
    }
  } catch {}
}

/* 8. Custom Room Modal Controls (Zero Dropdowns) */
function renderCustomBotPips() {
  const container = $('customBotPips');
  if (!container) return;
  container.innerHTML = '';
  for (let i = 1; i <= 9; i++) {
    const pip = document.createElement('button');
    pip.type = 'button';
    pip.className = i <= customBots ? 'filled' : '';
    pip.setAttribute('aria-label', `${i} 名人机`);
    pip.onclick = () => {
      customBots = customBots === i ? i - 1 : i;
      syncCustomUI();
      remember();
    };
    container.append(pip);
  }
}

function syncCustomUI() {
  document.querySelectorAll('[data-custom-match-type]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.customMatchType === customMatchType);
  });
  document.querySelectorAll('[data-custom-mode]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.customMode === customMode);
  });
  document.querySelectorAll('[data-custom-team]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.customTeam === customTeam);
  });
  document.querySelectorAll('[data-custom-bots]').forEach(btn => {
    btn.classList.toggle('active', Number(btn.dataset.customBots) === customBots);
  });
  document.querySelectorAll('[data-custom-difficulty]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.customDifficulty === customDifficulty);
  });
  const map = mapForMode(customMode);
  const rule = rules[customMode];
  const automatic = !!rule.autoRoster;
  $('customModal').classList.toggle('auto-roster', automatic);
  syncModeMaps(modalMapCards, customMode);
  $('customMapGrid').classList.toggle('single-map', modalMapCards.filter(card => !card.hidden).length === 1);
  document.querySelector('[data-custom-match-type="offline"]').closest('.cs-field').hidden = !rule.offline;
  $('customWinTargetField').hidden = !rule.options.length;
  for (const field of [ $('customBotMinus').closest('.cs-field'), document.querySelector('[data-custom-team]').closest('.cs-field')]) field.hidden = automatic;
  $('primaryField').hidden = !map?.primaryWeapons;
  if (map?.primaryWeapons?.length) {
    if (!map.primaryWeapons.includes(primary)) primary=map.primaryWeapons[0];
    $('primaryChoices').replaceChildren(...map.primaryWeapons.map(id => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cs-seg' + (id === primary ? ' active' : '');
      button.textContent = id.toUpperCase();
      button.onclick = () => { primary = id; syncCustomUI(); remember(); };
      return button;
    }));
  }
  const targetOpts = rule.options;
  const curTarget = activeCustomTarget();
  const curOpt = targetOptionFor(customMode, curTarget);
  const targetLabel = $('customWinTargetLabel');
  if (targetLabel) targetLabel.textContent = rule.targetLabel || '';
  const timeNote = $('customTimeLimitNote');
  if (timeNote && targetOpts.length) timeNote.textContent = rule.fixedRounds ? `打满 ${curTarget} 回合 · 平局计入总回合数` : `房间上限 ${curOpt.timeMinutes} 分钟 · 超时按比分结算`;
  const targetRow = $('customWinTargetRow');
  if (targetRow) {
    targetRow.replaceChildren(...targetOpts.map(opt => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cs-seg cs-seg-target' + (opt.value === curTarget ? ' active' : '');
      btn.dataset.customTarget = String(opt.value);
      const st = document.createElement('strong');
      st.textContent = opt.label;
      const sm = document.createElement('small');
      sm.textContent = opt.sub;
      btn.append(st, sm);
      btn.addEventListener('click', () => {
        customTargets[customMode] = opt.value;
        syncCustomUI();
        remember();
      });
      return btn;
    }));
  }
  const diffField = $('customDifficultyField');
  if (diffField) diffField.hidden = customMatchType !== 'offline';
  const pwField = $('customPasswordField');
  if (pwField) pwField.hidden = customMatchType === 'offline';
  const minus = $('customBotMinus'), plus = $('customBotPlus');
  if (minus) minus.disabled = customBots <= 0;
  if (plus) plus.disabled = customBots >= 9;
  renderCustomBotPips();
  const readout = $('customBotsReadout');
  if (readout) {
    readout.textContent = customBots === 0
      ? '0 名 · 1v1 单挑'
      : customBots === 9
        ? '9 名 · 5v5 满员'
        : `${customBots} 名人机`;
  }
  const launchBtn = $('customLaunchBtn');
  if (launchBtn) {
    launchBtn.textContent = customMatchType === 'offline' ? '开始人机练习 →' : '创建并进入 →';
  }
  if (map) {
    const modeTag = customMatchType === 'offline'
      ? `离线人机 (${difficultyLabels[customDifficulty] || '普通'})`
      : '在线联机';
    const hasPw = customMatchType !== 'offline' && Boolean(($('customRoomPassword')?.value || '').trim());
    const pwTag = hasPw ? ' · 已设密码' : '';
    const summary=[modeTag,map.nameZh,modeLabels[customMode],curOpt.label+(curOpt.timeMinutes?' / '+curOpt.timeMinutes+'分钟':'')];
    if(!automatic) summary.push(teamLabels[customTeam],customBots+' 名人机');
    if(map.primaryWeapons?.length) summary.push(primary.toUpperCase());
    $('customLaunchSummary').textContent=summary.join(' · ')+pwTag;
  }
}

function syncModeMaps(cards, mode) {
  const map = mapForMode(mode);
  cards.forEach((card,i) => {
    card.hidden = !supportsMode(maps[i], mode);
    const active = card.dataset.map === map?.id;
    card.classList.toggle('active', active);
    card.setAttribute('aria-pressed', String(active));
    if (active && cards === stageTiles) card.scrollIntoView({inline:'nearest',block:'nearest'});
  });
}
function updateSelectedMap() {
  const map = mapForMode(quickMode);
  if (!map) return;
  setStageMapVisual(map);
  if ($('commandSelectedMap')) $('commandSelectedMap').textContent = '首选地图：' + map.nameZh;
  syncModeMaps(stageTiles,quickMode);
  syncMapPager();
  for (const id of ['quickOfflineBtn','quickOfflineMobile','offlineFromError']) if ($(id)) $(id).hidden = !rules[knownMode(quickRule())].offline;
  syncCustomUI();
  refreshQuickJoin();
  $('announce').textContent = '已选择 ' + map.nameZh;
}

const mapStrip = $('stageMapStrip');
const nextPage = $('nextMapPage');
function syncMapPager() {
  nextPage.hidden = mapStrip.scrollWidth <= mapStrip.clientWidth + (nextPage.hidden ? 0 : nextPage.offsetWidth + 5);
  const atEnd = mapStrip.scrollLeft + mapStrip.clientWidth >= mapStrip.scrollWidth - 2;
  nextPage.textContent = atEnd ? '‹' : '›';
  nextPage.setAttribute('aria-label', atEnd ? '返回首组地图' : '查看下一组地图');
}
mapStrip.addEventListener('scroll', syncMapPager, {passive:true});
new ResizeObserver(syncMapPager).observe(mapStrip);
nextPage.onclick = () => {
  const start = mapStrip.getBoundingClientRect().left;
  const next = stageTiles.find(tile => tile.getBoundingClientRect().right > start + mapStrip.clientWidth + 2);
  mapStrip.scrollTo({left: next ? mapStrip.scrollLeft + next.getBoundingClientRect().left - start : 0, behavior:'smooth'});
};

function buildMapUI() {
  stageTiles = maps.map(map => {
    const btn = document.createElement('button');
    btn.className = 'stage-map-tile';
    btn.type = 'button';
    btn.dataset.map = map.id;
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    const thumb = imageURL(images[map.id]?.thumbnail);
    const useRadar = () => { img.onerror = null; img.src = staticUrl('radars/' + map.id + '.png'); };
    if (thumb) { img.onerror = useRadar; img.src = thumb; } else useRadar();
    const live = document.createElement('span');
    live.className = 'tile-live';
    live.hidden = true;
    const name = document.createElement('strong');
    name.textContent = map.nameZh;
    btn.append(img, live, name);
    btn.addEventListener('click', () => {
      selectMap(map);
    });
    return btn;
  });
  mapStrip.replaceChildren(...stageTiles);
  syncMapPager();

  modalMapCards = maps.map(map => {
    const btn = document.createElement('button');
    btn.className = 'cs-map-card';
    btn.type = 'button';
    btn.dataset.map = map.id;
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    const thumb = imageURL(images[map.id]?.thumbnail);
    const useRadar = () => { img.onerror = null; img.className = 'is-radar'; img.src = staticUrl('radars/' + map.id + '.png'); };
    if (thumb) { img.onerror = useRadar; img.src = thumb; } else useRadar();
    const live = document.createElement('span');
    live.className = 'cs-map-live';
    live.hidden = true;
    const name = document.createElement('strong');
    name.textContent = map.nameZh;
    const en = document.createElement('small');
    en.textContent = map.name;
    btn.append(img, live, name, en);
    btn.addEventListener('mouseenter', () => setStageMapVisual(map));
    btn.addEventListener('click', () => {
      selectMap(map);
    });
    return btn;
  });
  $('customMapGrid')?.replaceChildren(...modalMapCards);
}

/* 9. Event Bindings */
function syncQuickModePills() {
  document.querySelectorAll('[data-quick-mode]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.quickMode === quickMode);
  });
}
function renderModes(available) {
  const quick = document.querySelector('.command-mode-pills');
  const custom = $('customModeChoices');
  const option = (mode, compact) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    if(compact){
      btn.className = 'cmd-pill';
      btn.dataset.quickMode = mode;
      btn.textContent = modeLabels[mode] || '不限模式';
      btn.onclick = () => {
        quickMode = mode;
        syncQuickModePills();
        remember();
        updateSelectedMap();
      };
    }else{
      btn.className = 'cs-choice';
      btn.dataset.customMode = mode;
      const title = document.createElement('strong'), hint = document.createElement('small');
      title.textContent = modeLabels[mode];
      hint.textContent = rules[mode].summary;
      btn.append(title,hint);
      btn.onclick = () => {
        customMode = mode;
        if (!rules[mode].offline) customMatchType = 'online';
        syncCustomUI();
        remember();
      };
    }
    return btn;
  };
  quick.replaceChildren(...['any',...available].map(id=>option(id,true)));
  custom.replaceChildren(...available.map(id=>option(id,false)));
  for(const row of [quick,custom]){
    row.classList.toggle('has-extra-mode',available.length>2);
    row.style.setProperty('--mode-count', String(row.childElementCount));
  }
  syncQuickModePills();
}

function launchQuickOffline() {
  if (!rules[knownMode(quickRule())].offline) return;
  const mode = knownMode(quickRule());
  const bots = customBots > 0 ? customBots : 9;
  const map=mapForMode(mode);
  if(!map)return;
  const params=matchModes.createParams(mode,map,{primary,bots,team:customTeam || 'auto'});
  params.set('offline','1');
  params.set('difficulty',customDifficulty || 'normal');
  location.assign(matchRouteUrl(map.id, params));
}

$('quickOfflineBtn')?.addEventListener('click', launchQuickOffline);
$('quickOfflineMobile')?.addEventListener('click', launchQuickOffline);
$('offlineFromError')?.addEventListener('click', launchQuickOffline);

document.querySelectorAll('[data-custom-match-type]').forEach(btn => {
  btn.addEventListener('click', () => {
    customMatchType = btn.dataset.customMatchType === 'offline' ? 'offline' : 'online';
    if (customMatchType === 'offline' && customBots === 0) customBots = 9;
    syncCustomUI();
    remember();
  });
});
document.querySelectorAll('[data-custom-difficulty]').forEach(btn => {
  btn.addEventListener('click', () => {
    customDifficulty = btn.dataset.customDifficulty;
    if (customDifficulty === 'vitality' && customBots < 5) customBots = 5;
    syncCustomUI();
    remember();
  });
});
document.querySelectorAll('[data-custom-team]').forEach(btn => {
  btn.addEventListener('click', () => { customTeam = btn.dataset.customTeam; syncCustomUI(); remember(); });
});
document.querySelectorAll('[data-custom-bots]').forEach(btn => {
  btn.addEventListener('click', () => { customBots = Number(btn.dataset.customBots); syncCustomUI(); remember(); });
});
$('customBotMinus')?.addEventListener('click', () => { if (customBots > 0) { customBots--; syncCustomUI(); remember(); } });
$('customBotPlus')?.addEventListener('click', () => { if (customBots < 9) { customBots++; syncCustomUI(); remember(); } });
$('customRoomPassword')?.addEventListener('input', () => syncCustomUI());

$('customLaunchBtn')?.addEventListener('click', async () => {
  const map = mapForMode(customMode);
  if (!map) return;
  const btn = $('customLaunchBtn');
  const winTarget = activeCustomTarget();
  const params = matchModes.createParams(customMode,map,{primary,target:winTarget,bots:customBots,team:customTeam});
  if(!rules[customMode].offline) customMatchType='online';
  if (customMatchType === 'offline') {
    stageRoomPassword(null);
    params.set('offline', '1');
    params.set('difficulty', customDifficulty || 'normal');
    location.assign(matchRouteUrl(map.id, params));
    return;
  }
  const customPassword = ($('customRoomPassword')?.value || '').trim().slice(0, 24);
  if (customPassword) {
    stageRoomPassword({ mode: 'create', mapId: map.id, password: customPassword });
    if (!rules[customMode].standard) params.set('locked','1');
  } else {
    stageRoomPassword(null);
  }
  if (controlPlaneEnabled && customMode !== 'infection') {
    if (btn) btn.disabled = true;
    try {
      const ticket = await postApiJson('/perf/api/rooms', {
        mapId: map.id,
        mode: customMode,
        winTarget,
        visibility: 'public',
        playerName: toyIdentity.playerName,
        playerUid: toyIdentity.uid || '',
      });
      stageJoinTicket({ ...ticket, action: 'create' });
      params.set('room', ticket.roomCode);
      location.assign(matchRouteUrl(map.id, params));
      return;
    } catch {
      // Fall through to local/gateway route if control plane rejected.
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  location.assign(matchRouteUrl(map.id, params));
});

$('quickJoinBtn')?.addEventListener('click', async () => {
  const btn = $('quickJoinBtn');
  const mode = quickMode;
  const preferredMap = mapForMode(quickMode)?.id || 'de_dust2';
  stageRoomPassword(null);
  const changed = () => mode !== quickMode || preferredMap !== (mapForMode(quickMode)?.id || 'de_dust2');
  btn.disabled = true;
  $('quickJoinTitle').textContent = '正在匹配…';
  $('quickJoinHint').textContent = '正在查询可用房间';
  try {
    if (controlPlaneEnabled && quickRule() !== 'infection') {
      const ticket = await postApiJson('/perf/api/quick-join', {
        mode: quickRule(),
        preferredMap,
        playerName: toyIdentity.playerName,
        playerUid: toyIdentity.uid || '',
      }).catch(() => null);
      if (changed()) return;
      const ticketPath = toLocalMatchUrl(ticket?.joinUrl);
      if (ticketPath) {
        stageJoinTicket(ticket);
        const modeKey = knownMode(ticket.mode);
        const targetUrl = ticket.action === 'create'
          ? ensureWinTargetParam(ticketPath, rules[modeKey].quickTarget)
          : ticketPath;
        location.assign(targetUrl);
        return;
      }
    }
    const params = new URLSearchParams({ mode: quickRule(), preferredMap });
    const fresh = await apiJson('/perf/quick-join.json?' + params).catch(() => null);
    if (changed()) return;
    if (fresh?.action === 'full' || fresh?.clusterFull) {
      btn.disabled = false;
      renderQuickJoinUI(fresh);
      return;
    }
    const freshPath = toLocalMatchUrl(fresh?.joinUrl);
    if (freshPath) {
      const modeKey = knownMode(fresh.mode);
      const targetUrl = fresh.action === 'create'
        ? ensureWinTargetParam(freshPath, rules[modeKey].quickTarget)
        : freshPath;
      location.assign(targetUrl);
      return;
    }
    $('quickJoinTitle').textContent = '连接失败 · 点击重试';
    $('quickJoinHint').textContent = '未能获取房间，可先进入人机练习';
  } finally {
    btn.disabled = false;
    if (changed()) refreshQuickJoin();
  }
});

async function load() {
  $('loading').hidden = false;
  $('problem').hidden = true;
  try {
    const [catalog, entries, previews, health] = await Promise.all([
      json(staticUrl('catalog.json')),
      apiJson('/perf/graphics.json').catch(() => null),
      json(staticUrl('mode-previews/previews.json')).catch(() => ({ maps: {} })),
      apiJson('/perf/health').catch(() => ({})),
    ]);
    controlPlaneEnabled = health?.controlPlane === true;
    const routes = new Map((entries?.maps || []).map(route => [route.id, route]));
    images = previews.maps || {};
    maps = catalog.maps
      .filter(map => !map.modes || routes.has(map.id))
      .filter(map => /^de_[a-z0-9_]+$/.test(map.id) && (RT || routes.get(map.id)?.performanceURL))
      .map(map => ({
        ...map,
        performanceURL: matchRouteUrl(map.id, ''),
        ...(routes.get(map.id) || {}),
      }));
    maps = matchModes.lobbyOrder(maps, RT?.bundledMaps);
    if (!maps.length) throw new Error('empty');
    selected = [query.get('map'), saved.map, 'de_dust2'].map(id => maps.find(map => !map.modes && map.id === id)).find(Boolean) || maps[0];
    for (const map of maps) {
      if (map.preview) images[map.id] = { thumbnail:map.preview, performance:map.cover || map.preview };
      if (map.primaryWeapons?.includes(saved.primary)) primary = saved.primary;
    }
    const available = matchModes.available(maps);
    if (!available.length) throw Error('No playable modes');
    if (available.includes(query.get('mode'))) quickMode = query.get('mode');
    if (quickMode!=='any' && !available.includes(quickMode)) quickMode = 'any';
    if (!available.includes(customMode)) customMode = available[0];
    if (!rules[customMode].offline) customMatchType = 'online';
    renderModes(available);
    directory.syncVisibility();
    buildMapUI();
    updateSelectedMap();
    refreshMapActivity();
  } catch {
    $('problem').hidden = false;
  } finally {
    $('loading').hidden = true;
  }
}

$('retry')?.addEventListener('click', load);
load();

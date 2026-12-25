import { infectionMaps, matchModes } from '../shared/match-modes.js';
import {PERFORMANCE_MAPS} from '../shared/performance-map-pool.js';
import {ToyIdentity} from '../scripts/maps/mode-ui/toy-identity.js';
import {upgradeSelect} from './tactical-select.js';
import {getStaticRuntime,lobbyHref} from '../shared/static-runtime.js';
import '../scripts/maps/mode-ui/portal-theme.css';
import './portal-room.css';

export function mountPortalRoom(id, graphicsMode) {
  const map = PERFORMANCE_MAPS.find(item => item.id === id);
  const rt = getStaticRuntime();
  const staticBase = rel => rt ? new URL('./' + rel.replace(/^\/+/, ''), document.baseURI).href : ('/perf/' + rel.replace(/^\/+/, ''));
  const library = lobbyHref();
  for (const link of document.querySelectorAll('[data-map-library]')) {
    link.href = library;
    link.textContent = '对战大厅';
  }

  // Set the first visible loading frame before importing the match and role assets.
  if (Object.hasOwn(infectionMaps, id)) {
    const arena = infectionMaps[id];
    const loading = document.getElementById('loading-screen');
    loading.querySelector('.wordmark').href = library;
    loading.querySelector('.loading-tactical img')?.remove();
    loading.querySelector('h1').textContent = arena.name.toUpperCase();
    loading.querySelector('.loading-location').textContent = arena.nameZh;
    loading.querySelector('.loading-map-title p').textContent = '占领高台，守住通道。最后三名队员可变身守卫。';
    loading.querySelector('#loading-mode').textContent = matchModes.labels.infection + ' · 16 人';
    loading.querySelector('#loading-team').textContent = '随机感染';
    loading.querySelector('#loading-weapon').textContent = '准备装备';
    loading.querySelector('#loading-tip').textContent = '枪击可以暂时击倒感染者，近战可永久淘汰。';
    const cover = staticBase('mode-previews/' + (arena.cover || arena.preview));
    loading.style.setProperty('--loading-map-cover', 'url("' + cover + '")');
    return;
  }
  if (!map) return;
  const menu = document.querySelector('#menu');
  document.body.classList.add('portal-room');
  document.documentElement.style.background = '#10191e';

  const header = menu.querySelector('.menu-header');
  const brand = header.querySelector('.wordmark');
  brand.className = 'portal-brand';
  brand.href = library;
  brand.setAttribute('aria-label', '随时随地CS，返回对战大厅');
  brand.innerHTML = '<span class="portal-mark" aria-hidden="true"><svg viewBox="0 0 64 64" fill="none" focusable="false"><path d="M16 3.5H48L60.5 16V48L48 60.5H16L3.5 48V16L16 3.5Z" fill="#12151a" stroke="#eef0f2" stroke-opacity="0.26" stroke-width="2"/><path d="M5.4 17.4L17.4 5.4H27" stroke="#d4a857" stroke-width="2.4"/><path d="M58.6 46.6L46.6 58.6H37" stroke="#d4a857" stroke-width="2.4"/><rect x="30.8" y="7" width="2.4" height="5.4" fill="#d4a857"/><rect x="30.8" y="51.6" width="2.4" height="5.4" fill="#d4a857"/><path d="M30 19.5H19L13.5 25V39L19 44.5H30V38.6H21.6L19.4 36.4V27.6L21.6 25.4H30V19.5Z" fill="#eef0f2"/><path d="M50.5 19.5H38.2L33.5 24.2V31.2L37.4 34.9H44.6V38.6H33.5V44.5H45.8L50.5 39.8V32.8L46.6 29.1H39.4V25.4H50.5V19.5Z" fill="#d4a857"/></svg></span><span class="portal-wordmark"><strong>随时随地<em>CS</em></strong><small>TACTICAL 5V5</small></span>';
  const loadingBrand = document.querySelector('#loading-screen .loading-header .wordmark');
  loadingBrand.replaceWith(brand.cloneNode(true));
  document.querySelector('#loading-screen .loading-map-title .eyebrow').textContent = 'DEPLOYMENT // 加载战局';
  const loadHeading = document.querySelector('#loading-screen .loading-map-title h1');
  if (loadHeading) loadHeading.textContent = map.name.toUpperCase();
  const loadLocation = document.querySelector('#loading-screen .loading-location');
  if (loadLocation) loadLocation.textContent = map.nameZh;
  const loadDesc = document.querySelector('#loading-screen .loading-map-title > p');
  if (loadDesc) loadDesc.textContent = map.nameZh + ' · 5v5 联网战术对战';
  const loadRadar = document.querySelector('#loading-screen .loading-tactical img');
  if (loadRadar) {
    loadRadar.src = staticBase('radars/' + map.id + '.png');
    loadRadar.alt = map.name + ' 战术地图';
  }
  const loadMode = document.getElementById('loading-mode');
  if (loadMode) {
    const modeParam = new URLSearchParams(location.search).get('matchMode');
    loadMode.textContent = modeParam === 'deathmatch' ? '团队死斗' : '竞技爆破';
  }
  header.querySelector('#menu-play-tab').textContent = '房间设置';

  const main = menu.querySelector('.menu-content');
  const title = document.createElement('div');
  title.className = 'portal-page-heading';
  title.innerHTML = '<div><span class="portal-eyebrow">CUSTOM MATCH // ROOM SETUP</span><h1>房间设置</h1></div><a><span aria-hidden="true">‹</span> 返回大厅</a>';
  title.querySelector('a').href = library;
  main.before(title);

  const online = document.createElement('a');
  online.href = library;
  online.className = 'portal-online-link';
  online.textContent = '对战大厅';
  header.querySelector('.main-nav').append(online);

  const hero = main.querySelector('.map-showcase');
  const rules = hero.querySelector('.map-rules');
  hero.replaceChildren();
  hero.removeAttribute('aria-labelledby');
  hero.setAttribute('aria-label', map.nameZh + ' · 5v5 在线对战');
  hero.innerHTML = '<div class="portal-map-art"><img alt=""><span class="portal-mode"></span><div class="portal-map-caption"><div class="portal-map-zh"></div><h2 lang="en"></h2></div></div>';
  hero.querySelector('.portal-mode').textContent = '5V5 联网战术对战';
  hero.querySelector('.portal-map-zh').textContent = map.nameZh;
  hero.querySelector('h2').textContent = map.name;
  hero.append(rules);

  const cover = staticBase('mode-previews/' + map.id + '-performance.webp');
  const picture = hero.querySelector('img');
  picture.addEventListener('error', () => {
    picture.classList.add('portal-radar');
    picture.src = staticBase('radars/' + map.id + '.png');
  }, {once: true});
  picture.src = cover;
  document.documentElement.style.setProperty('--loading-map-cover', 'url("' + cover + '")');

  const card = main.querySelector('.match-card');
  card.querySelector('.match-heading').hidden = true;
  card.querySelector('label[for="map-style"]').hidden = true;
  card.querySelector('#home-match-title').textContent = '自建对局配置';

  const nicknameWrap = card.querySelector('[data-operator-slot]');
  if (nicknameWrap) {
    const nicknameInput = nicknameWrap.querySelector('#nickname');
    if (nicknameInput) {
      nicknameInput.hidden = true;
      nicknameInput.readOnly = true;
    }
    const label = nicknameWrap.querySelector('label') || document.createElement('span');
    label.className = 'field-label';
    label.textContent = '当前干员身份（Toy SDK 自动同步）';
    if (!label.parentElement) nicknameWrap.append(label);
    const opBadge = document.createElement('div');
    opBadge.className = 'portal-operator-badge';
    opBadge.innerHTML = '<div class="portal-op-avatar" id="portalOpAvatar"><span>OP</span></div><div class="portal-op-info"><strong id="portalOpName">干员读取中…</strong><small id="portalOpId">干员档案</small></div><button type="button" id="portalToyAuth" class="portal-op-auth" hidden>授权 Toy</button>';
    nicknameWrap.append(opBadge);

    const toyKey = Symbol.for('cs2.toyIdentity');
    const toy = globalThis[toyKey] || new ToyIdentity();
    globalThis[toyKey] = toy;
    const syncToy = () => {
      const s = toy.state;
      if (nicknameInput) nicknameInput.value = s.displayName;
      const nameEl = opBadge.querySelector('#portalOpName');
      const idEl = opBadge.querySelector('#portalOpId');
      const avEl = opBadge.querySelector('#portalOpAvatar');
      const btnEl = opBadge.querySelector('#portalToyAuth');
      if (nameEl) nameEl.textContent = s.displayName;
      if (idEl) idEl.textContent = s.source === 'toy' && s.authenticated ? 'B站 Toy 身份 · 已授权' : '本地干员 · 试玩模式';
      if (avEl) {
        if (s.avatar) {
          const img = new Image();
          img.src = s.avatar;
          img.alt = '';
          avEl.replaceChildren(img);
        } else {
          const span = document.createElement('span');
          span.textContent = (s.displayName || '').replace(/^干员#?/, '').trim().slice(0, 1) || 'OP';
          avEl.replaceChildren(span);
        }
      }
      if (btnEl) {
        btnEl.hidden = !(s.inToy && !s.authenticated);
        btnEl.disabled = s.status === 'authorizing';
      }
    };
    toy.addEventListener('change', syncToy);
    opBadge.querySelector('#portalToyAuth')?.addEventListener('click', () => toy.authorize());
    syncToy();
    toy.init();
  }

  // Hide UGC free-text room-code input row (players join via Online Lobby or invite link).
  const joinRow = card.querySelector('.join-row');
  if (joinRow) joinRow.hidden = true;

  // Replace native <select> dropdowns (#mode, #bots, #home-bot-difficulty) with Valorant tactical controls.
  const modeSelect = card.querySelector('#mode');
  if (modeSelect) upgradeSelect(modeSelect, { variant: 'cards' });
  const botsSelect = card.querySelector('#bots');
  if (botsSelect) upgradeSelect(botsSelect, { variant: 'stepper' });
  const diffSelect = card.querySelector('#home-bot-difficulty');
  if (diffSelect) upgradeSelect(diffSelect, { variant: 'pills' });

  document.title = map.nameZh + ' · 随时随地CS';
}

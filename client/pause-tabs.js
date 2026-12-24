import { mobileDevice, deviceTypeSummary, setStoredDeviceType, subscribeDeviceType } from './device-profile.js';

export function showMatchEntry(menu, context, title = '准备就绪') {
  menu.dataset.entry = 'first';
  menu.querySelector('#pause-title').textContent = title;
  menu.querySelector('#pause-context').textContent = context;
  menu.querySelector('#resume-button').firstChild.textContent = '进入战场 ';
  menu.hidden = false;
}

export function mountPauseDevices(resume, { toast, onChange, onSelect }) {
  const pauseDeviceRow=document.createElement('div');
  pauseDeviceRow.id='pause-device-row';
  pauseDeviceRow.className='pause-device-row';
  pauseDeviceRow.innerHTML=`<span class="pause-device-label">设备类型</span><div class="pause-device-pills" role="group" aria-label="切换设备类型"><button type="button" data-device-mode="auto">自动识别</button><button type="button" data-device-mode="desktop">电脑键鼠</button><button type="button" data-device-mode="mobile">手机触屏</button></div>`;
  resume.after(pauseDeviceRow);
  function sync() {
    const info = deviceTypeSummary();
    for (const btn of pauseDeviceRow.querySelectorAll('[data-device-mode]')) {
      const selected = btn.dataset.deviceMode === info.mode;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    }
  }
  pauseDeviceRow.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-device-mode]');
    if (!btn) return;
    const mode = setStoredDeviceType(btn.dataset.deviceMode);
    onSelect?.();
    toast(mode === 'desktop' ? '已切换为「电脑键鼠」· 点击进入战场锁定鼠标'
      : mode === 'mobile' ? '已切换为「手机 / 平板触屏」· 点击进入战场启用虚拟摇杆'
      : `已恢复「${deviceTypeSummary().statusText}」`);
  });
  subscribeDeviceType(() => {
    sync();
    onChange?.();
  });
  sync();
}

const PAUSE_TAB_ICONS = {
  quick: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/><circle cx="6" cy="4.5" r="1.4" fill="currentColor"/><circle cx="10.5" cy="8" r="1.4" fill="currentColor"/><circle cx="5" cy="11.5" r="1.4" fill="currentColor"/></svg>',
  arsenal: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3.5" width="12" height="9" rx="1"/><path d="M2 6.8h12M6.2 6.8v2.2h3.6V6.8"/></svg>',
  match: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="6" cy="5.5" r="2.2"/><path d="M2 12.5c.5-2 2.1-3 4-3s3.5 1 4 3"/><circle cx="11.5" cy="6.2" r="1.6"/><path d="M11 9.6c1.5.2 2.7 1.1 3.1 2.9"/></svg>',
  video: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="2.5" width="13" height="9" rx="1"/><path d="M5.5 14h5M8 11.5V14"/></svg>',
  audio: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 6h2.8L9 3v10l-3.7-3H2.5V6z"/><path d="M11.5 5.5a3.5 3.5 0 0 1 0 5M13.3 3.8a6 6 0 0 1 0 8.4"/></svg>',
  mouse: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="4" y="1.5" width="8" height="13" rx="4"/><path d="M8 1.5v4.5"/></svg>',
  crosshair: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="3.5"/><path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3"/></svg>',
  keys: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="3.5" width="13" height="9" rx="1"/><path d="M4 6.5h1.5M7.2 6.5h1.5M10.5 6.5H12M4.5 9.5h7"/></svg>',
  bots: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="4.5" width="10" height="8" rx="1.5"/><path d="M8 2v2.5M6 8.5h.01M10 8.5h.01M6 10.8h4"/></svg>',
};

const ARSENAL_META = {
  'game-loadout': { title: '装备携带', sub: 'CT / T 武器槽位' },
  'game-skins': { title: '皮肤库', sub: '枪械涂装与手套' },
  'game-agents': { title: '探员仓库', sub: '更换干员外观' },
  'game-cases': { title: '开箱工坊', sub: '免钥匙开启武器箱' },
  'game-progression': { title: '成长福利', sub: '等级与社交奖励' },
  'game-music': { title: '音乐盒', sub: 'MVP 与局内音效' },
};

/**
 * Reorganizes the in-match #pause-menu into a two-column Modern Warfare tabbed
 * control center matching the out-of-game #settings-menu, while preserving every
 * existing DOM ID, control binding, and the compact first-entry screen.
 */
export function mountPauseTabs({ pauseMenu, settingsUI, quickOnly = false }) {
  const card = pauseMenu?.querySelector('.pause-card');
  if (!card || card.dataset.tabbed === '1') {
    return { activateTab: () => {} };
  }
  card.dataset.tabbed = '1';

  const eyebrow = card.querySelector('.eyebrow');
  const title = card.querySelector('#pause-title');
  const context = card.querySelector('#pause-context');
  const resumeBtn = card.querySelector('#resume-button');
  const entryHint = card.querySelector('#pause-entry-hint');
  const fallbackBtn = card.querySelector('#resume-fallback-button');
  const deviceRow = card.querySelector('#pause-device-row');
  const fullscreenRow = card.querySelector('#desktop-fullscreen-row');
  const settingsBox = card.querySelector('.settings');
  const utilityRow = card.querySelector('.utility-row');
  const hostBots = card.querySelector('#host-bot-controls');
  const pauseActions = card.querySelector('.pause-actions');
  const shortcutNote = card.querySelector('#pause-shortcut-note');

  const gameSettingsBtn = utilityRow?.querySelector('#game-settings') || null;
  const roomOpenBtn = utilityRow?.querySelector('.room-open') || null;
  const diagBtn = pauseActions?.querySelector('.diagnostics-button') || null;

  // 1. Header
  const head = document.createElement('header');
  head.className = 'pause-head';
  const headLeft = document.createElement('div');
  headLeft.className = 'pause-head-title';
  if (eyebrow) headLeft.append(eyebrow);
  const titleRow = document.createElement('div');
  titleRow.className = 'pause-title-row';
  if (title) titleRow.append(title);
  if (context) titleRow.append(context);
  headLeft.append(titleRow);
  head.append(headLeft);
  if (resumeBtn) head.append(resumeBtn);

  // Entry fallback banner (visible when pointer lock needs fallback)
  const entryBanner = document.createElement('div');
  entryBanner.className = 'pause-entry-banner';
  if (entryHint) entryBanner.append(entryHint);
  if (fallbackBtn) entryBanner.append(fallbackBtn);

  // 2. Two-column body (sidebar tabs + focused right panels)
  const body = document.createElement('div');
  body.className = 'pause-body';

  const nav = document.createElement('nav');
  nav.className = 'pause-tabs';
  nav.setAttribute('aria-label', '对局菜单功能分区');

  const matchGroup = document.createElement('div');
  matchGroup.className = 'nav-section';
  matchGroup.innerHTML = `<span class="nav-section-title">对局控制</span>`;

  const tabButtons = new Map();
  for (const [id, label] of [
    ['quick', '快捷设置'],
    ['arsenal', '战备仓库'],
    ['match', '房间与对局'],
  ]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    if (quickOnly && id !== 'quick') continue;
    btn.dataset.pauseTab = id;
    btn.className = id === 'quick' ? 'selected' : '';
    btn.innerHTML = `<i class="tab-icon" aria-hidden="true">${PAUSE_TAB_ICONS[id]}</i><span>${label}</span>`;
    btn.onclick = () => activateTab(id);
    matchGroup.append(btn);
    tabButtons.set(id, btn);
  }
  nav.append(matchGroup);

  const settingsGroup = document.createElement('div');
  settingsGroup.className = 'nav-section';
  settingsGroup.innerHTML = `<span class="nav-section-title">完整设置</span>`;

  // Reuse existing #game-settings button as the first direct settings tab so existing IDs/scripts always work
  if (gameSettingsBtn && quickOnly) settingsGroup.append(gameSettingsBtn);
  else if (gameSettingsBtn) {
    gameSettingsBtn.type = 'button';
    gameSettingsBtn.className = 'pause-settings-jump';
    gameSettingsBtn.dataset.pauseSettingsTab = 'video';
    gameSettingsBtn.innerHTML = `<i class="tab-icon" aria-hidden="true">${PAUSE_TAB_ICONS.video}</i><span>画面与画质</span><em class="tab-arrow" aria-hidden="true">↗</em>`;
    settingsGroup.append(gameSettingsBtn);
  }

  for (const [tabId, label, iconKey] of [
    ['audio', '声音与音乐', 'audio'],
    ['mouse', '鼠标灵敏度', 'mouse'],
    ['crosshair', '准星工坊', 'crosshair'],
    ['keys', '键盘按键', 'keys'],
    [mobileDevice() ? 'touch' : 'bots', mobileDevice() ? '触屏操控' : '人机难度', 'bots'],
  ]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pause-settings-jump';
    if (quickOnly && tabId === 'bots') continue;
    btn.dataset.pauseSettingsTab = tabId;
    btn.innerHTML = `<i class="tab-icon" aria-hidden="true">${PAUSE_TAB_ICONS[iconKey]}</i><span>${label}</span><em class="tab-arrow" aria-hidden="true">↗</em>`;
    btn.onclick = () => settingsUI?.open?.(tabId);
    settingsGroup.append(btn);
  }
  nav.append(settingsGroup);

  // Right panels container
  const scroll = document.createElement('div');
  scroll.className = 'pause-scroll';

  // Panel 1: Quick Controls (default)
  const quickPanel = document.createElement('section');
  quickPanel.dataset.pausePanel = 'quick';
  quickPanel.innerHTML = `<div class="pause-panel-head"><h3>快捷设置</h3><span>局内实时生效</span></div>`;

  // Split .settings nicely into two focused cards: 操控与音量 + 画面与设备
  const controlsCard = document.createElement('div');
  controlsCard.className = 'pause-group pause-quick-controls-group';
  controlsCard.innerHTML = `<h4>操控与音量</h4>`;

  const displayCard = document.createElement('div');
  displayCard.className = 'pause-group pause-quick-display-group';
  displayCard.innerHTML = `<h4>画面与设备</h4>`;

  if (settingsBox) {
    // Move sens & volume labels to controlsCard, visual style & texture to displayCard
    const children = Array.from(settingsBox.children);
    for (const child of children) {
      if (child.querySelector('#sensitivity-range, #sensitivity, #volume')) {
        controlsCard.append(child);
      } else {
        displayCard.append(child);
      }
    }
    settingsBox.remove();
  }

  const deviceCard = document.createElement('div');
  deviceCard.className = 'pause-group pause-device-group';
  deviceCard.innerHTML = `<h4 class="pause-only-paused">设备与全屏</h4>`;
  if (deviceRow) deviceCard.append(deviceRow);
  if (fullscreenRow) deviceCard.append(fullscreenRow);

  quickPanel.append(controlsCard, displayCard, deviceCard);

  // Panel 2: Arsenal / Loadout / Skins / Cases
  const arsenalPanel = document.createElement('section');
  arsenalPanel.dataset.pausePanel = 'arsenal';
  arsenalPanel.hidden = true;
  arsenalPanel.innerHTML = `<div class="pause-panel-head"><h3>战备仓库</h3><span>装备、皮肤、探员与开箱</span></div>`;
  const arsenalGrid = document.createElement('div');
  arsenalGrid.className = 'pause-arsenal-grid';
  for (const id of ['game-loadout', 'game-skins', 'game-agents', 'game-cases', 'game-progression', 'game-music']) {
    const btn = utilityRow?.querySelector('#' + id);
    if (!btn) continue;
    const meta = ARSENAL_META[id];
    btn.classList.add('pause-arsenal-card');
    btn.innerHTML = `<strong>${meta.title}</strong><small>${meta.sub}</small>`;
    arsenalGrid.append(btn);
  }
  arsenalPanel.append(arsenalGrid);
  if (utilityRow) utilityRow.remove();

  // Panel 3: Match & Room Management
  const matchPanel = document.createElement('section');
  matchPanel.dataset.pausePanel = 'match';
  matchPanel.hidden = true;
  matchPanel.innerHTML = `<div class="pause-panel-head"><h3>房间与对局</h3><span>阵营切换、人机与诊断</span></div>`;

  if (roomOpenBtn) {
    const roomGroup = document.createElement('div');
    roomGroup.className = 'pause-group';
    roomGroup.innerHTML = `<h4>阵营与成员</h4>`;
    roomOpenBtn.classList.add('pause-wide-btn');
    roomOpenBtn.textContent = '切换阵营 / 查看房间成员 →';
    roomGroup.append(roomOpenBtn);
    matchPanel.append(roomGroup);
  }
  if (hostBots) {
    hostBots.classList.add('pause-group');
    matchPanel.append(hostBots);
  }
  if (diagBtn) {
    const diagGroup = document.createElement('div');
    diagGroup.className = 'pause-group';
    diagGroup.innerHTML = `<h4>故障排查</h4>`;
    diagBtn.classList.add('pause-wide-btn');
    diagGroup.append(diagBtn);
    matchPanel.append(diagGroup);
  }

  scroll.append(quickPanel, arsenalPanel, matchPanel);
  body.append(nav, scroll);

  // 3. Persistent Footer
  const footer = document.createElement('footer');
  footer.className = 'pause-footer';
  if (shortcutNote) {
    if (!quickOnly) shortcutNote.textContent = 'Esc 返回 · 推荐按 C 蹲下防误关';
    footer.append(shortcutNote);
  }
  if (pauseActions) footer.append(pauseActions);

  card.replaceChildren(head, entryBanner, body, footer);

  function activateTab(name) {
    const valid = ['quick', 'arsenal', 'match'].includes(name) ? name : 'quick';
    for (const [id, btn] of tabButtons) {
      btn.classList.toggle('selected', id === valid);
    }
    quickPanel.hidden = valid !== 'quick';
    arsenalPanel.hidden = valid !== 'arsenal';
    matchPanel.hidden = valid !== 'match';
    scroll.scrollTop = 0;
  }

  return { activateTab };
}

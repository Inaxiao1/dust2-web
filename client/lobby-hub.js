import '../shared/compat-polyfill.js';
import arenaCss from './lobby-arena.css?inline';
import interfaceCss from './interface.css?inline';
import controlsCss from './controls.css?inline';
import agentsCss from './agents.css?inline';
import loadoutCss from './loadout-menu.css?inline';
import skinsCss from './skins.css?inline';
import progressionCss from './progression.css?inline';
import casesCss from './cases.css?inline';
import mailCss from './mail.css?inline';
import mwDesignSystemCss from './mw-design-system.css?inline';
import touchControlsCss from './touch-controls.css?inline';
import touchLayoutEditorCss from './touch-layout-editor.css?inline';
import { preferences } from './persistence.js';
import { getSharedToyProgress } from './toy-cloud-progress.js';
import { initDownloadOrigin } from './download-origin.js';
import { DEFAULT_CROSSHAIR, DEFAULT_SENSITIVITY, normalizeCrosshair, normalizeMousePrefs } from '../shared/cs2-settings.js';
import { shouldTryUnadjustedPointerLock, shouldTryPointerRawUpdate } from '../shared/touch-input.js';
import { normalizeVideo, viewportSize } from '../shared/video-settings.js';
import { normalizeBotDifficulty } from '../shared/bot-difficulty.js';
import { normalizeClarity, normalizeFlatScale } from '../shared/render-quality.js';
import { GameControls } from './controls.js';
import { Crosshair } from './crosshair.js';
import { mountSettings } from './settings-ui.js';
import { mountBotSettings } from './bot-settings.js';
import { mountFrameSettings } from './frame-settings.js';
import { TouchControls, mountTouchSettings } from './touch-controls.js';
import { GameAudio } from './audio.js';
import { MatchAudio, mountMusicSettings } from './match-audio.js';
import { AgentMenu } from './agent-menu.js';
import { LoadoutMenu } from './loadout-menu.js';
import { SkinMenu } from './skin-menu.js';
import { ProgressionMenu } from './progression-menu.js';
import { CaseMenu } from './case-menu.js';
import { MailMenu } from './mail-menu.js';
import { upgradeAllSelects } from './tactical-select.js';
import { getStoredVisualStyle, setStoredVisualStyle } from './arena-look-presets.js';

let hubPromise = null;

function createHub(toyContainer) {
  if (hubPromise) return hubPromise;
  hubPromise = (async () => {
    if (!document.getElementById('lobbyHubInlineStyles')) {
      const style = document.createElement('style');
      style.id = 'lobbyHubInlineStyles';
      style.textContent = [interfaceCss, controlsCss, agentsCss, loadoutCss, skinsCss, progressionCss, casesCss, mailCss, mwDesignSystemCss, touchControlsCss, touchLayoutEditorCss, arenaCss].join('\n');
      document.head.append(style);
    }
    try {
      await initDownloadOrigin({
        configURL: new URL('download-config.json', document.baseURI),
        pageURL: document.baseURI,
      });
    } catch {
      // Local packaged assets still resolve relative to /perf/.
    }

    const storedSettings = preferences.readJSON('dust2.cs-settings.v1');
    const videoDefaults = { aspect: '4:3', display: 'stretch' };
    let video = normalizeVideo({ ...videoDefaults, ...storedSettings });
    let sensitivity = Math.max(0.05, Math.min(100, Number(storedSettings.sensitivity) || DEFAULT_SENSITIVITY));
    let zoomSensitivity = Math.max(0.05, Math.min(10, Number(storedSettings.zoomSensitivity) || 1));
    let invertY = Boolean(storedSettings.invertY);
    const initialMousePrefs = normalizeMousePrefs(storedSettings);
    let pitchScale = initialMousePrefs.pitchScale;
    let holdToZoom = initialMousePrefs.holdToZoom;
    let rawInput = initialMousePrefs.rawInput;
    let lowLatencyMouse = initialMousePrefs.lowLatencyMouse;
    let spikeFilter = initialMousePrefs.spikeFilter;
    const ua = globalThis.navigator?.userAgent || '';
    const inEmbeddedIframe = (() => { try { return globalThis.self !== globalThis.top; } catch { return true; } })();
    const platformRawSupported = shouldTryUnadjustedPointerLock(ua, { inIframe: inEmbeddedIframe });
    const platformLowLatencySupported = shouldTryPointerRawUpdate(ua, {
      secureContext: Boolean(globalThis.isSecureContext),
      supported: typeof document !== 'undefined' && 'onpointerrawupdate' in document,
    });
    let crosshairSettings = normalizeCrosshair(storedSettings.crosshair || DEFAULT_CROSSHAIR);
    let quality = preferences.getItem('dust2.quality.v2') === 'high' ? 'high' : 'low';
    let visualStyle = getStoredVisualStyle();
    let brightness = Math.max(60, Math.min(160, Number(preferences.getItem('dust2.brightness')) || 100));
    let radarRotate = storedSettings.radarRotate !== false;
    let mobileClarity = normalizeClarity(storedSettings.mobileClarity);
    let flatRenderScale = normalizeFlatScale(storedSettings.flatRenderScale);
    let preferredBotDifficulty = normalizeBotDifficulty(storedSettings.botDifficulty);
    let volume = Number(preferences.getItem('dust2.volume') ?? 0.6);

    function persistSettings() {
      preferences.setItem(
        'dust2.cs-settings.v1',
        JSON.stringify({
          ...preferences.readJSON('dust2.cs-settings.v1'),
          sensitivity,
          zoomSensitivity,
          invertY,
          pitchScale,
          holdToZoom,
          rawInput,
          lowLatencyMouse,
          spikeFilter,
          crosshair: crosshairSettings,
          quality,
          brightness,
          mobileClarity,
          flatRenderScale,
          radarRotate,
          botDifficulty: preferredBotDifficulty,
          ...video,
        }),
      );
    }

    const audio = new GameAudio();
    audio.setVolume(volume);
    const matchAudio = new MatchAudio(audio);

    const dummyCrosshairHost = document.createElement('div');
    dummyCrosshairHost.hidden = true;
    const crosshair = new Crosshair(dummyCrosshairHost, {
      settings: crosshairSettings,
      getViewport: () => viewportSize(innerWidth, innerHeight, video),
    });

    const controls = new GameControls({
      target: window,
      storage: preferences,
      enabled: () => false,
      onAction: () => {},
    });

    const settingsUI = mountSettings({
      toyContainer,
      controls,
      crosshair,
      videoDefaults,
      isInMatch: () => false,
      getMouseTelemetry: () => ({
        platformRawSupported,
        rawActive: false,
        rawVerified: false,
        rawDowngraded: false,
        rawInput,
        platformLowLatencySupported,
        lowLatencyActive: false,
        droppedSpikes: 0,
        lockMode: 'none',
      }),
      getSettings: () => ({
        sensitivity,
        zoomSensitivity,
        invertY,
        pitchScale,
        holdToZoom,
        rawInput,
        lowLatencyMouse,
        spikeFilter,
        crosshair: crosshairSettings,
        quality,
        visualStyle,
        brightness,
        mobileClarity,
        flatRenderScale,
        radarRotate,
        botDifficulty: preferredBotDifficulty,
        ...video,
      }),
      onSettings: (values) => {
        if (values.aspect !== undefined || values.display !== undefined) video = normalizeVideo({ ...video, ...values });
        if (values.radarRotate !== undefined) radarRotate = values.radarRotate;
        if (values.flatRenderScale !== undefined) flatRenderScale = normalizeFlatScale(values.flatRenderScale);
        if (values.mobileClarity !== undefined) mobileClarity = normalizeClarity(values.mobileClarity);
        if (values.sensitivity !== undefined) sensitivity = values.sensitivity;
        if (values.zoomSensitivity !== undefined) zoomSensitivity = values.zoomSensitivity;
        if (values.invertY !== undefined) invertY = Boolean(values.invertY);
        if (values.pitchScale !== undefined) pitchScale = normalizeMousePrefs({ pitchScale: values.pitchScale }).pitchScale;
        if (values.holdToZoom !== undefined) holdToZoom = Boolean(values.holdToZoom);
        if (values.rawInput !== undefined) rawInput = Boolean(values.rawInput);
        if (values.lowLatencyMouse !== undefined) lowLatencyMouse = Boolean(values.lowLatencyMouse);
        if (values.spikeFilter !== undefined) spikeFilter = Boolean(values.spikeFilter);
        if (values.crosshair) crosshairSettings = values.crosshair;
        if (values.visualStyle !== undefined) {
          visualStyle = setStoredVisualStyle(values.visualStyle);
        }
        if (values.quality !== undefined) {
          quality = values.quality === 'high' ? 'high' : 'low';
          preferences.setItem('dust2.quality.v2', quality);
        }
        if (values.brightness !== undefined) {
          brightness = Math.max(60, Math.min(160, Number(values.brightness) || 100));
          preferences.setItem('dust2.brightness', String(brightness));
        }
        persistSettings();
      },
    });

    mountBotSettings(settingsUI, {
      getState: () => ({ connected: false, host: true, value: preferredBotDifficulty }),
      onChange: (value) => {
        preferredBotDifficulty = normalizeBotDifficulty(value);
        persistSettings();
      },
    });

    mountMusicSettings(settingsUI, matchAudio, audio, {
      getVolume: () => volume,
      setVolume: (value) => {
        volume = Math.max(0, Math.min(1, Number(value) || 0));
        audio.setVolume(volume);
        preferences.setItem('dust2.volume', String(volume));
      },
    });

    mountFrameSettings(settingsUI);

    const lobbyTouch = new TouchControls({
      controls,
      storage: preferences,
      previewOnly: true,
    });
    mountTouchSettings(settingsUI, lobbyTouch);

    upgradeAllSelects(settingsUI.element, {
      'cs-device-type': { variant: 'pills' },
      'cs-orientation': { variant: 'pills' },
      'cs-aspect': { variant: 'pills' },
      'cs-display': { variant: 'pills' },
      'cs-radar-direction': { variant: 'pills' },
      'cs-quality': { variant: 'cards' },
      'cs-flat-render-scale': { variant: 'pills' },
      'cs-mobile-clarity': { variant: 'pills' },
      'frame-limit': { variant: 'pills' },
      'bot-difficulty': { variant: 'cards' },
      'music-kit': { variant: 'grid' },
      'music-preview-cue': { variant: 'grid', compact: true },
      'touch-mode': { variant: 'pills' },
    });

    const progressStore = getSharedToyProgress(globalThis[Symbol.for('cs2.toyIdentity')] || null);
    void progressStore.init();

    const caseMenu = new CaseMenu({
      progressStore,
      onOpenSkins: () => skins.open(),
      onOpenLoadout: () => armory.open(),
      onOpenProgression: () => progression.open(),
    });
    const progression = new ProgressionMenu({
      progressStore,
      onOpenSkins: () => skins.open(),
      onOpenAgents: () => agents.open(),
      onOpenCases: (caseId) => caseMenu.open(caseId),
    });
    const mailbox = new MailMenu({
      progressStore,
      onOpenSkins: () => skins.open(),
      onOpenAgents: () => agents.open(),
      onOpenCases: (caseId) => caseMenu.open(caseId),
    });
    const skins = new SkinMenu({
      progressStore,
      onEquip: async () => {},
      onLoadout: () => armory.open(),
      onProgression: () => progression.open(),
      onCases: (caseId) => caseMenu.open(caseId),
    });
    const armory = new LoadoutMenu({
      progressStore,
      getSkins: () => skins.loadout,
      onApply: async (next) => next,
      openSkins: () => skins.open(),
      canEdit: () => true,
    });
    const agents = new AgentMenu({
      progressStore,
      onProgression: () => progression.open(),
      onEquip: async (agent, next) => {
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('cs2-agent-updated', { detail: { agent, loadout: next } }));
        }, 0);
      },
    });

    // Keep the primary navigation in sync even when a panel opens a sibling.
    const bar = document.querySelector('.lobby-topbar');
    const menus = { cases: caseMenu, progression, agents, loadout: armory, skins, settings: settingsUI, mail: mailbox };
    if (bar) {
      const syncNav = () => {
        const active = Object.keys(menus).find(key => !menus[key].element.hidden);
        for (const tab of bar.querySelectorAll('[data-tab-home], [data-hub]')) {
          const selected = tab.dataset.hub === active;
          tab.classList.toggle('active', selected);
          if (selected) tab.setAttribute('aria-current', 'page');
          else tab.removeAttribute('aria-current');
        }
        document.body.classList.toggle('hub-open', !!active);
      };
      const observer = new MutationObserver(syncNav);
      for (const [name, menu] of Object.entries(menus)) {
        menu.element.dataset.lobbyPage = name;
        observer.observe(menu.element, { attributes:true, attributeFilter:['hidden'] });
      }
      // Toy can change only the top padding while the tab content stays the same size.
      const syncHubTop = () => {
        document.body.style.setProperty('--hub-top', bar.getBoundingClientRect().bottom + 'px');
      };
      new ResizeObserver(syncHubTop).observe(bar, { box: 'border-box' });
      syncHubTop();
    }

    // Click backdrop outside modal card to close cleanly
    for (const [el, closeFn] of [
      [caseMenu.element, () => caseMenu.close()],
      [progression.element, () => progression.close()],
      [mailbox.element, () => mailbox.close()],
      [agents.element, () => agents.close()],
      [armory.element, () => armory.close()],
      [skins.element, () => skins.close()],
      [settingsUI.element, () => settingsUI.element.querySelector('#close-settings')?.click()],
    ]) {
      el.addEventListener('click', (event) => {
        if (event.target === el) closeFn();
      });
    }

    function closeAll() {
      caseMenu.close();
      progression.close();
      mailbox.close();
      agents.close();
      armory.close();
      skins.close();
      if (!settingsUI.element.hidden) settingsUI.element.querySelector('#close-settings')?.click();
    }

    // Window-level Escape fallback in lobby so Escape still works even when focus lands on document.body
    window.addEventListener('keydown', (event) => {
      if (event.code !== 'Escape' || event.repeat || event.defaultPrevented) return;
      if (!caseMenu.element.hidden) { event.preventDefault(); caseMenu.handleEscape(); return; }
      if (!settingsUI.element.hidden) { event.preventDefault(); settingsUI.element.querySelector('#close-settings')?.click(); return; }
      if (!skins.element.hidden) { event.preventDefault(); skins.close(); return; }
      if (!armory.element.hidden) { event.preventDefault(); armory.close(); return; }
      if (!agents.element.hidden) { event.preventDefault(); agents.close(); return; }
      if (!mailbox.element.hidden) { event.preventDefault(); mailbox.close(); return; }
      if (!progression.element.hidden) { event.preventDefault(); progression.close(); }
    });

    return {
      progressStore,
      mailbox,
      closeAll,
      open(panel, bvid) {
        if (menus[panel]?.element?.hidden === false) return;
        closeAll();
        if (panel === 'cases') caseMenu.open();
        else if (panel === 'progression') progression.open(bvid);
        else if (panel === 'mail') mailbox.open();
        else if (panel === 'agents') agents.open();
        else if (panel === 'loadout') armory.open();
        else if (panel === 'skins') skins.open();
        else if (panel === 'settings') settingsUI.open();
        else if (panel === 'music') {
          settingsUI.open('audio');
        }
      },
    };
  })();
  return hubPromise;
}

export async function openHubPanel(panel, bvid, toyContainer) {
  const hub = await createHub(toyContainer);
  hub.open(panel, bvid);
}

export async function initHubProgression(toyContainer) {
  const hub = await createHub(toyContainer);
  return hub.progressStore;
}

export async function refreshHubMail(toyContainer) {
  const hub = await createHub(toyContainer);
  return hub.mailbox.refresh();
}

globalThis.__CS2_LOBBY_HUB__ = { closeHub: () => hubPromise?.then(hub => hub.closeAll()), openHubPanel, initHubProgression, refreshHubMail };

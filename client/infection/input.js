import { GameChat } from '../chat.js';
import { infectionRadio } from '../../shared/infection.js';
import { mountPauseTabs, mountPauseDevices, showMatchEntry } from '../pause-tabs.js';
import { infectionTouchActions } from './presentation.js';
import {
  UnlockedMouseLook,
  applyLockedDelta,
  bindResumeInput,
  mountMouseRecovery,
  moveLook,
  holdScope,
  cycleScope,
  getPointerLockElement,
  acquirePointerLock,
  exitDocumentPointerLock,
} from '../desktop-mouse.js';
import { PointerLockLookFilter } from '../../shared/pointer-lock-filter.js';
import { shouldTryUnadjustedPointerLock, shouldTryPointerRawUpdate } from '../../shared/touch-input.js';
import { getWeapon } from '../../shared/weapons.js';
import { GameControls, movementInput, formatBinding } from '../controls.js';
import { TouchControls } from '../touch-controls.js';
import { MobileAim } from '../mobile-aim.js';
import { mountSettings, mountMatchSettings } from '../settings-ui.js';
import {
  normalizeAimSettings,
  normalizeMousePrefs,
  normalizeCrosshair,
} from '../../shared/cs2-settings.js';
import { preferences } from '../persistence.js';

const $ = (id) => document.getElementById(id);
const settingsKey = 'dust2.cs-settings.v1';
export function controls({
  audio,
  music,
  onVideo,
  cycle,
  send,
  unlock,
  zoomed,
  crosshair,
  inspect,
  buy,
  leave,
  onMode,
  toast,
  sendPacket,
  onUntrusted,
  raycast,
}) {
  const saved = preferences.readJSON(settingsKey);
  const settings = {
    ...saved,
    brightness: Math.max(60, Math.min(160, Number(preferences.getItem('dust2.brightness')) || 100)),
    ...normalizeMousePrefs(saved),
    ...normalizeAimSettings(saved),
    crosshair: normalizeCrosshair(saved.crosshair),
  };
  const angles = { yaw: 0, pitch: 0 };
  let active = false,
    paused = false,
    fallback = false,
    resetting = false,
    slot = 0,
    previous = 1,
    desired = null,
    skill = null,
    hasKit = false;
  let touch, ui, radioEnabled = false;
  const live = () =>
    active && !paused && !chat.opened && !resetting && ui?.element.hidden && $('buy-menu')?.hidden !== false && $('touch-layout-editor')?.hidden !== false;
  let gun,
    scope = 0,
    raw = false,
    downgraded = false,
    verified = false,
    lowLatencyUntil = 0,
    lockRequest = 0;
  const scopeLevel = () => (live() && zoomed() ? scope : 0);
  const fov = () => gun?.zoomFovs?.[scopeLevel()] || 90;
  const canvas = $('game-canvas'),
    locked = () => getPointerLockElement() === canvas;
  const unlocked = new UnlockedMouseLook(),
    filter = new PointerLockLookFilter();
  const recovery = mountMouseRecovery(lock);
  const rawAllowed = shouldTryUnadjustedPointerLock(navigator.userAgent, { inIframe: window !== window.top });
  const fastAllowed = shouldTryPointerRawUpdate(navigator.userAgent, {
    secureContext: !!window.isSecureContext,
    supported: 'onpointerrawupdate' in document,
  });
  const opts = {},
    out = {};
  function refreshMouse() {
    recovery.button.hidden = !live() || touch.enabled || locked();
    recovery.outside.hidden = !live() || !fallback || !unlocked.outside;
  }
  const motion = new MobileAim({ storage: preferences, raycast });
  const bind = (a) => formatBinding(keys.bindings[a]?.[0]);
  const chat = new GameChat({
    commands: infectionRadio,
    send: sendPacket,
    onOpen() {
      reset();
      touch.setActive(false);
      send();
      if (locked()) exitDocumentPointerLock();
    },
    onClose() {
      if (!live()) return;
      touch.setActive(true);
      lock();
    },
  });
  const keys = new GameControls({
    storage: preferences,
    requireTrusted: true, onUntrusted,
    enabled: (action, event) => {
      if (!active || chat.opened || resetting || !ui?.element.hidden || $('touch-layout-editor')?.hidden === false)
        return false;
      if (
        !$('scoreboard').hidden &&
        (event?.type === 'wheel' || (touch.enabled && !['scoreboard', 'menu'].includes(action)))
      )
        return false;
      if (
        event?.type === 'mousedown' &&
        ((!locked() && !fallback) || event.target?.closest?.('button,a,select,input'))
      )
        return false;
      return !paused || action === 'menu';
    },
    onAction(action, { pressed, source }) {
      if (resetting) return;
      if (action === 'chatTeam' || action === 'chatAll') {
        if (radioEnabled && pressed && live()) chat.open(action === 'chatTeam' ? 'team' : 'all');
        return;
      }
      if (action === 'buy' && pressed) {
        buy();
        return;
      }
      if (action === 'menu' && pressed) {
        pause(!paused);
        return;
      }
      if (action === 'scoreboard') {
        if (source.startsWith('Virtual:')) {
          if (pressed) $('scoreboard').hidden = !$('scoreboard').hidden;
        } else $('scoreboard').hidden = !pressed;
        return;
      }
      if (!live() || source === 'clear') return;
      if (observing && (action === 'fire' || action === 'altFire')) {
        if (pressed) cycle(action === 'fire' ? 1 : -1);
        return;
      }
      if (action === 'altFire' && gun?.zoomFovs?.length > 1) {
        if (holdScope(settings.holdToZoom, source)) scope = pressed ? 1 : 0;
        else if (pressed && zoomed()) scope = cycleScope(gun, scope);
        send();
        return;
      }
      if (pressed) {
        if (action === 'reload') scope = 0;
        if (action === 'inspect' && !skill && hasKit) inspect();
        const next = {
          primary: 0,
          secondary: 1,
          knife: 2,
          lastWeapon: previous,
          nextWeapon: (slot + 1) % 3,
          previousWeapon: (slot + 2) % 3,
        }[action];
        if (hasKit && next != null && next !== slot) {
          scope = 0;
          previous = slot;
          slot = next;
          desired = next;
        }
      }
      send();
      desired = null;
    },
  });
  touch = new TouchControls({
    controls: keys,
    storage: preferences,
    getFov: fov,
    onMode(enabled) {
      if (!enabled) motion.clear();
      onMode(enabled);
      if (touch) refreshMouse();
    },
    onLook(d) {
      if (!live()) return;
      motion.manualLook(d);
      angles.yaw += d.yaw;
      angles.pitch = Math.max(-1.48, Math.min(1.48, angles.pitch + d.pitch));
    },
    onRoom: () => pause(true),
    onFullscreen: () => {
      const p = document.fullscreenElement
        ? document.exitFullscreen?.()
        : document.documentElement.requestFullscreen?.();
      p?.catch(() => {});
    },
  });
  ui = mountSettings({
    controls: keys,
    crosshair,
    getSettings: () => settings,
    matchContext: '与大厅共用操作和显示设置',
    videoDefaults: {},
    getMouseTelemetry: () => ({
      platformRawSupported: rawAllowed,
      rawActive: locked() && raw,
      rawVerified: verified,
      rawDowngraded: downgraded,
      platformLowLatencySupported: fastAllowed,
      lowLatencyActive: performance.now() < lowLatencyUntil,
      droppedSpikes: filter.droppedCount,
    }),
    isInMatch: () => active,
    onSettings(values) {
      // Reset only controls that exist for this map. Preserve the lobby's map style.
      const { visualStyle, brightness, ...patch } = values;
      Object.assign(settings, patch);
      if (brightness !== undefined) {
        settings.brightness = brightness;
        preferences.setItem('dust2.brightness', brightness);
      }
      if (
        brightness !== undefined ||
        patch.mobileClarity !== undefined ||
        patch.flatRenderScale !== undefined
      )
        onVideo(settings);
      if (values.holdToZoom !== undefined) scope = 0;
      if (values.spikeFilter !== undefined) filter.reset();
      preferences.setItem(settingsKey, JSON.stringify({ ...preferences.readJSON(settingsKey), ...patch }));
    },
  });
  const setup = () => {
    ui.open(touch.enabled ? 'touch' : 'mouse');
    $('settings-context-badge').textContent = '与大厅共用操作设置';
  };
  $('game-settings').textContent = '操作设置';
  $('game-settings').onclick = setup;
  $('volume').value = preferences.getItem('dust2.volume') ?? 0.6;
  function volumeLabel() {
    $('vol-value').textContent = Math.round(Number($('volume').value) * 100) + '%';
  }
  volumeLabel();
  $('volume').oninput = () => {
    preferences.setItem('dust2.volume', $('volume').value);
    volumeLabel();
    unlock();
  };
  mountMatchSettings(ui, touch, motion, music, audio, {
    getVolume: () => Number($('volume').value),
    setVolume(value) {
      $('volume').value = String(value);
      $('volume').oninput();
    },
  });
  bindResumeInput($('resume-button'), () => pause(false));
  $('leave-button').onclick = leave;
  mountPauseDevices($('resume-button'), { toast });
  const tabs = mountPauseTabs({ pauseMenu: $('pause-menu'), settingsUI: ui, quickOnly: true });
  $('pause-shortcut-note').textContent = '开战后加入的玩家将在下回合入场';
  const dismiss = document.createElement('button');
  dismiss.id = 'dismiss-board';
  dismiss.textContent = '关闭';
  dismiss.onclick = () => {
    $('scoreboard').hidden = true;
  };
  $('scoreboard').querySelector('.board-heading').append(dismiss);
  async function lock() {
    unlock();
    if (touch.enabled) {
      motion.authorize({ once: true }).catch(() => {});
      return;
    }
    const request = ++lockRequest;
    raw = settings.rawInput && rawAllowed && !downgraded;
    const attempt = { mode: 'standard' };
    const current = () => request === lockRequest && live() && !touch.enabled;
    const result = await acquirePointerLock(canvas, attempt, {
      raw, verified, current,
      downgrade() { downgraded = true; ui.syncMouse?.(); },
    });
    if (!current()) return;
    raw = result.ok && attempt.mode === 'raw';
    if (raw) verified = true;
    fallback = !result.ok;
    if (request === lockRequest) refreshMouse();
  }
  function reset({ keepPointer = false } = {}) {
    lastState = null;
    resetting = true;
    desired = null;
    scope = 0;
    if (!keepPointer) {
      lockRequest++;
      fallback = false;
    }
    unlocked.reset();
    lowLatencyUntil = 0;
    filter.reset();
    recovery.outside.hidden = true;
    touch.clear();
    keys.clear();
    motion.clear();
    $('scoreboard').hidden = true;
    resetting = false;
  }
  function pause(value) {
    if (!active) return;
    chat.close(false);
    paused = value;
    $('pause-menu').dataset.entry = 'paused';
    $('pause-title').textContent = '对局菜单';
    $('pause-context').textContent = '联机对局仍在进行';
    tabs.activateTab('quick');
    $('resume-button').firstElementChild.textContent = '继续游戏 ';
    reset();
    send();
    $('pause-menu').hidden = !value;
    recovery.button.hidden = true;
    touch.setActive(!value);
    if (value) {
      if (locked()) exitDocumentPointerLock();
    } else lock();
  }
  window.addEventListener(
    'wheel',
    (e) => {
      if (!$('scoreboard').hidden) {
        $('scoreboard').querySelector('.score-table-wrap').scrollTop += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false }
  );
  function loseFocus() {
    if (!active) return;
    reset();
    send();
    refreshMouse();
  }
  function changeLock() {
    if (locked() && (!live() || touch.enabled)) {
      exitDocumentPointerLock();
      return;
    }
    if (!locked()) loseFocus();
    else {
      fallback = false;
      unlocked.reset();
    }
    lowLatencyUntil = 0;
    filter.onLockChange(locked(), performance.now());
    refreshMouse();
  }
  for (const event of ['pointerlockchange', 'webkitpointerlockchange', 'mozpointerlockchange'])
    document.addEventListener(event, changeLock);
  document.addEventListener('pointerlockerror', () => {
    if (live() && !touch.enabled && !locked()) {
      fallback = true;
      raw = false;
      refreshMouse();
    }
  });
  window.addEventListener('blur', loseFocus);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && active && !paused) pause(true);
  });
  window.addEventListener('resize', () => unlocked.reset());
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('mousedown', (e) => {
    if (e.isTrusted === false) return onUntrusted();
    if (!live() || touch.enabled || locked()) return;
    if (!fallback) {
      if (e.button === 0) lock();
      return;
    }
    unlocked.move(e.clientX, e.clientY, innerWidth, innerHeight);
    refreshMouse();
  });
  function apply(dx, dy, scale = 1) {
    moveLook(
      angles,
      dx,
      dy,
      scale,
      fov(),
      settings.sensitivity,
      settings.zoomSensitivity,
      settings.pitchScale,
      settings.invertY
    );
  }
  function lockedMove(event, now) {
    const { movementX: dx, movementY: dy } = event;
    applyLockedDelta(filter, opts, out, apply, dx, dy, now, settings.spikeFilter,
      settings.sensitivity, settings.zoomSensitivity, fov(), innerWidth, innerHeight);
  }
  if (fastAllowed)
    document.addEventListener('pointerrawupdate', (e) => {
      if (e.isTrusted === false) return onUntrusted();
      if (
        !live() ||
        !locked() ||
        !raw ||
        !settings.lowLatencyMouse ||
        e.pointerType !== 'mouse' ||
        (!e.movementX && !e.movementY)
      )
        return;
      const now = performance.now();
      lowLatencyUntil = now + 250;
      lockedMove(e, now);
    });
  function outside() {
    if (!fallback || locked()) return;
    unlocked.reset(true);
    keys.clear();
    send();
    refreshMouse();
  }
  document.addEventListener('mouseleave', outside);
  document.addEventListener('mousemove', (e) => {
    if (e.isTrusted === false) return onUntrusted();
    if (!live() || touch.enabled) return;
    const now = performance.now();
    if (Number.isInteger(e.buttons)) keys.reconcileMouseButtons(e.buttons, e);
    if (locked()) {
      if (now > lowLatencyUntil) lockedMove(e, now);
      return;
    }
    if (!fallback) return;
    if (e.clientX < 0 || e.clientX >= innerWidth || e.clientY < 0 || e.clientY >= innerHeight) return outside();
    if (e.target?.closest?.('button,input,a,select')) {
      unlocked.reset();
      return;
    }
    unlocked.move(
      e.clientX,
      e.clientY,
      innerWidth,
      innerHeight,
      window !== window.top ? now : Infinity,
      e.buttons
    );
    if (unlocked.outside) return outside();
    recovery.outside.hidden = true;
    apply(unlocked.dx, unlocked.dy, 1.35);
  });
  function packet() {
    const down = (a) => live() && keys.down(a);
    angles.yaw = Math.atan2(Math.sin(angles.yaw), Math.cos(angles.yaw));
    return {
      ...angles,
      ...movementInput(keys, touch, live()),
      fire: down('fire'),
      ...(scopeLevel() > 1 ? { zoomLevel: 2 } : {}),
      alt: gun?.zoomFovs?.length > 1 ? scopeLevel() > 0 : down('altFire'),
      skill: !!skill && down('inspect'),
      throw: down('utility') || down('drop'),
      use: down('interact'),
      reload: down('reload'),
      slot: desired,
    };
  }
  let lastState,
    observing = false;
  function update({ kit, alive, canCycle, warm, winner, action, near }) {
    observing = !alive;
    hasKit = !!kit;
    skill = action;
    if (kit) slot = kit.slot;
    const weapon = kit?.slots[slot].id || 'knife';
    if (gun?.id !== weapon || kit?.reload || !alive) scope = 0;
    gun = getWeapon(weapon);
    const signature = [
      weapon,
      alive,
      canCycle,
      slot,
      warm,
      winner,
      action?.label,
      !!kit,
      !!near,
      kit?.grenades,
      touch.active,
      touch.enabled,
    ].join('|');
    if (lastState === signature) return;
    lastState = signature;
    touch.update({
      weapon,
      alive,
      slot: kit ? slot + 1 : 3,
      slots: kit ? [1, 2, 3, 4] : [],
      combat: alive && !warm && !winner,
      moving: alive && !winner,
      equipment: alive && hasKit,
      spectator: !alive,
      canCycle,
      actions: {
        ...infectionTouchActions({ kit, weapon, alive, canCycle, warm, action, near }),
        chatTeam: { hidden: !radioEnabled },
      },
    });
  }
  return {
    angles,
    settings,
    packet,
    reset,
    bind,
    update,
    scopeLevel,
    motion(dt, alive, aim) {
      if (!touch.enabled) {
        if (live() && alive && fallback && !locked()) {
          if (unlocked.missedExit(performance.now()) && !document.fullscreenElement) outside();
          const dx = unlocked.edgeDelta(innerWidth, dt);
          if (dx) apply(dx, 0, 1.35);
        }
        return;
      }
      const d = motion.update({
        now: performance.now(),
        dt,
        enabled: alive && live(),
        touch: true,
        ...aim,
        weapon: gun,
        firing: keys.down('fire'),
        zoom: scopeLevel(),
        fov: fov(),
        ...angles,
      });
      Object.assign(angles, d);
    },
    chat,
    setRadio(enabled) {
      radioEnabled = enabled;
      chat.element.hidden = !enabled;
      if (!enabled) chat.close(false);
      lastState = null;
    },
    suspend() {
      if (active && !paused) pause(true);
    },
    start(context) {
      reset();
      active = true;
      pause(true);
      showMatchEntry($('pause-menu'), context);
    },
    shop(open) {
      if (!active) return;
      reset({ keepPointer: !open });
      if (paused) return;
      touch.setActive(!open);
      if (open) {
        if (locked()) exitDocumentPointerLock();
      } else lock();
    },
    stop() {
      active = false;
      keys.destroy();
      paused = false;
      reset();
      touch.setActive(false);
      $('pause-menu').hidden = true;
      recovery.button.hidden = true;
      ui.close();
      if (locked()) exitDocumentPointerLock();
    },
  };
}

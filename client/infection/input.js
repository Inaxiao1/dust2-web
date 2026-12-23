import { GameControls, formatBinding } from '../controls.js';
import { TouchControls, mountTouchSettings } from '../touch-controls.js';
import { MobileAim, mountMobileAimSettings } from '../mobile-aim.js';
import { mountSettings } from '../settings-ui.js';
import {
  normalizeAimSettings,
  normalizeMousePrefs,
  normalizeCrosshair,
  mouseRadiansPerCount,
} from '../../shared/cs2-settings.js';
import { preferences } from '../persistence.js';

const $ = (id) => document.getElementById(id);
const settingsKey = 'dust2.cs-settings.v1';
export function controls({ send, unlock, zoomed, crosshair, inspect, leave, onMode }) {
  const saved = preferences.readJSON(settingsKey);
  const settings = {
    ...saved,
    ...normalizeMousePrefs(saved),
    ...normalizeAimSettings(saved),
    crosshair: normalizeCrosshair(saved.crosshair),
  };
  const angles = { yaw: 0, pitch: 0 };
  let active = false,
    paused = false,
    drag = false,
    resetting = false,
    slot = 0,
    previous = 1,
    desired = null,
    skill = '',
    hasKit = false;
  let touch, ui;
  const live = () =>
    active && !paused && !resetting && ui?.element.hidden && $('touch-layout-editor')?.hidden !== false;
  const fov = () => (keys.down('altFire') && zoomed() ? 40 : 90);
  const motion = new MobileAim({ storage: preferences });
  const bind = (a) => formatBinding(keys.bindings[a]?.[0]);
  const keys = new GameControls({
    storage: preferences,
    enabled: (action, event) => {
      if (!active || resetting || !ui?.element.hidden || $('touch-layout-editor')?.hidden === false)
        return false;
      if (
        !$('scoreboard').hidden &&
        (event?.type === 'wheel' || (touch.enabled && !['scoreboard', 'menu'].includes(action)))
      )
        return false;
      if (
        event?.type === 'mousedown' &&
        (!document.pointerLockElement || event.target?.closest?.('button,a,select,input'))
      )
        return false;
      return !paused || action === 'menu';
    },
    onAction(action, { pressed, source }) {
      if (resetting) return;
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
      if (pressed) {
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
      $('aim').hidden = !active || enabled || paused || !!document.pointerLockElement;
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
    isInMatch: () => active,
    onSettings(values) {
      Object.assign(settings, values);
      preferences.setItem(settingsKey, JSON.stringify({ ...preferences.readJSON(settingsKey), ...values }));
    },
  });
  mountTouchSettings(ui, touch);
  mountMobileAimSettings(ui, motion);
  // These settings require the team renderer, mouse pipeline or collision map.
  for (const id of ['cs-raw-input', 'cs-low-latency-mouse', 'cs-spike-filter', 'cs-hold-to-zoom'])
    $(id).closest('label').hidden = true;
  ui.element.querySelector('[data-motion=assist]')?.closest('label')?.setAttribute('hidden', '');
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
  $('resume-button').onclick = () => pause(false);
  $('leave-button').onclick = leave;
  $('pause-context').textContent = '联机对局仍在进行';
  $('pause-shortcut-note').textContent = '开战后加入的玩家将在下回合入场';
  const dismiss = document.createElement('button');
  dismiss.id = 'dismiss-board';
  dismiss.textContent = '关闭';
  dismiss.onclick = () => {
    $('scoreboard').hidden = true;
  };
  $('scoreboard').querySelector('.board-heading').append(dismiss);
  const button = (key) => touch.element.querySelector('[data-action="' + key + '"]');
  function lock() {
    unlock();
    if (touch.enabled) {
      motion.authorize({ once: true }).catch(() => {});
      return;
    }
    try {
      $('world')
        .requestPointerLock()
        ?.catch(() => {
          $('aim').hidden = !live();
        });
    } catch {
      $('aim').hidden = !live();
    }
  }
  function reset() {
    lastState = null;
    resetting = true;
    desired = null;
    drag = false;
    touch.clear();
    keys.clear();
    motion.clear();
    $('scoreboard').hidden = true;
    resetting = false;
  }
  function pause(value) {
    if (!active) return;
    paused = value;
    $('pause-menu').dataset.entry = 'paused';
    $('pause-title').textContent = '对局菜单';
    $('resume-button').firstElementChild.textContent = '继续游戏 ';
    reset();
    send();
    $('pause-menu').hidden = !value;
    $('aim').hidden = true;
    touch.setActive(!value);
    if (value) {
      if (document.pointerLockElement) document.exitPointerLock();
    } else lock();
  }
  $('aim').onclick = lock;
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
  document.addEventListener('pointerlockchange', () => {
    $('aim').hidden = !live() || touch.enabled || !!document.pointerLockElement;
    if (!document.pointerLockElement && live()) {
      reset();
      send();
    }
  });
  window.addEventListener('blur', () => {
    reset();
    send();
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('mousedown', (e) => {
    if (
      live() &&
      !touch.enabled &&
      !document.pointerLockElement &&
      !e.target.closest?.('button,select,input,a')
    ) {
      drag = true;
      lock();
    }
  });
  window.addEventListener('mouseup', () => {
    drag = false;
  });
  window.addEventListener('mousemove', (e) => {
    if (!live() || touch.enabled || (!document.pointerLockElement && !drag)) return;
    const scale = mouseRadiansPerCount(settings.sensitivity, 'yaw', fov(), settings.zoomSensitivity);
    angles.yaw -= e.movementX * scale;
    angles.pitch = Math.max(
      -1.48,
      Math.min(1.48, angles.pitch - e.movementY * scale * settings.pitchScale * (settings.invertY ? -1 : 1))
    );
  });
  function packet() {
    const down = (a) => live() && keys.down(a);
    angles.yaw = Math.atan2(Math.sin(angles.yaw), Math.cos(angles.yaw));
    const stick = live() ? touch.axes : { forward: 0, right: 0 };
    return {
      ...angles,
      forward: stick.forward + down('forward') - down('back'),
      right: stick.right + down('right') - down('left'),
      fire: down('fire'),
      alt: down('altFire'),
      skill: !!skill && down('inspect'),
      crouch: down('crouch'),
      walk: down('walk'),
      jump: down('jump'),
      throw: down('utility') || down('drop'),
      use: down('interact'),
      reload: down('reload'),
      slot: desired,
    };
  }
  let lastState;
  function update({ kit, alive, warm, winner, action, near }) {
    hasKit = !!kit;
    skill = action;
    if (kit) slot = kit.slot;
    const weapon = kit?.slots[slot].id || 'knife';
    const signature = [
      weapon,
      alive,
      slot,
      warm,
      winner,
      action,
      !!near,
      kit?.grenades,
      touch.active,
      touch.enabled,
    ].join('|');
    const lostSkillKey = skill && button('inspect').style.display === 'none';
    if (lastState === signature && !lostSkillKey) return;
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
      canCycle: false,
    });
    if (!touch.enabled || !touch.active) return;
    const inspectButton = button('inspect');
    // A player may hide inspect in the shared editor. Keep their saved layout
    // intact, but make this reserved action reachable while a skill is available.
    if (skill && inspectButton.style.display === 'none') {
      inspectButton.style.removeProperty('display');
      inspectButton.dataset.skillFallback = 'true';
    } else if (!skill && inspectButton.dataset.skillFallback) {
      delete inspectButton.dataset.skillFallback;
      touch._applyCustomLayout?.();
    }
    inspectButton.toggleAttribute('data-skill', !!skill);
    inspectButton.textContent = skill ? (skill === '开启护盾' ? '护盾' : '变身') : '检视';
    button('inspect').setAttribute('aria-label', skill || '检视武器');
    button('inspect').hidden = !(skill || hasKit);
    button('utility').textContent = '雷 ×' + (kit?.grenades || 0);
    button('utility').disabled ||= !kit?.grenades || warm;
    button('interact').hidden = !near;
    button('altFire').hidden = !['knife', 'awp'].includes(weapon);
    button('reload').hidden = weapon === 'knife';
    for (const b of touch.element.querySelectorAll('[data-slot]')) b.hidden = !hasKit;
    if (!hasKit)
      for (const b of touch.element.querySelectorAll('[data-action="fire"]')) b.textContent = '轻击';
  }
  return {
    angles,
    settings,
    packet,
    reset,
    bind,
    update,
    motion(dt, alive) {
      if (!touch.enabled) return;
      const d = motion.update({
        now: performance.now(),
        dt,
        enabled: alive && live(),
        touch: true,
        players: [],
        self: { alive },
        zoom: fov() < 90 ? 1 : 0,
        fov: fov(),
        ...angles,
      });
      Object.assign(angles, d);
    },
    start() {
      reset();
      active = true;
      pause(true);
      $('pause-menu').dataset.entry = 'ready';
      $('pause-title').textContent = '生化对抗';
      $('resume-button').firstElementChild.textContent = '进入对局 ';
    },
    stop() {
      active = false;
      paused = false;
      reset();
      touch.setActive(false);
      $('pause-menu').hidden = true;
      $('aim').hidden = true;
      ui.close();
      if (document.pointerLockElement) document.exitPointerLock();
    },
  };
}

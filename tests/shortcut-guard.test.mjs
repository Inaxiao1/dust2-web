import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopShortcutGuard, LOCKED_GAME_KEYS } from '../client/shortcut-guard.js';

function createMockEnv({ fullscreenEnabled = true, keyboardLockSucceeds = true } = {}) {
  const win = new EventTarget();

  const doc = new EventTarget();
  doc.fullscreenEnabled = fullscreenEnabled;
  doc.fullscreenElement = null;
  doc.documentElement = {
    async requestFullscreen() {
      if (!fullscreenEnabled) throw new Error('denied');
      doc.fullscreenElement = doc.documentElement;
      doc.dispatchEvent(new Event('fullscreenchange'));
    },
  };
  doc.exitFullscreen = async () => {
    doc.fullscreenElement = null;
    doc.dispatchEvent(new Event('fullscreenchange'));
  };

  const lockCalls = [];
  let unlockCalls = 0;
  const nav = {
    keyboard: {
      async lock(keys) {
        lockCalls.push(keys);
        if (!keyboardLockSucceeds) throw new Error('SecurityError');
      },
      unlock() {
        unlockCalls++;
      },
    },
  };

  const map = new Map();
  const storage = {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
  };

  return { win, doc, nav, storage, lockCalls, getUnlockCalls: () => unlockCalls };
}

function dispatch(target, type, props = {}) {
  const ev = new Event(type, { cancelable: true });
  for (const [k, v] of Object.entries(props)) {
    Object.defineProperty(ev, k, { value: v, writable: true, configurable: true });
  }
  target.dispatchEvent(ev);
  return ev;
}

test('DesktopShortcutGuard never installs beforeunload exit traps', () => {
  const env = createMockEnv();
  const guard = new DesktopShortcutGuard({ ...env, isMatchActive: () => true });
  const unload = dispatch(env.win, 'beforeunload', { returnValue: undefined });
  assert.equal(unload.defaultPrevented, false);
  guard.destroy();
});

test('DesktopShortcutGuard locks browser shortcuts in desktop fullscreen and suppresses Ctrl+W/R/T defaults in match', async () => {
  const env = createMockEnv();
  let matchActive = true;
  let hints = 0;
  const guard = new DesktopShortcutGuard({
    ...env,
    isMatchActive: () => matchActive,
    onWindowedCtrlHint: () => { hints++; },
  });

  // Windowed mode: Ctrl+W prevents default and warns once.
  const ctrlW = dispatch(env.win, 'keydown', { code: 'KeyW', ctrlKey: true });
  assert.equal(ctrlW.defaultPrevented, true);
  assert.equal(hints, 1);

  // Editable input fields are ignored.
  const inputTarget = { nodeType: 1, closest: s => s.includes('input') ? {} : null };
  const ctrlRInInput = dispatch(env.win, 'keydown', { code: 'KeyR', ctrlKey: true, target: inputTarget });
  assert.equal(ctrlRInInput.defaultPrevented, false);

  // Entering fullscreen locks LOCKED_GAME_KEYS (including Escape) via navigator.keyboard.lock.
  assert.ok(LOCKED_GAME_KEYS.includes('Escape'));
  const entered = await guard.enterFullscreenLock();
  assert.equal(entered.ok, true);
  assert.equal(entered.fullscreen, true);
  assert.equal(entered.keyboardLocked, true);
  assert.equal(entered.escapeLocked, true);
  assert.deepEqual(env.lockCalls.at(-1), [...LOCKED_GAME_KEYS]);

  // While fullscreen in-match, Escape keydown is preventDefault'd so short-press keeps fullscreen.
  const escEv = dispatch(env.win, 'keydown', { code: 'Escape' });
  assert.equal(escEv.defaultPrevented, true);

  // Once keyboard is locked, pressing ControlLeft no longer spams windowed hints.
  const prevHints = hints;
  dispatch(env.win, 'keydown', { code: 'ControlLeft', ctrlKey: true });
  assert.equal(hints, prevHints);

  // Exiting fullscreen unlocks keyboard cleanly.
  await guard.exitFullscreenLock();
  assert.equal(guard.getState().fullscreen, false);
  assert.equal(guard.getState().keyboardLocked, false);
  assert.equal(guard.getState().escapeLocked, false);
  assert.ok(env.getUnlockCalls() >= 1);

  // Auto-fullscreen defaults to enabled on desktop and persists opt-out / re-enable across instances.
  assert.equal(guard.getState().autoFullscreen, true);
  guard.setAutoFullscreen(false);
  const optedOut = new DesktopShortcutGuard({ ...env, isMatchActive: () => false });
  assert.equal(optedOut.getState().autoFullscreen, false);
  optedOut.setAutoFullscreen(true);
  const reloaded = new DesktopShortcutGuard({ ...env, isMatchActive: () => false });
  assert.equal(reloaded.getState().autoFullscreen, true);

  optedOut.destroy();
  reloaded.destroy();
  guard.destroy();
});

test('DesktopShortcutGuard requestFullscreenOnly enters fullscreen without awaiting keyboard lock', async () => {
  const env = createMockEnv({ fullscreenEnabled: true, keyboardLockSucceeds: false });
  const guard = new DesktopShortcutGuard({ ...env, isMatchActive: () => true });
  const res = await guard.requestFullscreenOnly();
  assert.equal(res.ok, true);
  assert.equal(res.fullscreen, true);
  guard.destroy();
});

test('DesktopShortcutGuard handles keyboard-lock rejection in restricted contexts without touching window.top', async () => {
  const env = createMockEnv({ fullscreenEnabled: true, keyboardLockSucceeds: false });
  const guard = new DesktopShortcutGuard({ ...env, isMatchActive: () => true });
  const res = await guard.enterFullscreenLock();
  assert.equal(res.ok, true);
  assert.equal(res.fullscreen, true);
  assert.equal(res.keyboardLocked, false);
  assert.equal(res.escapeLocked, false);
  assert.equal(guard.getState().keyboardLockSupported, false);
  guard.destroy();
});

test('DesktopShortcutGuard falls back to non-Escape keys if locking Escape specifically fails', async () => {
  const env = createMockEnv({ fullscreenEnabled: true, keyboardLockSucceeds: true });
  env.nav.keyboard.lock = async (keys) => {
    env.lockCalls.push(keys);
    if (keys.includes('Escape')) throw new Error('Escape rejected');
  };
  const guard = new DesktopShortcutGuard({ ...env, isMatchActive: () => true });
  const res = await guard.enterFullscreenLock();
  assert.equal(res.ok, true);
  assert.equal(res.keyboardLocked, true);
  assert.equal(res.escapeLocked, false);
  assert.deepEqual(env.lockCalls.at(-1), LOCKED_GAME_KEYS.filter(k => k !== 'Escape'));
  guard.destroy();
});

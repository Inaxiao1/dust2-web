import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopShortcutGuard, LOCKED_GAME_KEYS } from '../client/shortcut-guard.js';

function createMockEnv({ fullscreenEnabled = true, keyboardLockSucceeds = true, inIframe = false } = {}) {
  const win = new EventTarget();
  win.self = win;
  win.top = inIframe ? {} : win;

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

test('DesktopShortcutGuard blocks accidental beforeunload only during active matches and supports intentional exit bypass', async () => {
  const env = createMockEnv();
  let matchActive = false;
  let closeIntercepted = 0;
  const guard = new DesktopShortcutGuard({
    ...env,
    isMatchActive: () => matchActive,
    onCloseIntercepted: () => { closeIntercepted++; },
  });

  // Inactive (lobby / ended match): never blocks unload.
  const idleUnload = dispatch(env.win, 'beforeunload', { returnValue: undefined });
  assert.equal(idleUnload.defaultPrevented, false);

  // Active match: triggers confirmation dialog & schedules recovery toast.
  matchActive = true;
  const activeUnload = dispatch(env.win, 'beforeunload', { returnValue: undefined });
  assert.equal(activeUnload.defaultPrevented, true);
  assert.equal(activeUnload.returnValue, '');

  await new Promise(r => setTimeout(r, 180));
  assert.equal(closeIntercepted, 1);

  // Intentional leave button bypasses guard cleanly.
  guard.allowNextUnload(2000);
  const intentionalUnload = dispatch(env.win, 'beforeunload', { returnValue: undefined });
  assert.equal(intentionalUnload.defaultPrevented, false);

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

  // Entering fullscreen locks LOCKED_GAME_KEYS via navigator.keyboard.lock.
  const entered = await guard.enterFullscreenLock();
  assert.equal(entered.ok, true);
  assert.equal(entered.fullscreen, true);
  assert.equal(entered.keyboardLocked, true);
  assert.deepEqual(env.lockCalls.at(-1), [...LOCKED_GAME_KEYS]);

  // Once keyboard is locked, pressing ControlLeft no longer spams windowed hints.
  const prevHints = hints;
  dispatch(env.win, 'keydown', { code: 'ControlLeft', ctrlKey: true });
  assert.equal(hints, prevHints);

  // Exiting fullscreen unlocks keyboard cleanly.
  await guard.exitFullscreenLock();
  assert.equal(guard.getState().fullscreen, false);
  assert.equal(guard.getState().keyboardLocked, false);
  assert.ok(env.getUnlockCalls() >= 1);

  // Auto-fullscreen preference persists across instances.
  guard.setAutoFullscreen(true);
  const reloaded = new DesktopShortcutGuard({ ...env, isMatchActive: () => false });
  assert.equal(reloaded.getState().autoFullscreen, true);

  reloaded.destroy();
  guard.destroy();
});

test('DesktopShortcutGuard handles iframe keyboard-lock rejection gracefully', async () => {
  const env = createMockEnv({ fullscreenEnabled: true, keyboardLockSucceeds: false, inIframe: true });
  const guard = new DesktopShortcutGuard({ ...env, isMatchActive: () => true });
  assert.equal(guard.isInIframe(), true);
  assert.equal(guard.isKeyboardLockSupported(), false);
  const res = await guard.enterFullscreenLock();
  assert.equal(res.ok, true);
  assert.equal(res.fullscreen, true);
  assert.equal(res.keyboardLocked, false);
  guard.destroy();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyContainerStateToDocument,
  isBiliToyApp,
  mountToyContainer,
  normalizeContainerState,
  requestToyLandscapeImmersive,
} from '../scripts/maps/mode-ui/toy-container.js';

function createMockTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of listeners.get(type) || []) fn({ type });
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
  };
}

function createMockDoc() {
  const classes = new Set();
  const vars = new Map();
  const target = createMockTarget();
  return {
    hidden: false,
    visibilityState: 'visible',
    referrer: '',
    body: {
      classList: {
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
        contains: (name) => classes.has(name),
      },
    },
    documentElement: {
      style: {
        setProperty: (k, v) => vars.set(k, v),
      },
    },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatch: target.dispatch.bind(target),
    listenerCount: target.listenerCount.bind(target),
    classes,
    vars,
  };
}

function createMockWin(extra = {}) {
  const target = createMockTarget();
  return {
    location: { href: 'https://www.bilibili.com/toy/anytime-cs/index.html', ancestorOrigins: [] },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatch: target.dispatch.bind(target),
    listenerCount: target.listenerCount.bind(target),
    ...extra,
  };
}

const flush = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('normalizeContainerState sanitizes fields and clamps negative/non-finite numbers', () => {
  const state = normalizeContainerState({
    deviceType: 'phone',
    viewport: { width: 844.6, height: -10 },
    orientation: 'landscape',
    immersive: true,
    safeArea: { top: 12.2, right: Number.NaN, bottom: 21, left: 44.8 },
    changedFields: ['orientation', 'immersive', 'orientation', 'bogus'],
  });
  assert.deepEqual(state, {
    deviceType: 'phone',
    viewport: { width: 845, height: 0 },
    orientation: 'landscape',
    immersive: true,
    safeArea: { top: 12, right: 0, bottom: 21, left: 45 },
    changedFields: ['orientation', 'immersive'],
  });
  assert.equal(normalizeContainerState(null), null);
});

test('non-Toy standalone browser never enables toy-host or calls setContainerMode', async () => {
  const doc = createMockDoc();
  let setCalls = 0;
  const win = createMockWin({
    location: { href: 'https://example.com/', ancestorOrigins: [] },
  });
  const nav = { userAgent: 'Mozilla/5.0 Chrome/131' };
  assert.equal(isBiliToyApp(nav), false);
  const controller = mountToyContainer({
    win,
    doc,
    nav,
    loadSdk: async () => {
      setCalls++;
      return { setContainerMode: async () => { setCalls++; } };
    },
  });
  assert.equal(controller.isToy, false);
  assert.equal(doc.body.classList.contains('toy-host'), false);
  const res = await controller.requestLandscapeImmersive();
  assert.equal(res.ok, false);
  assert.equal(setCalls, 0);
  controller.dispose();
});

test('Bilibili App Toy container calls setContainerMode with exact payload, applies safeArea, retries viewport refresh, and re-applies on resume', async () => {
  const doc = createMockDoc();
  const modeCalls = [];
  let listener = null;
  let unsubscribed = false;
  let refreshCount = 0;
  let currentState = {
    deviceType: 'phone',
    viewport: { width: 390, height: 844 },
    orientation: 'portrait',
    immersive: false,
    safeArea: { top: 47, right: 0, bottom: 34, left: 0 },
  };
  const win = createMockWin({
    toy: {
      isSupport: async () => true,
      onContainerChange: (fn) => {
        listener = fn;
        return () => { unsubscribed = true; };
      },
      getContainerState: async () => currentState,
      setContainerMode: async (opts) => {
        modeCalls.push(opts);
      },
    },
  });
  const nav = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) BiliApp/82000100' };
  assert.equal(isBiliToyApp(nav), true);

  const controller = mountToyContainer({
    win,
    doc,
    nav,
    retryDelaysMs: [15, 35],
    onViewportRefresh: () => { refreshCount++; },
  });

  await flush(30);
  assert.equal(doc.body.classList.contains('toy-host'), true);
  assert.equal(modeCalls.length, 1);
  assert.deepEqual(Object.keys(modeCalls[0]).sort(), ['immersive', 'orientation']);
  assert.deepEqual(modeCalls[0], { orientation: 'landscape', immersive: true });
  assert.equal(doc.vars.get('--toy-safe-top'), '47px');
  assert.equal(doc.vars.get('--toy-safe-bottom'), '34px');
  assert.equal(doc.body.classList.contains('toy-immersive'), false);

  const beforeEventRefresh = refreshCount;
  currentState = {
    deviceType: 'phone',
    viewport: { width: 844, height: 390 },
    orientation: 'landscape',
    immersive: true,
    safeArea: { top: 0, right: 47, bottom: 21, left: 47 },
  };
  listener?.(currentState);
  assert.equal(doc.body.classList.contains('toy-immersive'), true);
  assert.equal(doc.body.classList.contains('toy-landscape'), true);
  assert.equal(doc.vars.get('--toy-safe-left'), '47px');
  assert.equal(doc.vars.get('--toy-safe-right'), '47px');
  assert.equal(doc.vars.get('--toy-viewport-width'), '844px');
  assert.equal(doc.vars.get('--toy-viewport-height'), '390px');
  await flush(60);
  assert.ok(refreshCount >= beforeEventRefresh + 3, `expected delayed retries, got ${refreshCount - beforeEventRefresh}`);

  // Returning visible while reverted to portrait should re-request landscape + immersive.
  currentState = {
    deviceType: 'phone',
    viewport: { width: 390, height: 844 },
    orientation: 'portrait',
    immersive: false,
    safeArea: { top: 47, right: 0, bottom: 34, left: 0 },
  };
  doc.hidden = false;
  doc.visibilityState = 'visible';
  doc.dispatch('visibilitychange');
  await flush(30);
  assert.equal(modeCalls.length, 2);
  assert.deepEqual(modeCalls[1], { orientation: 'landscape', immersive: true });

  controller.dispose();
  assert.equal(unsubscribed, true);
  assert.equal(doc.listenerCount('visibilitychange'), 0);
  assert.equal(win.listenerCount('pageshow'), 0);
});

test('async SDK loading attaches container listener and calls setContainerMode after loadSdk resolves', async () => {
  const doc = createMockDoc();
  const win = createMockWin();
  const modeCalls = [];
  let subscribed = false;
  const controller = mountToyContainer({
    win,
    doc,
    nav: { userAgent: 'Mozilla/5.0 BiliHarmony/1.0' },
    retryDelaysMs: [],
    loadSdk: async () => {
      await flush(15);
      const sdk = {
        isSupport: async () => true,
        onContainerChange: () => { subscribed = true; return () => {}; },
        getContainerState: async () => ({
          deviceType: 'phone',
          viewport: { width: 412, height: 915 },
          orientation: 'portrait',
          immersive: false,
          safeArea: { top: 24, right: 0, bottom: 18, left: 0 },
        }),
        setContainerMode: async (opts) => { modeCalls.push(opts); },
      };
      win.toy = sdk;
      return sdk;
    },
  });
  await flush(50);
  assert.equal(subscribed, true);
  assert.equal(modeCalls.length, 1);
  assert.deepEqual(modeCalls[0], { orientation: 'landscape', immersive: true });
  controller.dispose();
});

test('Web Desktop Toy where isSupport is false never calls App-only container APIs and never throws', async () => {
  const doc = createMockDoc();
  const win = createMockWin({
    toy: {
      isSupport: async () => false,
      onContainerChange: () => { throw new Error('web unsupported'); },
      getContainerState: () => { throw new Error('web unsupported'); },
      setContainerMode: async () => { throw new Error('web unsupported'); },
    },
  });
  const controller = mountToyContainer({
    win,
    doc,
    nav: { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131' },
  });
  await flush(30);
  assert.equal(doc.body.classList.contains('toy-host'), true);
  assert.equal(controller.isSupported(), false);
  const direct = await requestToyLandscapeImmersive({ win, doc, nav: { userAgent: 'Chrome/131' } });
  assert.deepEqual(direct, { ok: false, supported: false, reason: 'unsupported' });
  controller.dispose();
});

test('desktop container deviceType skips automatic mobile landscape rotation', async () => {
  const doc = createMockDoc();
  let setCalls = 0;
  const win = createMockWin({
    toy: {
      isSupport: async () => true,
      onContainerChange: () => () => {},
      getContainerState: async () => ({
        deviceType: 'desktop',
        viewport: { width: 1440, height: 900 },
        orientation: 'landscape',
        immersive: false,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      }),
      setContainerMode: async () => { setCalls++; },
    },
  });
  const controller = mountToyContainer({
    win,
    doc,
    nav: { userAgent: 'Mozilla/5.0 BiliApp/82000100' },
  });
  await flush(30);
  assert.equal(setCalls, 0);
  controller.dispose();
});

test('applyContainerStateToDocument sets toy-safe-ready and orientation classes accurately', () => {
  const doc = createMockDoc();
  applyContainerStateToDocument(doc, normalizeContainerState({
    deviceType: 'phone',
    viewport: { width: 393, height: 852 },
    orientation: 'portrait',
    immersive: false,
    safeArea: { top: 92, right: 0, bottom: 34, left: 0 },
  }));
  assert.equal(doc.body.classList.contains('toy-safe-ready'), true);
  assert.equal(doc.body.classList.contains('toy-portrait'), true);
  assert.equal(doc.body.classList.contains('toy-landscape'), false);
  assert.equal(doc.vars.get('--toy-safe-top'), '92px');
  assert.equal(doc.vars.get('--toy-safe-bottom'), '34px');

  applyContainerStateToDocument(doc, normalizeContainerState({
    deviceType: 'phone',
    viewport: { width: 852, height: 393 },
    orientation: 'landscape',
    immersive: true,
    safeArea: { top: 0, right: 59, bottom: 21, left: 59 },
  }));
  assert.equal(doc.body.classList.contains('toy-safe-ready'), true);
  assert.equal(doc.body.classList.contains('toy-portrait'), false);
  assert.equal(doc.body.classList.contains('toy-landscape'), true);
  assert.equal(doc.body.classList.contains('toy-immersive'), true);
  assert.equal(doc.vars.get('--toy-safe-top'), '0px');
  assert.equal(doc.vars.get('--toy-safe-left'), '59px');
  assert.equal(doc.vars.get('--toy-safe-right'), '59px');
  assert.equal(doc.vars.get('--toy-safe-bottom'), '21px');
});

test('mobile CSS safe-area rules combine Toy SDK --toy-safe-* with env(safe-area-inset-*) and never clobber topbar insets', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const cssFiles = [
    'scripts/maps/mode-ui/screen.css',
    'client/lobby-arena.css',
    'client/cases.css',
    'client/mobile-layout.css',
    'client/touch-controls.css',
    'client/touch-layout-editor.css',
    'client/chat.css',
  ];
  for (const rel of cssFiles) {
    const css = fs.readFileSync(path.join(root, rel), 'utf8');
    // Every env(safe-area-inset-*) expression must also reference --toy-safe-* (or live inside --safe-* definitions).
    for (const line of css.split('\n')) {
      if (line.includes('env(safe-area-inset-')) {
        assert.match(line, /--toy-safe-|--safe-/, `${rel} has bare env(safe-area-inset-*) without Toy SDK fallback: ${line.trim()}`);
      }
    }
  }
  const screenCss = fs.readFileSync(path.join(root, 'scripts/maps/mode-ui/screen.css'), 'utf8');
  for (const m of screenCss.matchAll(/\.lobby-topbar\s*\{([^}]*)\}/g)) {
    const body = m[1];
    if (/\bpadding(?:-inline|-top|-left|-right)?\s*:/.test(body)) {
      assert.match(body, /var\(--safe-/, `.lobby-topbar padding override clobbers safe-area insets: ${body.trim()}`);
    }
  }
  const mobileCss = fs.readFileSync(path.join(root, 'client/mobile-layout.css'), 'utf8');
  assert.match(mobileCss, /\.touch-device\.toy-host\.toy-safe-ready\s*\{[^}]*--combat-top:\s*max\(52px,\s*var\(--safe-top\)\)/);
  assert.match(mobileCss, /\.touch-device\s+\.overlay\s*\{[^}]*var\(--safe-left\)/);
  const ingameCss = fs.readFileSync(path.join(root, 'client/ingame-mw.css'), 'utf8');
  assert.match(ingameCss, /\.touch-device\.toy-host\s+\.overlay\s*\{[^}]*padding-top:\s*max\(var\(--combat-top/);
  assert.match(ingameCss, /\.touch-device\s+#pause-menu\[data-entry="paused"\]\s+\.pause-card\[data-tabbed="1"\]/);
  assert.match(ingameCss, /\.touch-device\s+#buy-menu\s+\.equipment-card\s*\{\s*padding:\s*0\s+14px\s+12px\s*!important;/);
});

function orientationFixture() {
  const calls = [];
  const values = new Map();
  const win = createMockWin({
    localStorage: {
      getItem: key => values.get(key),
      setItem: (key, value) => values.set(key, value),
    },
    toy: {
      isSupport: async () => true,
      getContainerState: async () => ({ deviceType: 'phone', orientation: 'landscape', immersive: true }),
      setContainerMode: async mode => { calls.push(mode); },
    },
  });
  const mount = () => mountToyContainer({ win, doc: createMockDoc(), retryDelaysMs: [] });
  return { calls, win, mount };
}

test('Toy orientation follows lobby, match, fullscreen and cached page restores', async t => {
  const { calls, win, mount } = orientationFixture();
  const lobby = mount();
  t.after(() => lobby.dispose());
  await flush();
  assert.equal(lobby.getOrientation(), 'landscape');
  assert.equal((await lobby.setOrientation('portrait')).saved, true);
  const match = mount();
  t.after(() => match.dispose());
  await flush();
  await match.requestImmersive();
  assert.deepEqual(calls, Array(3).fill({ orientation: 'portrait', immersive: true }));
  await match.setOrientation('auto');
  match.dispose();
  win.dispatch('pageshow');
  await flush();
  assert.equal(lobby.getOrientation(), 'auto');
  assert.deepEqual(calls.slice(-2), Array(2).fill({ orientation: 'auto', immersive: true }));
  await lobby.setOrientation('landscape');
  assert.deepEqual(calls.at(-1), { orientation: 'landscape', immersive: true });
});

test('invalid or rejected Toy changes preserve the last successful preference', async t => {
  const { calls, win, mount } = orientationFixture();
  const container = mount();
  t.after(() => container.dispose());
  await flush();
  await container.setOrientation('portrait');
  assert.equal((await container.setOrientation('invalid')).reason, 'invalid');
  assert.equal(calls.length, 1);
  win.toy.setContainerMode = async () => { throw Error('denied'); };
  assert.equal((await container.setOrientation('landscape')).ok, false);
  win.toy.isSupport = async () => false;
  assert.equal((await container.setOrientation('auto')).reason, 'unsupported');
  assert.equal(container.getOrientation(), 'portrait');
  const next = mount();
  t.after(() => next.dispose());
  assert.equal(next.getOrientation(), 'portrait');
});

test('read-only storage keeps a successful Toy change for this session on resume', async t => {
  const { calls, win, mount } = orientationFixture();
  win.localStorage.getItem = () => 'landscape';
  win.localStorage.setItem = () => { throw Error('read only'); };
  const controller = mount();
  t.after(() => controller.dispose());
  await flush();
  assert.equal((await controller.setOrientation('portrait')).saved, false);
  win.dispatch('pageshow');
  await flush();
  assert.equal(controller.getOrientation(), 'portrait');
  assert.deepEqual(calls, Array(2).fill({ orientation: 'portrait', immersive: true }));
});

test('a user selection takes effect after an in-flight startup request', async t => {
  const { calls, win, mount } = orientationFixture();
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  win.toy.getContainerState = async () => ({ deviceType: 'tablet', immersive: false });
  win.toy.setContainerMode = async mode => {
    calls.push(mode.orientation);
    started.resolve();
    await gate.promise;
  };
  const controller = mount();
  t.after(() => controller.dispose());
  await started.promise;
  const choice = controller.setOrientation('portrait');
  gate.resolve();
  assert.equal((await choice).ok, true);
  assert.deepEqual(calls, ['landscape', 'portrait']);
});

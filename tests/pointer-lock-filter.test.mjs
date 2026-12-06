import test from 'node:test';
import assert from 'node:assert/strict';
import { PointerLockLookFilter } from '../shared/pointer-lock-filter.js';
import { shouldTryPointerRawUpdate } from '../shared/touch-input.js';
import { normalizeMousePrefs, wrapAngleRad } from '../shared/cs2-settings.js';
import { encodeToyCloudSnapshot, decodeToyCloudSnapshot } from '../shared/toy-cloud-codec.js';

const OPTS = { viewportWidth: 1280, viewportHeight: 720, degPerCount: 0.088 }; // sens 4.0 (~0.088 deg/count)

test('PointerLockLookFilter preserves smooth tracking and fast 180-deg human flicks with zero loss', () => {
  const f = new PointerLockLookFilter();
  f.onLockChange(true, 1000);
  // Real smooth tracking
  let t = 1100;
  let totalX = 0;
  for (const dx of [6, 10, 14, 18, 22, 16, 8, 4]) {
    const r = f.filter(dx, -1, t, OPTS);
    assert.equal(r.dropped, false);
    totalX += r.dx;
    t += 16;
  }
  assert.equal(totalX, 98);

  // Real aggressive 180-deg flick ramping smoothly across frames (total ~2045 counts at sens 4 -> ~180 deg)
  const flick = [35, 85, 160, 240, 310, 360, 340, 260, 150, 75, 30];
  let flickSum = 0;
  for (const dx of flick) {
    const r = f.filter(dx, 2, t, OPTS);
    assert.equal(r.dropped, false, `legit ramp step dx=${dx} must not be dropped (reason=${r.reason})`);
    flickSum += r.dx;
    t += 16;
  }
  assert.equal(flickSum, flick.reduce((a, b) => a + b, 0));
});

test('PointerLockLookFilter drops initial pointer-lock cursor warp without eating small moves', () => {
  const f = new PointerLockLookFilter();
  f.onLockChange(true, 2000);
  const warp = f.filter(540, -290, 2012, OPTS);
  assert.equal(warp.dropped, true);
  assert.equal(warp.reason, 'lock_init_warp');

  const small = f.filter(14, -3, 2028, OPTS);
  assert.equal(small.dropped, false);
  assert.equal(small.dx, 14);
});

test('PointerLockLookFilter drops isolated Chromium cursor-warp spike and its paired mirror bounce', () => {
  const f = new PointerLockLookFilter();
  f.onLockChange(true, 0);
  let t = 500;
  let totalX = 0;
  for (const dx of [8, 12, 10, 9]) {
    const r = f.filter(dx, 0, t, OPTS);
    assert.equal(r.dropped, false);
    totalX += r.dx;
    t += 8;
  }
  // Single-event +760 px cursor warp (~67 deg jump) followed 16ms later by -755 px mirror bounce
  const spike = f.filter(760, 4, t, OPTS);
  assert.equal(spike.dropped, true);
  t += 16;
  const bounce = f.filter(-755, -2, t, OPTS);
  assert.equal(bounce.dropped, true);
  assert.equal(bounce.reason, 'mirror_warp_back');
  t += 8;
  const resume = f.filter(11, 0, t, OPTS);
  assert.equal(resume.dropped, false);
  totalX += resume.dx;
  assert.equal(totalX, 50, 'camera yaw drift from paired cursor-warp must be zero');
});

test('PointerLockLookFilter drops macOS/1000Hz isolated mid-turn spike and post-stall warp', () => {
  const f = new PointerLockLookFilter();
  f.onLockChange(true, 0);
  let t = 300;
  f.filter(6, 0, t, OPTS); t += 8;
  f.filter(9, 1, t, OPTS); t += 8;
  f.filter(11, -1, t, OPTS); t += 8;
  // Isolated 240 px jump (> 5x recentMax=11, ~21 deg)
  const iso = f.filter(240, 0, t, OPTS);
  assert.equal(iso.dropped, true);
  assert.equal(iso.reason, 'isolated_spike');

  // Post-GC-stall 250ms gap with huge 420 px warp
  t += 250;
  const stall = f.filter(-420, 40, t, OPTS);
  assert.equal(stall.dropped, true);
  assert.equal(stall.reason, 'stall_warp');
});

test('PointerLockLookFilter protects ultra-high-DPI / ultra-low-sensitivity players and avoids spinning lockout', () => {
  const f = new PointerLockLookFilter();
  f.onLockChange(true, 0);
  // 6400 DPI @ sens 0.2 -> degPerCount = 0.0044 (320 px = only 1.4 deg!)
  const ultraHighDpi = { viewportWidth: 1280, viewportHeight: 720, degPerCount: 0.0044 };
  f.filter(4, 0, 200, ultraHighDpi);
  f.filter(6, 0, 216, ultraHighDpi);
  const tinyAngle = f.filter(320, 0, 232, ultraHighDpi);
  assert.equal(tinyAngle.dropped, false);
  assert.equal(tinyAngle.dx, 320);

  // Escape valve: 3 consecutive huge same-direction events stop dropping on the 3rd
  const g = new PointerLockLookFilter();
  g.onLockChange(true, 0);
  g.filter(5, 0, 200, OPTS);
  g.filter(5, 0, 216, OPTS);
  assert.equal(g.filter(600, 0, 232, OPTS).dropped, true);
  assert.equal(g.filter(600, 0, 248, OPTS).dropped, true);
  assert.equal(g.filter(600, 0, 264, OPTS).dropped, false);
});

test('PointerLockLookFilter zero-allocation out param & 1000Hz-4000Hz ring buffer wraparound', () => {
  const f = new PointerLockLookFilter();
  const out = { dx: 0, dy: 0, dropped: false, reason: null };
  f.onLockChange(true, 0);
  let t = 200;
  let totalX = 0;
  // 80 samples @ 0.5ms (2000Hz) wrapping the 32-slot circular buffer cleanly
  for (let i = 0; i < 80; i++) {
    const dx = Math.round(3 + Math.sin(i / 25) * 18);
    const res = f.filter(dx, 0, t, OPTS, out);
    assert.equal(res, out);
    assert.equal(res.dropped, false);
    totalX += res.dx;
    t += 0.5;
  }
  assert.ok(totalX > 500);
  // Isolated cursor-warp spike mid-2000Hz stream is still dropped cleanly
  const spike = f.filter(520, -10, t, OPTS, out);
  assert.equal(spike, out);
  assert.equal(spike.dropped, true);
  assert.equal(spike.dx, 0);
});

test('shouldTryPointerRawUpdate gates to secure desktop Windows/Linux Chromium only', () => {
  const winChrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const winEdge = winChrome + ' Edg/131.0.0.0';
  const linuxChrome = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  const macChrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  const winFirefox = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0';
  const biliApp = winChrome + ' BiliApp/8200000';
  assert.equal(shouldTryPointerRawUpdate(winChrome, { secureContext: true, supported: true }), true);
  assert.equal(shouldTryPointerRawUpdate(winEdge, { secureContext: true, supported: true }), true);
  assert.equal(shouldTryPointerRawUpdate(linuxChrome, { secureContext: true, supported: true }), true);
  assert.equal(shouldTryPointerRawUpdate(macChrome, { secureContext: true, supported: true }), false);
  assert.equal(shouldTryPointerRawUpdate(winFirefox, { secureContext: true, supported: true }), false);
  assert.equal(shouldTryPointerRawUpdate(biliApp, { secureContext: true, supported: true }), false);
  assert.equal(shouldTryPointerRawUpdate(winChrome, { secureContext: false, supported: true }), false);
  assert.equal(shouldTryPointerRawUpdate(winChrome, { secureContext: true, supported: false }), false);
  assert.equal(shouldTryPointerRawUpdate(winChrome, { enabled: false }), false);
});

test('normalizeMousePrefs and wrapAngleRad handle defaults, bounds, and ±pi wrapping', () => {
  assert.deepEqual(normalizeMousePrefs(), {
    pitchScale: 1,
    holdToZoom: false,
    rawInput: true,
    lowLatencyMouse: true,
    spikeFilter: true,
  });
  assert.deepEqual(normalizeMousePrefs({ pitchScale: 0.75, holdToZoom: true, rawInput: false, lowLatencyMouse: '0', spikeFilter: 0 }), {
    pitchScale: 0.75,
    holdToZoom: true,
    rawInput: false,
    lowLatencyMouse: false,
    spikeFilter: false,
  });
  assert.equal(normalizeMousePrefs({ pitchScale: 99 }).pitchScale, 2);
  assert.equal(normalizeMousePrefs({ pitchScale: 0.01 }).pitchScale, 0.25);
  assert.ok(Math.abs(wrapAngleRad(Math.PI * 3.5) - (-Math.PI * 0.5)) < 1e-12);
  assert.ok(Math.abs(wrapAngleRad(-Math.PI * 5.25) - (Math.PI * 0.75)) < 1e-12);
  assert.equal(wrapAngleRad(NaN), 0);

  const encoded = encodeToyCloudSnapshot({
    progress: { uid: 'test-u1', updatedAt: 100 },
    settings: {
      updatedAt: 200,
      csSettings: {
        sensitivity: 3.5,
        zoomSensitivity: 0.82,
        invertY: false,
        pitchScale: 0.75,
        holdToZoom: true,
        rawInput: false,
        lowLatencyMouse: false,
        spikeFilter: false,
      },
    },
  });
  const decoded = decodeToyCloudSnapshot(encoded, 'test-u1');
  const prefs = normalizeMousePrefs(decoded?.settings?.csSettings || {});
  assert.deepEqual(prefs, {
    pitchScale: 0.75,
    holdToZoom: true,
    rawInput: false,
    lowLatencyMouse: false,
    spikeFilter: false,
  });
});

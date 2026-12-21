import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GameAudio, getSilentKeepaliveWavUrl } from '../client/audio.js';
import { MusicVoices } from '../client/music-voices.js';

function createMockGain() {
  const ops = [];
  return {
    connected: [],
    disconnected: false,
    ops,
    gain: {
      value: 1,
      cancelScheduledValues: (t) => ops.push(['cancel', t]),
      setValueAtTime: (v, t) => ops.push(['set', v, t]),
      linearRampToValueAtTime: (v, t) => ops.push(['ramp', v, t]),
      setTargetAtTime: (v, t, tc) => ops.push(['target', v, t, tc]),
    },
    connect(target) { this.connected.push(target); return target; },
    disconnect() { this.disconnected = true; },
  };
}

function createMockAudioCtx(initialState = 'running') {
  const sources = [];
  const gains = [];
  const listeners = new Map();
  let mediaElementSourceCalls = 0;
  let resumeCalls = 0;
  const ctx = {
    state: initialState,
    currentTime: 1,
    destination: { kind: 'destination' },
    sources,
    gains,
    get mediaElementSourceCalls() { return mediaElementSourceCalls; },
    get resumeCalls() { return resumeCalls; },
    createDynamicsCompressor: () => ({
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 },
      attack: { value: 0 }, release: { value: 0 },
      connect(target) { return target; },
    }),
    createWaveShaper: () => ({
      curve: null, oversample: 'none',
      connect(target) { return target; },
    }),
    createGain: () => {
      const g = createMockGain();
      gains.push(g);
      return g;
    },
    createMediaElementSource: () => {
      mediaElementSourceCalls++;
      throw new Error('createMediaElementSource must not be called');
    },
    decodeAudioData: async (buf) => ({ byteLength: buf.byteLength, duration: 1.5 }),
    createBufferSource: () => {
      const src = {
        buffer: null,
        startedAt: null,
        stopped: false,
        disconnected: false,
        onended: null,
        connected: [],
        connect(target) { this.connected.push(target); return target; },
        disconnect() { this.disconnected = true; },
        start(at) { this.startedAt = at; },
        stop() { this.stopped = true; },
      };
      sources.push(src);
      return src;
    },
    resume: async () => {
      resumeCalls++;
      ctx.state = 'running';
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type) {
      for (const fn of listeners.get(type) || []) fn({ type });
    },
  };
  return ctx;
}

function createFakeBlob(bytes = 8) {
  return {
    size: bytes,
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  };
}

function createEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type) {
      for (const fn of listeners.get(type) || []) fn({ type });
    },
  };
}

test('MusicVoices plays via pure AudioBufferSourceNode, crossfades, fades out, and never calls createMediaElementSource', async () => {
  const ctx = createMockAudioCtx('running');
  const mix = { kind: 'mix' };
  const voices = new MusicVoices({ ctx, mix, volume: 0.8 });

  let done1 = 0;
  const ok1 = await voices.start(createFakeBlob(16), 0.5, () => true, () => { done1++; });
  assert.equal(ok1, true);
  assert.equal(ctx.mediaElementSourceCalls, 0);
  assert.equal(ctx.sources.length, 1);
  assert.equal(voices.playing, true);
  assert.equal(voices.volume, 0.5);
  assert.deepEqual(voices.master.ops[0], ['target', 0.5, 1, 0.02]);

  // Trigger natural end on first cue -> clears voice and invokes done()
  ctx.sources[0].onended();
  assert.equal(done1, 1);
  assert.equal(voices.playing, false);
  assert.equal(ctx.sources[0].disconnected, true);

  // Start second cue, crossfade to third cue, then fadeOut
  let done2 = 0;
  let done3 = 0;
  await voices.start(createFakeBlob(12), 0.6, () => true, () => { done2++; });
  await voices.start(createFakeBlob(20), 0.6, () => true, () => { done3++; });
  assert.equal(ctx.mediaElementSourceCalls, 0);
  assert.equal(voices.voices.length, 2);
  voices.fadeOut();
  assert.equal(voices.current.source.onended, null);
  voices.stop();
  assert.equal(voices.playing, false);
  assert.equal(done2, 0);
  assert.equal(done3, 0);
  assert.equal(voices.voices.length, 0);
});

test('MusicVoices falls back to standalone un-routed Audio without removeAttribute(src) or load()', async (t) => {
  const origAudio = globalThis.Audio;
  const origCreateObj = URL.createObjectURL;
  const origRevokeObj = URL.revokeObjectURL;
  t.after(() => {
    globalThis.Audio = origAudio;
    URL.createObjectURL = origCreateObj;
    URL.revokeObjectURL = origRevokeObj;
  });

  const mediaEvents = { paused: 0, played: 0, removeAttr: 0, load: 0, revoked: 0 };
  class FakeAudio {
    constructor() {
      this.preload = '';
      this.playsInline = false;
      this.volume = 1;
      this.src = '';
      this.paused = false;
      this.ended = false;
      this.onended = null;
      this.onerror = null;
    }
    async play() { mediaEvents.played++; this.paused = false; }
    pause() { mediaEvents.paused++; this.paused = true; }
    removeAttribute() { mediaEvents.removeAttr++; }
    load() { mediaEvents.load++; }
  }
  globalThis.Audio = FakeAudio;
  URL.createObjectURL = () => 'blob:mock-music';
  URL.revokeObjectURL = () => { mediaEvents.revoked++; };

  const ctx = createMockAudioCtx('running');
  ctx.decodeAudioData = async () => { throw new Error('codec unsupported'); };
  const voices = new MusicVoices({ ctx, mix: { kind: 'mix' }, volume: 0.5 });

  let done = 0;
  const ok = await voices.start(createFakeBlob(8), 0.6, () => true, () => { done++; });
  assert.equal(ok, true);
  assert.equal(ctx.mediaElementSourceCalls, 0);
  assert.equal(mediaEvents.played, 1);
  assert.equal(voices.current.kind, 'media');
  assert.equal(voices.current.media.playsInline, true);
  assert.ok(Math.abs(voices.current.media.volume - 0.3) < 1e-6);

  voices.current.media.onended();
  assert.equal(done, 1);
  assert.equal(mediaEvents.paused, 1);
  assert.equal(mediaEvents.revoked, 1);
  assert.equal(mediaEvents.removeAttr, 0, 'must never call removeAttribute(src) on mobile WebView');
  assert.equal(mediaEvents.load, 0, 'must never call load() on mobile WebView');
});

test('GameAudio sets audioSession to playback and auto-resumes suspended or iOS interrupted contexts', async (t) => {
  const origWinDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => {
    if (origWinDesc) Object.defineProperty(globalThis, 'window', origWinDesc); else delete globalThis.window;
    if (origDocDesc) Object.defineProperty(globalThis, 'document', origDocDesc); else delete globalThis.document;
    if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc); else delete globalThis.navigator;
  });

  const fakeWin = createEventTarget();
  const fakeDoc = Object.assign(createEventTarget(), { hidden: false });
  const audioSession = { type: 'auto' };
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });
  Object.defineProperty(globalThis, 'navigator', { value: { audioSession, userAgent: 'Mozilla/5.0 iPhone' }, configurable: true });

  const ctx = createMockAudioCtx('suspended');
  const audio = new GameAudio({ context: ctx });
  audio.setupContext();
  assert.equal(audioSession.type, 'playback');

  // Suspended -> ensureRunning resumes
  await audio.ensureRunning();
  assert.equal(ctx.state, 'running');
  assert.equal(ctx.resumeCalls, 1);

  // iOS interrupted -> statechange triggers auto-resume
  ctx.state = 'interrupted';
  ctx.emit('statechange');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ctx.state, 'running');
  assert.equal(ctx.resumeCalls, 2);

  // Suspended again -> touchstart & pointerdown recover automatically
  ctx.state = 'suspended';
  fakeWin.emit('touchstart');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ctx.state, 'running');
  assert.equal(ctx.resumeCalls, 3);

  ctx.state = 'interrupted';
  fakeWin.emit('pointerdown');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ctx.state, 'running');
  assert.equal(ctx.resumeCalls, 4);

  // While hidden, statechange should not spam resume; returning visible should recover
  fakeDoc.hidden = true;
  ctx.state = 'suspended';
  ctx.emit('statechange');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ctx.resumeCalls, 4);

  fakeDoc.hidden = false;
  fakeDoc.emit('visibilitychange');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ctx.state, 'running');
  assert.equal(ctx.resumeCalls, 5);
});

test('iOS 17/18 WKWebView runs 1s silent-WAV playback keepalive synchronously before await resume even when navigator.audioSession exists', async (t) => {
  const origWinDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const origAudio = globalThis.Audio;
  t.after(() => {
    if (origWinDesc) Object.defineProperty(globalThis, 'window', origWinDesc); else delete globalThis.window;
    if (origDocDesc) Object.defineProperty(globalThis, 'document', origDocDesc); else delete globalThis.document;
    if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc); else delete globalThis.navigator;
    globalThis.Audio = origAudio;
  });

  // Verify silent WAV structure (1.0s 8kHz 8-bit mono PCM silence = 44 + 8000 bytes)
  const wavUrl = getSilentKeepaliveWavUrl();
  assert.ok(wavUrl.startsWith('data:audio/wav;base64,'));
  const wavBuf = Buffer.from(wavUrl.slice('data:audio/wav;base64,'.length), 'base64');
  assert.equal(wavBuf.length, 8044);
  assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wavBuf.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wavBuf.readUInt32LE(40), 8000);
  assert.equal(wavBuf[44], 0x80);
  assert.equal(wavBuf[8043], 0x80);

  const order = [];
  const fakeWin = createEventTarget();
  const fakeDoc = Object.assign(createEventTarget(), { hidden: false });
  const audioSession = { type: 'auto' };
  let keepaliveEl = null;
  let playAttempts = 0;
  let rejectNextPlay = true;
  class FakeKeepaliveAudio {
    constructor(src) {
      this.src = src;
      this.loop = false;
      this.playsInline = false;
      this.muted = false;
      this.volume = 1;
      this.paused = true;
      this.ended = false;
      this.attrs = {};
      keepaliveEl = this;
    }
    setAttribute(k, v) { this.attrs[k] = v; }
    play() {
      playAttempts++;
      order.push('keepalive.play');
      if (rejectNextPlay) {
        rejectNextPlay = false;
        this.paused = true;
        return Promise.reject(new Error('NotAllowedError'));
      }
      this.paused = false;
      return Promise.resolve();
    }
    pause() { this.paused = true; }
  }
  globalThis.Audio = FakeKeepaliveAudio;
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });
  Object.defineProperty(globalThis, 'navigator', {
    value: { audioSession, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) BiliApp/91500100' },
    configurable: true,
  });

  const ctx = createMockAudioCtx('suspended');
  const origResume = ctx.resume;
  ctx.resume = async () => {
    order.push('ctx.resume');
    return origResume();
  };
  const audio = new GameAudio({ context: ctx });
  await audio.resume();

  assert.equal(audioSession.type, 'playback');
  assert.ok(keepaliveEl, 'keepalive Audio element must be created even when navigator.audioSession exists');
  assert.equal(keepaliveEl.loop, true);
  assert.equal(keepaliveEl.playsInline, true);
  assert.equal(keepaliveEl.muted, false);
  assert.equal(keepaliveEl.volume, 1);
  assert.equal(order[0], 'keepalive.play', 'keepalive.play must run synchronously BEFORE await ctx.resume()');
  assert.equal(order[1], 'ctx.resume');

  // Even when ctx is already running, a subsequent touchstart must retry keepalive if it was paused
  keepaliveEl.paused = true;
  const before = playAttempts;
  fakeWin.emit('touchstart');
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(playAttempts > before, 'touchstart must retry paused keepalive even when AudioContext is running');
  assert.equal(keepaliveEl.paused, false);
});

test('kill-cards avoids nested CSS filter animations and HUD avoids unconditional 75ms attribute thrashing', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const kcCss = fs.readFileSync(path.join(root, 'client/kill-cards.css'), 'utf8');
  assert.doesNotMatch(kcCss, /drop-shadow|brightness\(/, 'kill-cards must not use CSS filter drop-shadow/brightness that flickers on iOS WKWebView');
  const kcJs = fs.readFileSync(path.join(root, 'client/kill-cards.js'), 'utf8');
  assert.match(kcJs, /animationend/, 'kill-cards should clean up .earned animation class after arrival');
  const hudJs = fs.readFileSync(path.join(root, 'client/hud.js'), 'utf8');
  assert.match(hudJs, /_hudHealthRatio/, 'hud.js must guard #hud CSS custom properties against no-op writes');
});

import { fetchCachedAsset } from './loading.js';
// Valve's original CS2 samples. Source paths and conversion hashes live in the asset manifest.
const clamp = (value, low, high) => Math.max(low, Math.min(high, Number(value) || 0));
let cachedSilentWavUrl = null;
export function getSilentKeepaliveWavUrl() {
  if (cachedSilentWavUrl) return cachedSilentWavUrl;
  const sampleRate = 8000;
  const dataSize = sampleRate; // 1.0s of 8-bit unsigned mono PCM silence (0x80)
  const buf = new Uint8Array(44 + dataSize);
  const view = new DataView(buf.buffer);
  const writeStr = (offset, str) => { for (let i = 0; i < str.length; i++) buf[offset + i] = str.charCodeAt(i); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  buf.fill(0x80, 44);
  let binary = '';
  for (let i = 0; i < buf.length; i += 0x8000) {
    binary += String.fromCharCode(...buf.subarray(i, Math.min(buf.length, i + 0x8000)));
  }
  const b64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(buf).toString('base64');
  cachedSilentWavUrl = `data:audio/wav;base64,${b64}`;
  return cachedSilentWavUrl;
}

function isIOSDevice() {
  const nav = globalThis.navigator;
  const ua = String(nav?.userAgent || '');
  const platform = String(nav?.platform || '');
  return /iPhone|iPad|iPod/i.test(ua)
    || /iPhone|iPad|iPod/i.test(platform)
    || (/Macintosh/i.test(ua) && (nav?.maxTouchPoints || 0) > 1);
}
import {reloadProfile} from '../shared/reload-profiles.js';
import {getWeapon} from '../shared/weapons.js';
import {UTILITY_AUDIO,utilitySound} from './utility-audio.js';

export function soundPosition(source, listener, yaw, horizontalOnly = false) {
  const x = source.x - listener.x, z = source.z - listener.z;
  const horizontal = Math.hypot(x, z);
  const distance = horizontalOnly ? horizontal : Math.hypot(horizontal, (source.y ?? listener.y) - listener.y);
  const divisor = horizontalOnly ? Math.max(1, horizontal) : horizontal;
  const pan = divisor > 0.2 ? (x * Math.cos(yaw) - z * Math.sin(yaw)) / divisor : 0;
  return { distance, pan };
}

export class GameAudio {
  constructor({context=null, initialBanks=null}={}) {
    this.initialBanks=initialBanks;
    this.ctx = context; this.volume = 0.6; this.ready = false; this.buffers = [];
    this.banks = new Map(); this.voices = new Set(); this.loading = null;
    this.burstVoices=new Map();this.channelEpochs=new Map();this.playEpoch=0;
    this.lastWeapon = 'ak47'; this.lastTeam = 'T'; this.lastHitAt = -Infinity; this.lastKillAt = -Infinity;
    this._resumePending = null; this._recoveryInstalled = false; this._ctxRecoveryFor = null; this._keepaliveAudio = null;
  }

  ensurePlaybackAudioSession() {
    try {
      const session = globalThis.navigator?.audioSession;
      if (session && session.type !== 'playback') session.type = 'playback';
    } catch {}
  }

  // On iOS 17/18 WKWebView (e.g. BiliApp), navigator.audioSession exists but is ignored by the
  // host app's AVAudioSession: Web Audio stays bound to the hardware Silent Switch unless a real
  // unmuted HTMLAudioElement plays a silent PCM loop to engage AVAudioSessionCategoryPlayback.
  nudgeLegacyKeepalive() {
    if (!isIOSDevice() || typeof Audio !== 'function' || globalThis.document?.hidden) return;
    try {
      if (!this._keepaliveAudio) {
        const el = new Audio(getSilentKeepaliveWavUrl());
        el.loop = true;
        el.playsInline = true;
        el.setAttribute?.('playsinline', '');
        el.setAttribute?.('webkit-playsinline', '');
        el.setAttribute?.('x-webkit-airplay', 'deny');
        el.preload = 'auto';
        el.muted = false;
        el.volume = 1;
        try { el.disableRemotePlayback = true; } catch {}
        this._keepaliveAudio = el;
      }
      if (this._keepaliveAudio.paused || this._keepaliveAudio.ended) {
        const p = this._keepaliveAudio.play?.();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch {}
  }

  kickSilentWebAudioBuffer() {
    const c = this.ctx;
    if (!c || c.state === 'running' || c.state === 'closed') return;
    if (typeof c.createBuffer !== 'function' || typeof c.createBufferSource !== 'function' || !c.destination) return;
    try {
      const buf = c.createBuffer(1, 1, 22050);
      const src = c.createBufferSource();
      src.buffer = buf;
      src.connect(c.destination);
      src.start(0);
    } catch {}
  }

  pauseLegacyKeepalive() {
    try {
      if (this._keepaliveAudio && !this._keepaliveAudio.paused) this._keepaliveAudio.pause();
    } catch {}
  }

  ensureRunning() {
    this.ensurePlaybackAudioSession();
    this.nudgeLegacyKeepalive();
    const c = this.ctx;
    if (!c) return Promise.resolve();
    if (c.state === 'running' || c.state === 'closed' || typeof c.resume !== 'function') return Promise.resolve();
    this.kickSilentWebAudioBuffer();
    if (this._resumePending) return this._resumePending;
    try {
      const res = Promise.resolve(c.resume()).catch(() => {});
      this._resumePending = res.finally(() => { this._resumePending = null; });
      return this._resumePending;
    } catch {
      return Promise.resolve();
    }
  }

  installRecoveryListeners() {
    const c = this.ctx;
    if (c && this._ctxRecoveryFor !== c && typeof c.addEventListener === 'function') {
      this._ctxRecoveryFor = c;
      c.addEventListener('statechange', () => {
        if (this.ctx === c && c.state !== 'running' && c.state !== 'closed' && !globalThis.document?.hidden) {
          void this.ensureRunning();
        }
      });
    }
    if (this._recoveryInstalled) return;
    this._recoveryInstalled = true;
    const onGesture = () => {
      this.ensurePlaybackAudioSession();
      if (isIOSDevice() && (!this._keepaliveAudio || this._keepaliveAudio.paused || this._keepaliveAudio.ended)) {
        this.nudgeLegacyKeepalive();
      }
      if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
        void this.ensureRunning();
      }
    };
    const onVisibility = () => {
      if (globalThis.document?.hidden) {
        this.pauseLegacyKeepalive();
      } else {
        this.ensurePlaybackAudioSession();
        this.nudgeLegacyKeepalive();
        if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
          void this.ensureRunning();
        }
      }
    };
    globalThis.window?.addEventListener?.('pointerdown', onGesture, { capture: true, passive: true });
    globalThis.window?.addEventListener?.('touchstart', onGesture, { capture: true, passive: true });
    globalThis.window?.addEventListener?.('touchend', onGesture, { capture: true, passive: true });
    globalThis.window?.addEventListener?.('click', onGesture, { capture: true, passive: true });
    globalThis.window?.addEventListener?.('keydown', onGesture, { capture: true, passive: true });
    globalThis.window?.addEventListener?.('pageshow', onVisibility);
    globalThis.window?.addEventListener?.('focus', onVisibility);
    globalThis.document?.addEventListener?.('visibilitychange', onVisibility);
  }

  // Unlock the native context in the click without starting independent asset
  // readers while the page's cancellable prefetch is still running.
  setupContext() {
    if (!this.ctx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) throw new Error('浏览器不支持游戏音频');
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
    }
    this.ensurePlaybackAudioSession();
    if (!this.mix || !this.master) {
      const c = this.ctx;
      this.mix = c.createDynamicsCompressor();
      this.mix.threshold.value = -12; this.mix.knee.value = 12; this.mix.ratio.value = 8;
      this.mix.attack.value = 0.003; this.mix.release.value = 0.13;
      this.master = c.createGain(); this.master.gain.value = this.volume;
      // A bounded output curve protects the destination even when many shots overlap.
      const limiter = c.createWaveShaper(), curve = new Float32Array(4097);
      for (let i = 0; i < curve.length; i++) { const x = i * 2 / (curve.length - 1) - 1; curve[i] = x / (1 + 0.18 * Math.abs(x)); }
      limiter.curve = curve; limiter.oversample = '2x';
      this.mix.connect(this.master); this.master.connect(limiter); limiter.connect(c.destination);
    }
    this.installRecoveryListeners();
  }

  async resume() {
    this.setupContext();
    this.ensurePlaybackAudioSession();
    this.nudgeLegacyKeepalive();
    this.kickSilentWebAudioBuffer();
    await this.ctx.resume();
  }

  async prepareSamples() {
    this.setupContext();
    if (!this.loading) this.loading = this.loadSamples().catch(error => { this.loading = null; throw error; });
    await this.loading;
    this.ready = true;
  }

  async start() {
    await this.resume();
    await this.prepareSamples();
  }

  async loadSamples() {
    const base = new URL('assets/audio/cs2/', document.baseURI);
    const response = await fetchCachedAsset(new URL('manifest.json', base));
    if (!response.ok) throw new Error(`CS2 音效清单加载失败 (${response.status})`);
    const manifest = await response.json();
    this.sampleManifest=manifest;this.sampleBase=base;this.decoded=new Map();this.decodePending=new Map();this.bankFiles=new Map();this.decodeJobs=[];this.activeDecoders=0;
    const utilityCore=new Set(Object.values(UTILITY_AUDIO).flatMap(c=>[c.detonate,c.far]));
    const core=this.initialBanks || Object.keys(manifest.banks).filter(bank=>/^(ak47|glock|usp|knife|bomb|announce|hit|kill|headshot)/i.test(bank)||utilityCore.has(bank));
    await Promise.allSettled(core.map(bank=>this.loadBank(bank)));
    // Preserve the existing CC0 footstep samples and RMS-normalize so all 5 variants
    // share consistent loudness (~10 dB below AK-47 gunfire, never silent or ear-splitting);
    // synthesize RMS-matched concrete footsteps on browsers that cannot decode Ogg Vorbis (Safari / iOS).
    const loadedSteps = (await Promise.all(Array.from({ length: 5 }, async (_, i) => {
      try {
        const response = await fetchCachedAsset(new URL(`assets/audio/footstep_concrete_00${i}.ogg`, document.baseURI));
        if (!response.ok) return null;
        const decoded = await this.ctx.decodeAudioData(await response.arrayBuffer());
        return this.normalizeBufferRms(decoded, 0.095, 0.82);
      } catch { return null; }
    }))).filter(Boolean);
    const fallbackSteps = this.createFallbackFootsteps();
    this.buffers = loadedSteps.length ? loadedSteps : fallbackSteps.steps;
    this.landingBuffers = fallbackSteps.landings;
    this.banks.set('footstep', this.buffers);
    this.banks.set('footstepLanding', this.landingBuffers);
    this.sampleCount = this.decoded.size;
  }

  normalizeBufferRms(buffer, targetRms = 0.095, maxPeak = 0.82) {
    if (!buffer || typeof buffer.getChannelData !== 'function') return buffer;
    let peak = 0;
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        const v = Math.abs(data[i]);
        if (v > peak) peak = v;
      }
    }
    if (peak <= 0.0005) return buffer;
    const thresh = peak * 0.02;
    let sumSq = 0, activeCount = 0;
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        const x = data[i];
        if (Math.abs(x) >= thresh) { sumSq += x * x; activeCount++; }
      }
    }
    const rms = Math.sqrt(sumSq / Math.max(1, activeCount));
    if (rms <= 0.0002) return buffer;
    const gain = Math.min(12.0, targetRms / rms, maxPeak / peak);
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) data[i] = clamp(data[i] * gain, -0.95, 0.95);
    }
    return buffer;
  }

  createFallbackFootsteps() {
    if (!this.ctx || typeof this.ctx.createBuffer !== 'function') return { steps: [], landings: [] };
    const sr = this.ctx.sampleRate || 44100;
    const makeStep = (seed, isLanding) => {
      const dur = isLanding ? 0.15 : 0.105;
      const len = Math.max(1, Math.floor(sr * dur));
      const buf = this.ctx.createBuffer(1, len, sr);
      const out = buf.getChannelData(0);
      let rng = (seed * 2654435761) >>> 0;
      const nextRand = () => { rng = (rng * 1664525 + 1013904223) >>> 0; return (rng / 4294967296) * 2 - 1; };
      let lp = 0, hpPrev = 0, hpIn = 0;
      const baseHz = isLanding ? 68 + (seed % 2) * 8 : 88 + (seed % 5) * 9;
      const tapHz = isLanding ? 260 : 420 + (seed % 5) * 55;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const thumpEnv = Math.exp(-t * (isLanding ? 28 : 44));
        const freq = baseHz * (0.55 + 0.45 * Math.exp(-t * 32));
        const thump = Math.sin(2 * Math.PI * freq * t) * thumpEnv * (isLanding ? 0.72 : 0.52);
        const tapEnv = Math.exp(-t * (isLanding ? 48 : 75));
        const tap = Math.sin(2 * Math.PI * tapHz * t) * tapEnv * 0.22;
        const n = nextRand();
        lp += 0.26 * (n - lp);
        const hp = lp - hpIn + 0.72 * hpPrev;
        hpIn = lp; hpPrev = hp;
        const gritEnv = Math.exp(-t * (isLanding ? 24 : 38)) * 0.42
          + (t > 0.028 ? Math.exp(-(t - 0.028) * 52) * 0.20 : 0);
        out[i] = clamp(thump + tap + hp * gritEnv * 1.6, -0.95, 0.95);
      }
      return this.normalizeBufferRms(buf, isLanding ? 0.115 : 0.095, 0.82);
    };
    return {
      steps: Array.from({ length: 5 }, (_, i) => makeStep(i + 1, false)),
      landings: Array.from({ length: 2 }, (_, i) => makeStep(i + 11, true)),
    };
  }

  async loadBank(bank){
    const file=this.sampleManifest?.banks[bank]?.[0];if(!file)return false;
    let buffer=this.decoded.get(file);
    if(!buffer){
      let task=this.decodePending.get(file);
      if(!task){task=new Promise((resolve,reject)=>{this.decodeJobs.push(async()=>{try{const r=await fetchCachedAsset(new URL(file,this.sampleBase));const value=await this.ctx.decodeAudioData(await r.arrayBuffer());this.decoded.set(file,value);resolve(value);}catch(e){reject(e);}});this.pumpDecoders();});this.decodePending.set(file,task);task.finally(()=>this.decodePending.delete(file)).catch(()=>{});}
      buffer=await task;
    }
    this.decoded.delete(file);this.decoded.set(file,buffer);this.banks.set(bank,[buffer]);this.bankFiles.set(bank,file);
    // Cap idle PCM buffers; active voices retain their own buffer until stopped.
    let bytes=[...this.decoded.values()].reduce((n,b)=>n+b.length*b.numberOfChannels*4,0);
    for(const [old,b]of this.decoded){if(bytes<=32*1048576&&this.decoded.size<=80)break;if(old===file)continue;this.decoded.delete(old);bytes-=b.length*b.numberOfChannels*4;for(const [name,f]of this.bankFiles)if(f===old){this.banks.delete(name);this.bankFiles.delete(name);}}
    this.sampleCount=this.decoded.size;this.decodedBytes=bytes;return true;
  }
  pumpDecoders(){while(this.activeDecoders<2&&this.decodeJobs.length){this.activeDecoders++;this.decodeJobs.shift()().finally(()=>{this.activeDecoders--;this.pumpDecoders();});}}
  switchWeapon(id, prepared) {
    this.cancelReload();
    this.cancelDraw();
    if (!id) return;
    if (!prepared?.has(id)) {
      prepared?.add(id);
      this.prepareWeapon(id);
    }
    this.draw(id);
  }
  localShot(weapon, options) {
    this.cancelDraw();
    this.shot(weapon, 0, 0, options);
  }
  prepareWeapon(id){
    const prefix=this.weaponId(id),extra=new Set(Object.values(UTILITY_AUDIO[id]||{}));
    // Animation events use anim_weapon_* names, which do not share the gun's prefix.
    for(const empty of [false,true])for(const {bank} of reloadProfile(getWeapon(id).id,empty)?.sounds||[])extra.add(bank);
    for(const bank of Object.keys(this.sampleManifest?.banks||{}))if(bank.toLowerCase().startsWith(prefix.toLowerCase())||extra.has(bank))this.loadBank(bank).catch(()=>{});
  }
  prepareRevolver(){this.cancelChannel('revolver-prepare');return this.play('anim_weapon_revolver_barrelroll',{level:.5,channel:'revolver-prepare'});}

  utilityEvent(event,listener,myId){
    if((event.type==='grenade_cancelled'&&event.playerId===myId)||(event.type==='grenade_thrown'&&event.shooterId===myId))this.cancelChannel('utility-pin');
    const sound=utilitySound(event,listener,myId);if(!sound)return;
    this.lastUtility={event:event.type,weapon:event.weapon,bank:sound.bank,distance:sound.distance||0};
    this.play(sound.bank,sound);if(sound.layer)this.play(sound.layer,{...sound,level:sound.level*.55});
  }

  setVolume(value) {
    this.volume = clamp(value, 0, 1);
    if (this.master) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
  }

  weaponId(id, options = {}) {
    const value = String(id || this.lastWeapon).toLowerCase();
    if (value === 'pistol') return 'glock';
    return ({ ak: 'ak47', 'ak-47': 'ak47', m4: 'm4a1', 'm4a1-s': 'm4a1', m4a1s: 'm4a1', glock18: 'glock', 'usp-s': 'usp' })[value] || value;
  }

  play(bank, { level = 0.5, pan = 0, distance = 0, delay = 0, rate = 1, channel = 'effect', loop=false, lowpassHz = 0 } = {}) {
    if (!this.ready) return null;
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') void this.ensureRunning();
    const samples = this.banks.get(bank);
    if (!samples?.length){
      if(this.sampleManifest?.banks[bank]){const requested=performance.now(),epoch=this.playEpoch,channelEpoch=this.channelEpochs.get(channel)||0;this.loadBank(bank).then(ok=>{const elapsed=(performance.now()-requested)/1000;if(ok&&!loop&&epoch===this.playEpoch&&channelEpoch===(this.channelEpochs.get(channel)||0)&&elapsed<Math.max(.35,delay+.2))this.play(bank,{level,pan,distance,delay:Math.max(0,delay-elapsed),rate,channel,loop,lowpassHz});}).catch(()=>{});}
      return null;
    }
    if (channel === 'step-remote' && [...this.voices].filter(voice => voice.channel === channel).length >= 12) return null;
    if (['remote','utility'].includes(channel) && [...this.voices].filter(voice => voice.channel === channel).length >= 20) return null;
    if (this.voices.size >= 64) this.stopVoice(this.voices.values().next().value);
    const c = this.ctx, source = c.createBufferSource(), gain = c.createGain(), panner = c.createStereoPanner();
    source.loop=loop;source.buffer = samples[Math.floor(Math.random() * samples.length)]; source.playbackRate.value = clamp(rate, 0.75, 1.25);
    gain.gain.value = clamp(level, 0, 1.2); panner.pan.value = clamp(pan, -1, 1);
    const nodes = [source, gain, panner];
    if (distance > 3 || lowpassHz > 0) {
      const filter = c.createBiquadFilter(); filter.type = 'lowpass';
      const distCutoff = Math.max(1100, 14500 / (1 + Math.max(0, distance) * 0.025));
      // A low-rate playback context may cap this below the normal distance cutoff.
      const cutoff = lowpassHz > 0 ? Math.min(lowpassHz, distCutoff) : distCutoff;
      filter.frequency.value = Math.min(cutoff, c.sampleRate / 2);
      filter.Q.value = 0.5;
      source.connect(filter); filter.connect(gain); nodes.push(filter);
    } else source.connect(gain);
    gain.connect(panner); panner.connect(this.mix);
    const voice = { source, nodes, channel }; this.voices.add(voice);
    source.onended = () => this.releaseVoice(voice);
    source.start(c.currentTime + Math.max(0, delay));
    return voice;
  }

  shotAt(weapon, source, listener, yaw, { horizontalOnly = false, range = Infinity, ...options } = {}) {
    const { distance, pan } = soundPosition(source, listener, yaw, horizontalOnly);
    if (distance < range) this.shot(weapon, distance, pan, options);
  }

  shot(id = 'ak47', distance = 0, pan = 0, options = {}) {
    if (!this.ready) return;
    const weapon = this.weaponId(id, options), remote = options.remote ?? distance > 0;
    if (weapon === 'knife') { this.knife(options.heavy?'heavySwing':'swing', distance, pan); return; }
    if (!remote) { this.lastWeapon = weapon; if (options.team) this.lastTeam = options.team; }
    const gap = Math.max(0, Number(distance) || 0), farBank = `${weapon}Far`;
    const bank = remote && gap >= 26 && this.banks.has(farBank) ? farBank : weapon;
    const base = { ak47: 0.66, m4a1: 0.65, awp: 0.72, glock: 0.65, usp: 0.70 }[weapon] || 0.6;
    const level = remote ? base * 0.80 / (1 + gap * 0.045) : base;
    let delay=0;
    if(options.burstIndex&&options.shooterId){
      // A snapshot may contain two rounds. Preserve their spacing on the audio clock.
      const now=this.ctx.currentTime,previous=this.burstVoices.get(options.shooterId)??0;
      if(options.burstIndex>1)delay=Math.max(0,previous+getWeapon(id).burstShotInterval-now);
      for(const [shooter,at] of this.burstVoices)if(at<now-1)this.burstVoices.delete(shooter);
      this.burstVoices.set(options.shooterId,now+delay);
    }
    this.play(bank, { level, delay, distance: remote ? gap : 0, pan: remote ? pan : 0, rate: 0.99 + Math.random() * 0.02, channel: remote ? 'remote' : 'shot' });
    if (weapon === 'awp' && !remote) {
      this.play('awpBack', { level: 0.36, delay: 0.43, channel: 'bolt' });
      this.play('awpForward', { level: 0.36, delay: 0.81, channel: 'bolt' });
    }
  }

  knife(kind = 'swing', distance = 0, pan = 0) {
    const gap = Math.max(0, Number(distance) || 0);
    const bank={wall:'knifeWall',hit:'knifeHit',heavyHit:'knifeHeavyHit',heavySwing:'knifeHeavySwing'}[kind]||'knifeSwing';
    const voice=this.play(bank, {
      level: (kind === 'swing' ? 0.62 : 0.76) / (1 + gap * 0.13), pan, distance: gap, channel: gap > 0 ? 'remote' : 'effect',
    });
    if(voice&&gap===0){this.lastKnife={kind,bank,at:this.ctx.currentTime};if(kind==='heavySwing')this.heavySwingCount=(this.heavySwingCount||0)+1;}
  }

  hit({ headshot = false, armor = false, weapon = '', heavy=false } = {}) {
    if (!this.ready || this.ctx.currentTime - this.lastHitAt < 0.035) return;
    this.lastHitAt = this.ctx.currentTime;
    if (weapon === 'knife') this.knife(heavy?'heavyHit':'hit');
    else if (headshot) this.headshot({ armor });
    else this.play(armor ? 'armorHit' : 'bodyHit', { level: 0.90, channel: 'feedback' });
  }

  headshot({ armor = false } = {}) { this.play(armor ? 'headArmor' : 'headHit', { level: 1.0, channel: 'feedback' }); }

  kill({ headshot = false } = {}) {
    if (!this.ready || this.ctx.currentTime - this.lastKillAt < 0.06) return;
    this.lastKillAt = this.ctx.currentTime;
    // The hit event already supplies the head impact; avoid playing it twice on a lethal shot.
    this.play('kill', { level: headshot ? 1.05 : 0.96, channel: 'feedback' });
  }

  weaponReload(id = this.lastWeapon, options = {}) {
    if (!this.ready) return;
    const weapon=this.weaponId(id,options),w=getWeapon(id==='glock'?'pistol':id),profile=reloadProfile(w.id,options.empty);
    this.cancelReload();this.lastWeapon=weapon;if(options.team)this.lastTeam=options.team;
    const duration=clamp(options.duration||w.reloadTime,.1,8),elapsed=Math.max(0,options.elapsed||0);
    const sequence=w.reloadStyle==='shell'?[{fraction:.7,bank:`${weapon}Shell`}]:profile?.sounds||[];
    for(const {fraction,bank} of sequence){const delay=fraction*duration-elapsed;if(delay>=-.035)this.play(bank,{level:.66,delay:Math.max(0,delay),channel:'reload'});}
  }

  reload(id = this.lastWeapon, options = {}) { this.weaponReload(id, options); }
  draw(id){
    this.cancelDraw();const weapon=this.weaponId(id),bank=id==='c4'?'bombDraw':weapon+'Draw';
    const voice=this.play(bank,{level:.68,channel:'draw'});
    if(voice){this.drawCount=(this.drawCount||0)+1;this.lastDraw={weapon:id,bank,at:this.ctx.currentTime};}
    return voice;
  }
  utilityAmbient(snapshot,position){
    this.fireVoices||=new Map();
    const near=(snapshot.fires||[]).map(f=>({id:f.id,d:Math.hypot(f.x-position.x,f.y-position.y,f.z-position.z)})).filter(f=>f.d<24).sort((a,b)=>a.d-b.d).slice(0,2);
    for(const [id,voice]of this.fireVoices)if(!near.some(f=>f.id===id)||voice.released){this.stopVoice(voice);this.fireVoices.delete(id);}
    for(const f of near){let voice=this.fireVoices.get(f.id);if(!voice){voice=this.play('fireLoop',{level:.15/(1+f.d*.12),distance:f.d,loop:true,channel:'fire'});if(voice)this.fireVoices.set(f.id,voice);}if(voice)voice.nodes[1].gain.setTargetAtTime(.15/(1+f.d*.12),this.ctx.currentTime,.1);}
  }
  cancelChannel(channel){this.channelEpochs.set(channel,(this.channelEpochs.get(channel)||0)+1);for(const voice of [...this.voices])if(voice.channel===channel)this.stopVoice(voice);}
  cancelDraw(){this.cancelChannel('draw');}
  releaseVoice(voice) {
    if (!voice || voice.released) return;
    voice.released = true;this.voices.delete(voice);voice.source.onended = null;
    for (const node of voice.nodes) node.disconnect();
  }
  stopVoice(voice) {
    if (!voice || voice.released) return;
    try { voice.source.stop(); } catch { /* Already ended. */ }
    // Suspended AudioContexts may defer onended until they resume. Disconnect
    // cancelled voices now, so leaving/reloading cannot retain their graphs.
    this.releaseVoice(voice);
  }
  cancelReload() {this.cancelChannel('reload');this.cancelChannel('bolt');}
  stopAll({keepSession=false}={}) {
    if(!keepSession)this.pauseLegacyKeepalive();
    this.burstVoices.clear();
    this.fireVoices?.clear();
    this.playEpoch++;
    for (const voice of [...this.voices]) this.stopVoice(voice);
    this.lastHitAt = this.lastKillAt = -Infinity;
  }

  footstep({ distance = 0, pan = 0, kind = 'footstep', isSelf = true, isEnemy = false, occluded = false } = {}) {
    if (!this.ready) return;
    const landing = kind === 'landing';
    const pool = landing && this.landingBuffers?.length ? this.landingBuffers : this.buffers;
    if (!pool?.length) return;
    const bank = landing && this.landingBuffers?.length ? 'footstepLanding' : 'footstep';
    this.banks.set(bank, pool);
    if (isSelf) {
      // Calibrated against AK-47 gunfire (-20.2 dB RMS):
      // self step ~ -30.9 dB (-10.7 dB below gunfire), self landing ~ -27.7 dB.
      this.play(bank, {
        level: landing ? 0.36 : 0.30,
        pan: 0,
        distance: 0,
        rate: landing ? 0.82 + Math.random() * 0.10 : 0.93 + Math.random() * 0.14,
        channel: 'step',
      });
      return;
    }
    const maxRange = landing ? 28 : 24;
    const gap = Math.max(0, Number(distance) || 0);
    if (gap >= maxRange) return;
    const falloff = Math.pow(Math.max(0, 1 - gap / maxRange), 1.35);
    // Close enemy @3m ~ -29.2 dB (clear tactical cue, ~9 dB below gunfire);
    // close teammate @3m ~ -33.1 dB (~4 dB softer than enemy so teammates don't mask enemies).
    const base = isEnemy ? (landing ? 0.52 : 0.44) : (landing ? 0.34 : 0.28);
    const level = base * falloff * (occluded ? 0.78 : 1.0);
    if (level < 0.012) return;
    this.play(bank, {
      level,
      pan: clamp(pan, -1, 1),
      distance: gap,
      rate: landing ? 0.82 + Math.random() * 0.10 : 0.92 + Math.random() * 0.16,
      channel: 'step-remote',
      lowpassHz: occluded ? Math.max(950, 1900 / (1 + gap * 0.04)) : 0,
    });
  }

  step() {
    this.footstep({ isSelf: true, kind: 'footstep' });
  }

  // Kept for legacy menu/round notifications only; guns, impacts, kills and reloads use samples.
  beep(hz = 900, duration = 0.06, volume = 0.1) {
    if (!this.ready) return;
    if (this.voices.size >= 64) this.stopVoice(this.voices.values().next().value);
    const c = this.ctx, t = c.currentTime, source = c.createOscillator(), gain = c.createGain();
    source.frequency.value = clamp(hz, 40, 12000); gain.gain.setValueAtTime(clamp(volume, 0.001, 0.3), t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + Math.max(0.01, duration)); source.connect(gain); gain.connect(this.mix);
    const voice = { source, nodes: [source, gain], channel: 'ui' }; this.voices.add(voice);
    source.onended = () => this.releaseVoice(voice);
    source.start(t); source.stop(t + Math.max(0.01, duration));
  }
}

// Pure Web Audio music playback avoids MediaElementAudioSourceNode + src resets,
// which suspend/mute AudioContext on iOS Safari and WKWebView after the first cue ends.
export class MusicVoices {
  constructor(audio) {
    this.audio = audio;
    this.voices = [];
    this.current = null;
    this.master = null;
    this.volume = 1;
    this._epoch = 0;
  }

  ensureMaster() {
    const ctx = this.audio?.ctx;
    if (!ctx || typeof ctx.createGain !== 'function') return null;
    if (!this.master) {
      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      if (this.audio.mix) this.master.connect(this.audio.mix);
    }
    return this.master;
  }

  clear(voice) {
    if (!voice) return;
    clearTimeout(voice.timer);
    voice.timer = null;
    voice.lease++;
    if (voice.kind === 'buffer') {
      voice.ended = true;
      if (voice.source) {
        voice.source.onended = null;
        try { voice.source.stop(); } catch {}
        try { voice.source.disconnect(); } catch {}
        voice.source = null;
      }
      if (voice.gain) {
        try { voice.gain.disconnect(); } catch {}
        voice.gain = null;
      }
    } else if (voice.media) {
      voice.media.onended = null;
      voice.media.onerror = null;
      try { voice.media.pause(); } catch {}
      // Never call removeAttribute('src') / load() on mobile WebViews: it drops audio session state.
      if (voice.url) {
        try { URL.revokeObjectURL(voice.url); } catch {}
        voice.url = null;
      }
    }
    if (this.current === voice) this.current = null;
    const idx = this.voices.indexOf(voice);
    if (idx >= 0) this.voices.splice(idx, 1);
  }

  envelope(voice, value, seconds) {
    const ctx = this.audio?.ctx;
    if (voice.kind === 'buffer' && voice.gain && ctx) {
      const param = voice.gain.gain;
      const t = ctx.currentTime;
      if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(t);
      else {
        const start = param.value;
        param.cancelScheduledValues(t);
        param.setValueAtTime(start, t);
      }
      param.linearRampToValueAtTime(value, t + Math.max(0.001, seconds));
    } else if (voice.media) {
      const masterScale = Number.isFinite(this.audio?.volume) ? this.audio.volume : 1;
      voice.media.volume = Math.max(0, Math.min(1, value * this.volume * masterScale));
    }
  }

  _activate(voice, previous, valid, done) {
    if (!valid()) {
      this.clear(voice);
      return false;
    }
    this.current = voice;
    this.voices.push(voice);
    const lease = voice.lease;
    const finish = () => {
      if (this.current === voice && voice.lease === lease) {
        this.clear(voice);
        done?.();
      }
    };
    if (voice.kind === 'buffer') {
      voice.source.onended = finish;
      this.envelope(voice, 1, previous ? 0.32 : 0.08);
      if (previous) {
        clearTimeout(previous.timer);
        this.envelope(previous, 0, 0.32);
        previous.timer = setTimeout(() => this.clear(previous), 365);
      }
      void this.audio?.ensureRunning?.();
      voice.source.start(this.audio.ctx.currentTime);
    } else {
      voice.media.onended = finish;
      voice.media.onerror = finish;
      this.envelope(voice, 1, 0);
      if (previous) this.clear(previous);
      if (voice.media.ended) finish();
    }
    return true;
  }

  async _startBuffer(blob, volume, valid, done, epoch) {
    const ctx = this.audio.ctx;
    const master = this.ensureMaster();
    if (!master) throw new Error('Audio master unavailable');
    const raw = await blob.arrayBuffer();
    if (epoch !== this._epoch || !valid()) return false;
    const decoded = await ctx.decodeAudioData(raw);
    if (epoch !== this._epoch || !valid()) return false;
    this.setVolume(volume);
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = decoded;
    gain.gain.cancelScheduledValues(ctx.currentTime);
    gain.gain.setValueAtTime(0, ctx.currentTime);
    source.connect(gain);
    gain.connect(master);
    const voice = { kind: 'buffer', source, gain, lease: 1, timer: null, ended: false };
    return this._activate(voice, this.current, valid, done);
  }

  async _startFallbackMedia(blob, volume, valid, done, epoch) {
    if (typeof Audio !== 'function') throw new Error('Audio element unavailable');
    if (epoch !== this._epoch || !valid()) return false;
    const media = new Audio();
    media.preload = 'none';
    media.playsInline = true;
    const masterScale = Number.isFinite(this.audio?.volume) ? this.audio.volume : 1;
    media.volume = Math.max(0, Math.min(1, volume * masterScale));
    const url = URL.createObjectURL(blob);
    media.src = url;
    const voice = { kind: 'media', media, url, lease: 1, timer: null };
    try {
      await media.play();
    } catch (error) {
      this.clear(voice);
      throw error;
    }
    if (epoch !== this._epoch) {
      this.clear(voice);
      return false;
    }
    this.volume = Math.max(0, Math.min(1, Number(volume) || 0));
    return this._activate(voice, this.current, valid, done);
  }

  async start(blob, volume, valid, done) {
    const epoch = this._epoch;
    const ctx = this.audio?.ctx;
    const canUseBuffer = Boolean(
      ctx &&
      typeof ctx.decodeAudioData === 'function' &&
      typeof ctx.createBufferSource === 'function' &&
      typeof ctx.createGain === 'function' &&
      typeof blob?.arrayBuffer === 'function',
    );
    if (canUseBuffer) {
      try {
        return await this._startBuffer(blob, volume, valid, done, epoch);
      } catch (err) {
        if (epoch !== this._epoch || !valid()) return false;
        // Fall through to standalone un-routed HTMLAudioElement if decoding fails.
      }
    }
    return this._startFallbackMedia(blob, volume, valid, done, epoch);
  }

  fadeOut() {
    const voice = this.current;
    if (!voice) return;
    if (voice.kind === 'buffer' && voice.source) voice.source.onended = null;
    else if (voice.media) {
      voice.media.onended = null;
      voice.media.onerror = null;
    }
    this.envelope(voice, 0, 0.4);
    clearTimeout(voice.timer);
    voice.timer = setTimeout(() => this.clear(voice), 465);
  }

  setVolume(volume) {
    this.volume = Math.max(0, Math.min(1, Number(volume) || 0));
    if (this.master && this.audio?.ctx) {
      this.master.gain.setTargetAtTime(this.volume, this.audio.ctx.currentTime, 0.02);
    }
    if (this.current?.kind === 'media' && this.current.media) {
      const masterScale = Number.isFinite(this.audio?.volume) ? this.audio.volume : 1;
      this.current.media.volume = Math.max(0, Math.min(1, this.volume * masterScale));
    }
  }

  stop() {
    this._epoch++;
    for (const voice of [...this.voices]) this.clear(voice);
    this.current = null;
  }

  get playing() {
    if (!this.current) return false;
    return this.current.kind === 'buffer'
      ? !this.current.ended
      : !this.current.media.paused;
  }
}

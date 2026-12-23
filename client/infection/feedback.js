import { preferences } from '../persistence.js';

export function feedback() {
  const samples = new Map(),
    voices = new Set();
  let ctx, bus;
  function unlock() {
    if (!window.AudioContext) return;
    try {
      if (!ctx) {
        ctx = new AudioContext();
        bus = ctx.createGain();
        bus.connect(ctx.destination);
      }
      const volume = Number(preferences.getItem('dust2.volume') ?? 0.6);
      bus.gain.value = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0.6;
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
    } catch {
      /* Browser audio permission may be unavailable. */
    }
  }
  function voice(src, volume, seconds) {
    if (voices.size >= 20) return;
    const gain = ctx.createGain(),
      now = ctx.currentTime;
    gain.gain.value = volume;
    if (seconds) gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
    src.connect(gain);
    gain.connect(bus);
    voices.add(src);
    src.onended = () => {
      voices.delete(src);
      src.disconnect();
      gain.disconnect();
    };
    src.start();
    if (seconds) src.stop(now + seconds);
  }
  function tone(hz, duration = 0.12, vol = 0.05, type = 'triangle') {
    if (!bus || ctx.state !== 'running') return;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = hz;
    osc.frequency.exponentialRampToValueAtTime(hz * 0.36, ctx.currentTime + duration);
    voice(osc, vol, duration);
  }
  function preload(key) {
    if (!key || !bus || samples.has(key)) return;
    samples.set(key, null);
    fetch('sound/' + key)
      .then((r) => {
        if (!r.ok) throw Error('audio unavailable');
        return r.arrayBuffer();
      })
      .then((bytes) => ctx.decodeAudioData(bytes))
      .then((buffer) => samples.set(key, buffer))
      .catch(() => {});
  }
  function play(key, volume) {
    if (!bus || ctx.state !== 'running') return;
    const buffer = samples.get(key);
    if (!buffer) {
      preload(key);
      tone(
        key === 'blast' ? 80 : key === 'slash' ? 229 : 137,
        key === 'blast' ? 0.45 : 0.09,
        volume * 0.32,
        'sawtooth'
      );
      return;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    voice(source, volume);
  }
  function reset() {
    for (const source of voices) source.stop();
    voices.clear();
  }
  return { unlock, play, preload, tone, reset };
}

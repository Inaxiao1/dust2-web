import {nativeHost} from './native-host.js';
const KEY = 'dust2.runtime-diagnostics.v1';

// Received snapshot spacing includes scheduling delays on the client. It is
// useful alongside frame stalls and ping, not a measurement of network RTT.
export function matchTimings(frames, intervals, actors, round) {
  const sorted = values => values.sort((a,b)=>a-b);
  const percentile = (values, ratio) => Math.round((values[Math.ceil(values.length * ratio)-1] || 0)*100)/100;
  const times = sorted(frames.map(sample=>sample.frame));
  const p95 = key => percentile(sorted(frames.map(sample=>sample[key])), .95);
  const arrivals = sorted(intervals.slice());
  let scheduledActions=0, fadingActions=0, remoteWeapons=0;
  for(const actor of actors){
    scheduledActions+=actor.mixer?.stats.actions.inUse || 0;
    fadingActions+=actor.fadingActions.size;
    remoteWeapons+=actor.weaponCache.size;
  }
  return {
    round, samples:times.length, frameP95Ms:percentile(times,.95), frameP99Ms:percentile(times,.99),
    frameMaxMs:percentile(times,1), framesOver50Ms:times.filter(ms=>ms>50).length,
    cpuP95Ms:p95('cpu'), actorsP95Ms:p95('actors'), renderSubmitP95Ms:p95('render'),
    snapshotIntervals:arrivals.length, snapshotGapP95Ms:percentile(arrivals,.95),
    snapshotGapMaxMs:percentile(arrivals,1), scheduledActions, fadingActions, remoteWeapons
  };
}

/** Bounded, local-only evidence survives a reload; no player names or room codes. */
export class RuntimeDiagnostics {
  constructor(storage = null) {
    this.storage = storage; this.events = []; this.samples = []; this.previous = null;
    try { this.previous = JSON.parse(storage?.getItem(KEY) || 'null'); } catch {}
    this.startedAt = new Date().toISOString();
  }
  event(type, detail = {}) {
    this.events.push({ at: new Date().toISOString(), type, ...detail });
    if (this.events.length > 40) this.events.shift();
    this.save();
  }
  sample(metrics) {
    this.samples.push({ at: new Date().toISOString(), ...metrics });
    if (this.samples.length > 60) this.samples.shift();
    this.save();
  }
  current() { return { version: 1, startedAt: this.startedAt, events: this.events, samples: this.samples }; }
  save() { try { this.storage?.setItem(KEY, JSON.stringify(this.current())); } catch {} }
  report() { return { ...this.current(), previous: this.previous }; }
  download() {
    if(nativeHost.installed){nativeHost.request('exportDiagnostics',{data:this.report()}).catch(error=>alert('诊断导出失败：'+error.message));return;}
    const url = URL.createObjectURL(new Blob([JSON.stringify(this.report(), null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'dust2-runtime-diagnostics.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function disconnectMessage(code, reason) {
  if (reason === 'AFK') return '您因挂机超过 2 分钟已被移出房间，可随时重新加入对局。';
  if (reason === 'Client too slow') return '游戏连接因接收积压中断。可降低画质后重新加入；运行诊断已保存在本机。';
  if (reason === 'Rate limit') return '游戏连接因请求过于频繁中断。请重新加入，或导出运行诊断。';
  if (code === 1012 || code === 1013) return '服务器正在重启或繁忙，请稍后重新加入。';
  return `游戏连接已断开（${code}）。点击加入房间重新连接；可导出运行诊断。`;
}

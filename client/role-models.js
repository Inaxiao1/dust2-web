import { fetchAssetDownload } from './download-origin.js';
import { allowOptionalPrefetch } from './device-profile.js';
import { createTimedSignal } from './timed-signal.js';

// URLs are relative to the room directory, including when the lobby supplies
// a different <base> for shared game assets.
export async function readRoomModel(url, signal, background = false) {
  const deadline = createTimedSignal(signal, 15000);
  try {
    const response = await fetchAssetDownload(new URL(url.replace(/^\//, ''), location.href), {
      signal: deadline.signal,
      priority: background ? 'low' : 'auto',
    });
    if (!response.ok) throw Object.assign(Error('HTTP ' + response.status), { status: response.status });
    return await response.arrayBuffer();
  } finally {
    deadline.cleanup();
  }
}

// Per-match sources survive round resets. A mode supplies the decoder. The
// first-person decoder may borrow a material, never a skeleton or mixer.
export class RoleModels {
  constructor(models, parse, { signal, read = readRoomModel } = {}) {
    this.models = models;
    this.parse = parse;
    this.read = read;
    this.ready = { first: new Map(), third: new Map() };
    this.loading = new Map();
    this.unavailableRigs = new Set();
    this.controller = new AbortController();
    this.parent = signal;
    this.abort = () => this.dispose();
    if (signal?.aborted) this.dispose();
    else signal?.addEventListener('abort', this.abort, { once: true });
  }
  get(role, view) {
    return this.ready[view].get(role);
  }
  request(role, view, background = false) {
    const url = this.models[role]?.[view] || (view === 'first' && this.models[role]?.rig);
    if (this.controller.signal.aborted || !url || this.get(role, view))
      return Promise.resolve(this.get(role, view));
    const key = view + '/' + role;
    let job = this.loading.get(key);
    if (job) {
      // The user transformed during prefetch. The same job can now fall
      // back to a full model if the compact view is unavailable.
      if (!background) job.demand = true;
      return job.promise;
    }
    job = { demand: !background };
    this.loading.set(key, job);
    job.promise = this.load(role, view, url, job)
      .catch((error) => {
        if (!this.controller.signal.aborted && job.demand)
          console.warn('角色使用简模', role, view, error.message);
      })
      .finally(() => this.loading.delete(key));
    return job.promise;
  }
  async load(role, view, url, job) {
    const { signal } = this.controller;
    const decode = async (path, material) => {
      const bytes = await this.read(path, signal, !job.demand);
      if (signal.aborted) return;
      const asset = await this.parse(role, view, bytes, material);
      if (signal.aborted) {
        asset.dispose();
        return;
      }
      this.ready[view].set(role, asset);
      return asset;
    };
    const { rig } = this.models[role];
    if (rig && view === 'first' && !this.get(role, 'third')) await this.request(role, 'third');
    const material = view === 'first' && this.get(role, 'third')?.sharedMaterial;
    if (rig && material && !this.unavailableRigs.has(rig)) {
      try {
        return await decode(rig, material);
      } catch (error) {
        // A larger request would make congestion worse.
        if (error.status === 429 || error.name === 'TimeoutError' || error.name === 'AbortError') throw error;
        // A broken versioned file should not be decoded again on every swap.
        if (!signal.aborted) this.unavailableRigs.add(rig);
      }
    }
    if (!signal.aborted && job.demand) {
      if (view === 'first' && url === rig) throw Error('第一人称共享材质不可用');
      return decode(url);
    }
  }
  async prewarm(connection = globalThis.navigator?.connection) {
    if (this.warmed || !allowOptionalPrefetch(connection)) return;
    this.warmed = true;
    // At most two compact views, one at a time, only after the first live frame.
    let budget = 2 * 1024 * 1024,
      slots = 2;
    for (const [role, { rig, rigBytes }] of Object.entries(this.models)) {
      if (!slots || this.controller.signal.aborted) break;
      if (
        !rig ||
        !this.get(role, 'third')?.sharedMaterial ||
        this.get(role, 'first') ||
        !Number.isSafeInteger(rigBytes) ||
        rigBytes <= 0 ||
        rigBytes > budget
      )
        continue;
      budget -= rigBytes;
      slots--;
      await this.request(role, 'first', true);
    }
  }
  dispose() {
    if (this.controller.signal.aborted) return;
    this.parent?.removeEventListener('abort', this.abort);
    this.controller.abort();
    for (const assets of [this.ready.first, this.ready.third]) {
      for (const asset of assets.values()) asset.dispose();
      assets.clear();
    }
    this.loading.clear();
  }
}

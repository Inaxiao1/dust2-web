import { fetchGameApi, getGameServerOrigins } from '../shared/static-runtime.js';
import { matchModes } from '../shared/match-modes.js';
import { canJoinQuickRoom } from '../shared/quick-join-rank.js';

async function recommendSameMap(mode, mapId, triedRooms, signal) {
  const params = new URLSearchParams({
    mode,
    preferredMap: mapId,
    sameMap: '1',
    ...(triedRooms.size ? { exclude: [...triedRooms].join(',') } : {}),
  });
  // The same-origin API does not have a per-node timeout. Bound that path too,
  // allowing the existing multi-origin fallback its per-node time budget.
  const budget = 3500;
  const request = new AbortController();
  const cancel = () => request.abort();
  const timer = setTimeout(cancel, budget * Math.max(1, getGameServerOrigins().length));
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const { response } = await fetchGameApi('/perf/quick-join.json?' + params, {
      cache: 'no-store',
      signal: request.signal,
      timeoutMs: budget,
    });
    if (response.ok) return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
  return null;
}

// One search per join attempt, shared by asset preflight and the socket.
// The transport owns its URL and credentials. A search never carries either
// from a rejected recommendation into the next room.
export class SameMapSearch {
  constructor({ map, mode, lookup = recommendSameMap, createOnMiss = false, registry = matchModes }) {
    this.map = map;
    this.mode = mode;
    this.registry = registry;
    this.lookup = lookup;
    this.createOnMiss = createOnMiss;
    this.originalRoom = null;
    this.triedRooms = new Set();
    this.attempts = 0;
    this.maxAttempts = 5;
    this.pending = false;
  }

  get available() {
    return !this.pending && this.attempts < this.maxAttempts;
  }

  async next(failedCode, signal) {
    if (!this.available || signal?.aborted) return null;
    const code = String(failedCode || '')
      .trim()
      .toUpperCase();
    if (code) {
      this.triedRooms.add(code);
      this.originalRoom ||= code;
    }
    this.attempts++;
    this.pending = true;
    try {
      const rec = await this.lookup?.(this.mode, this.map.id, this.triedRooms, signal);
      if (signal?.aborted) return null;
      if (!rec) {
        if (!this.createOnMiss) return null;
        const selection = this.registry.quickCreate([this.map], { mode: this.mode });
        return selection ? { action: 'create', ...selection } : null;
      }
      if (rec.action === 'full' || rec.clusterFull)
        return { action: 'full', message: rec.message || '当前全服人数已满，请稍后再试。' };
      const target = rec.action === 'join' ? rec.room : rec;
      if (target?.mapId !== this.map.id || !this.registry.supports(this.map, target.mode)) return null;
      if (rec.action === 'create') {
        if (this.mode !== 'any' && this.mode !== target.mode) return null;
        return rec;
      }
      if (
        rec.action !== 'join' ||
        !canJoinQuickRoom(target, {
          mode: this.mode,
          registry: this.registry,
          exclude: this.triedRooms,
        })
      )
        return null;
      const next = String(target.code || '')
        .trim()
        .toUpperCase();
      if (!/^[A-Z0-9]{4,12}$/.test(next)) return null;
      return { action: 'join', room: { ...target, code: next } };
    } finally {
      this.pending = false;
    }
  }
}

const ROOM_PASSWORD_STORAGE_KEY = 'cs.room.password.v1';
export function consumeStagedRoomPassword(expectedMapId, expectedRoomCode, isExisting) {
  try {
    const raw = sessionStorage.getItem(ROOM_PASSWORD_STORAGE_KEY);
    if (!raw) return '';
    const entry = JSON.parse(raw);
    if (!entry || typeof entry.password !== 'string' || !entry.password.trim()) {
      sessionStorage.removeItem(ROOM_PASSWORD_STORAGE_KEY);
      return '';
    }
    if (entry.at && Date.now() - Number(entry.at) > 5 * 60 * 1000) {
      sessionStorage.removeItem(ROOM_PASSWORD_STORAGE_KEY);
      return '';
    }
    if (expectedMapId && entry.mapId && entry.mapId !== expectedMapId) return '';
    if (isExisting) {
      if (entry.mode === 'create') return '';
      if (entry.room && expectedRoomCode && entry.room !== expectedRoomCode) return '';
    } else if (entry.mode === 'join') {
      return '';
    }
    return entry.password.trim().slice(0, 24);
  } catch {
    return '';
  }
}
export function clearStagedRoomPassword() {
  try {
    sessionStorage.removeItem(ROOM_PASSWORD_STORAGE_KEY);
  } catch {}
}
export function isPasswordChallenge({ code }) {
  return code === 'PASSWORD_REQUIRED' || code === 'WRONG_PASSWORD';
}
export function promptRoomPassword({ roomCode = '', message = '', isWrong = false, signal } = {}) {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const prev = document.getElementById('match-password-prompt');
    if (prev) prev.remove();
    const overlay = document.createElement('div');
    overlay.id = 'match-password-prompt';
    overlay.className = 'overlay';
    overlay.style.cssText = 'z-index:140;background:rgba(10,16,21,0.84);backdrop-filter:blur(10px);';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = `
      <section style="width:min(420px,92vw);background:#152024fa;border:1px solid #ffffff28;padding:22px 24px;box-shadow:0 24px 80px #000b;color:#eff2ed;display:flex;flex-direction:column;gap:12px;">
        <div>
          <span style="display:block;font-size:10.5px;font-weight:700;letter-spacing:0.16em;color:#e3bd6b;margin-bottom:4px;">LOCKED ROOM</span>
          <h2 style="margin:0;font-size:21px;"></h2>
        </div>
        <p style="margin:0;font-size:12.5px;line-height:1.55;color:${isWrong ? '#f4a4a4' : '#aabac0'};"></p>
        <form style="display:flex;flex-direction:column;gap:12px;">
          <div style="display:flex;border:1px solid #ffffff30;background:#0e171c;">
            <input type="password" maxlength="24" autocomplete="off" placeholder="请输入房间密码" style="flex:1;min-width:0;border:0;background:transparent;color:#eff2ed;padding:10px 12px;font-size:13.5px;outline:none;">
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" data-pw-cancel style="padding:9px 15px;border:1px solid #ffffff28;background:#213139;color:#e8efeb;font-size:12.5px;font-weight:600;cursor:pointer;">返回大厅</button>
            <button type="submit" style="padding:9px 18px;border:1px solid #f0cf84;background:linear-gradient(135deg,#ecc97b 0%,#d9ae52 100%);color:#161d21;font-size:12.5px;font-weight:800;cursor:pointer;">验证并进入 →</button>
          </div>
        </form>
      </section>
    `;
    overlay.querySelector('h2').textContent = roomCode ? '输入房间密码 · ' + roomCode : '输入房间密码';
    const msgEl = overlay.querySelector('p');
    msgEl.textContent = message || '该房间已设密码保护，请输入房间密码后加入。';
    const input = overlay.querySelector('input');
    const cancelBtn = overlay.querySelector('[data-pw-cancel]');
    const form = overlay.querySelector('form');
    const cancel = () => finish(null);
    const finish = (val) => {
      signal?.removeEventListener('abort',cancel);
      overlay.remove();
      resolve(val);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    cancelBtn.onclick = cancel;
    overlay.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        finish(null);
      }
    });
    form.onsubmit = (e) => {
      e.preventDefault();
      const val = input.value.trim().slice(0, 24);
      if (!val) {
        msgEl.textContent = '请输入房间密码。';
        msgEl.style.color = '#f4a4a4';
        input.focus();
        return;
      }
      finish(val);
    };
    document.body.append(overlay);
    setTimeout(() => input.focus(), 20);
  });
}

export async function copyRoomInvite(url, room, hud) {
  try {
    await navigator.clipboard.writeText(url.href);
    hud.toast('邀请链接已复制，发送给朋友即可加入');
  } catch {
    hud.toast(`房间 ${room} · ${url.href}`);
  }
}

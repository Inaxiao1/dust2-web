const STORAGE_KEY = 'dust2.desktop-guard.v1';

// Keys locked via W3C Keyboard Lock API while in desktop fullscreen.
// Captures Escape (short-press opens in-game pause/closes menus while staying fullscreen;
// Chromium still allows holding Escape ~1.5s as the built-in browser exit hatch),
// plus Ctrl+W/R/T/N/A/S/D and Tab at the browser level on Chromium.
export const LOCKED_GAME_KEYS = Object.freeze([
  'Escape',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyR',
  'KeyT',
  'KeyN',
  'ControlLeft',
  'ControlRight',
  'Tab',
]);
const FALLBACK_LOCKED_KEYS = Object.freeze(LOCKED_GAME_KEYS.filter(k => k !== 'Escape'));

export const DANGEROUS_CTRL_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyR',
  'KeyT',
  'KeyN',
  'KeyF',
  'KeyG',
  'KeyP',
  'KeyH',
  'KeyJ',
  'KeyL',
  'KeyQ',
  'Tab',
]);

function isEditableEvent(event) {
  const node = event?.composedPath?.().find(n => n?.nodeType === 1) || event?.target;
  return !!(
    node?.isContentEditable ||
    node?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [data-game-input="ignore"]')
  );
}

/**
 * Toy-safe desktop browser shortcut guard (no beforeunload traps or window.top access):
 * 1. Fullscreen + Chromium Keyboard Lock API (`navigator.keyboard.lock`) to intercept Ctrl+W/R/T/N.
 * 2. Capture-phase `keydown` preventDefault for Ctrl/Meta combinations during active matches.
 * 3. Gentle in-match reminder to use `C` to crouch or enter Fullscreen Lock when pressing Ctrl in windowed mode.
 */
export class DesktopShortcutGuard {
  constructor({
    win = globalThis.window,
    doc = globalThis.document,
    nav = globalThis.navigator,
    storage = null,
    isMatchActive = () => false,
    isTouchDevice = () => false,
    onWindowedCtrlHint = () => {},
  } = {}) {
    this.win = win || null;
    this.doc = doc || null;
    this.nav = nav || null;
    this.storage = storage;
    this.isMatchActive = isMatchActive;
    this.isTouchDevice = isTouchDevice;
    this.onWindowedCtrlHint = onWindowedCtrlHint;

    this.keyboardLocked = false;
    this.escapeLocked = false;
    this.keyboardLockDenied = false;
    this.lastCtrlHintAt = 0;
    this.ctrlHintShownForMatch = false;
    this.listeners = new Set();
    this.autoFullscreen = this._loadAutoFullscreen();

    this._onFullscreenChange = () => {
      if (this.isFullscreen()) {
        if (!this.isTouchDevice()) void this.lockKeyboard();
      } else {
        this.unlockKeyboard();
      }
      this._notify();
    };

    this._onKeyDown = (event) => {
      if (!event || !this.isMatchActive()) return;
      const code = event.code || '';
      if (code === 'Escape' && this.isFullscreen()) {
        event.preventDefault?.();
        return;
      }
      if (isEditableEvent(event)) return;
      const hasModifier = Boolean(event.ctrlKey || event.metaKey);
      if (hasModifier && DANGEROUS_CTRL_CODES.has(code)) {
        event.preventDefault?.();
      }
      if (this.isTouchDevice() || this.keyboardLocked) return;
      const isCtrlKey = code === 'ControlLeft' || code === 'ControlRight';
      const isCtrlW = Boolean(event.ctrlKey) && code === 'KeyW';
      if (isCtrlKey || isCtrlW) {
        const now = Date.now();
        if (isCtrlW || !this.ctrlHintShownForMatch || now - this.lastCtrlHintAt > 45000) {
          this.ctrlHintShownForMatch = true;
          this.lastCtrlHintAt = now;
          this.onWindowedCtrlHint(this.getState());
        }
      }
    };

    this.doc?.addEventListener?.('fullscreenchange', this._onFullscreenChange);
    this.win?.addEventListener?.('keydown', this._onKeyDown, { capture: true });
  }

  _loadAutoFullscreen() {
    try {
      const raw = this.storage?.getItem?.(STORAGE_KEY);
      if (!raw) return true;
      const parsed = JSON.parse(raw);
      return typeof parsed?.autoFullscreen === 'boolean' ? parsed.autoFullscreen : true;
    } catch {
      return true;
    }
  }

  setAutoFullscreen(enabled) {
    this.autoFullscreen = Boolean(enabled);
    try {
      this.storage?.setItem?.(STORAGE_KEY, JSON.stringify({ autoFullscreen: this.autoFullscreen }));
    } catch {}
    this._notify();
  }

  resetMatchHints() {
    this.ctrlHintShownForMatch = false;
    this.lastCtrlHintAt = 0;
  }

  isFullscreenSupported() {
    const el = this.doc?.documentElement;
    return Boolean(el && typeof el.requestFullscreen === 'function' && this.doc?.fullscreenEnabled !== false);
  }

  isKeyboardLockSupported() {
    return Boolean(!this.keyboardLockDenied && this.nav?.keyboard && typeof this.nav.keyboard.lock === 'function');
  }

  isFullscreen() {
    return Boolean(this.doc?.fullscreenElement);
  }

  getState() {
    return {
      fullscreen: this.isFullscreen(),
      fullscreenSupported: this.isFullscreenSupported(),
      keyboardLocked: this.keyboardLocked,
      escapeLocked: this.escapeLocked,
      keyboardLockSupported: this.isKeyboardLockSupported(),
      autoFullscreen: this.autoFullscreen,
    };
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _notify() {
    const state = this.getState();
    for (const listener of this.listeners) {
      try { listener(state); } catch {}
    }
  }

  async lockKeyboard() {
    if (!this.isFullscreen() || !this.nav?.keyboard || typeof this.nav.keyboard.lock !== 'function') {
      this.keyboardLocked = false;
      this.escapeLocked = false;
      this._notify();
      return false;
    }
    try {
      await this.nav.keyboard.lock([...LOCKED_GAME_KEYS]);
      this.keyboardLocked = true;
      this.escapeLocked = true;
      this.keyboardLockDenied = false;
    } catch {
      // Fallback: if a browser rejects locking 'Escape' specifically, still lock Ctrl+W/Tab.
      try {
        await this.nav.keyboard.lock([...FALLBACK_LOCKED_KEYS]);
        this.keyboardLocked = true;
        this.escapeLocked = false;
        this.keyboardLockDenied = false;
      } catch {
        this.keyboardLocked = false;
        this.escapeLocked = false;
        this.keyboardLockDenied = true;
      }
    }
    this._notify();
    return this.keyboardLocked;
  }

  unlockKeyboard() {
    if (this.keyboardLocked || this.nav?.keyboard?.unlock) {
      try {
        this.nav?.keyboard?.unlock?.();
      } catch {}
    }
    this.keyboardLocked = false;
    this.escapeLocked = false;
  }

  async requestFullscreenOnly() {
    if (this.isFullscreen()) {
      return { ok: true, reason: 'already-fullscreen', ...this.getState() };
    }
    if (!this.isFullscreenSupported()) {
      return { ok: false, reason: 'unsupported', ...this.getState() };
    }
    const el = this.doc.documentElement;
    try {
      await el.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      try {
        await el.requestFullscreen();
      } catch {
        return { ok: false, reason: 'denied', ...this.getState() };
      }
    }
    return { ok: this.isFullscreen(), reason: this.isFullscreen() ? 'fullscreen' : 'denied', ...this.getState() };
  }

  async enterFullscreenLock() {
    if (!this.isFullscreen()) {
      const fs = await this.requestFullscreenOnly();
      if (!fs.ok) return fs;
    }
    const locked = await this.lockKeyboard();
    return { ok: this.isFullscreen(), reason: locked ? 'locked' : 'fullscreen-only', ...this.getState() };
  }

  async exitFullscreenLock() {
    this.unlockKeyboard();
    if (this.isFullscreen() && typeof this.doc?.exitFullscreen === 'function') {
      try {
        await this.doc.exitFullscreen();
      } catch {}
    }
    this._notify();
    return this.getState();
  }

  destroy() {
    this.unlockKeyboard();
    this.doc?.removeEventListener?.('fullscreenchange', this._onFullscreenChange);
    this.win?.removeEventListener?.('keydown', this._onKeyDown, { capture: true });
    this.listeners.clear();
  }
}

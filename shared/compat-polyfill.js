/**
 * Minimal ES2022 / Web API compatibility polyfills for older mobile WebViews
 * (e.g. iOS 14–15.3 Safari / WKWebView, Chromium / Android System WebView < 103).
 * Safe to invoke multiple times; never overrides native implementations.
 */
export function installBrowserCompatPolyfills(g = globalThis) {
  if (!g || typeof g !== 'object') return;

  const AbortSig = g.AbortSignal;
  if (typeof AbortSig === 'function' && AbortSig.prototype) {
    if (typeof AbortSig.prototype.throwIfAborted !== 'function') {
      Object.defineProperty(AbortSig.prototype, 'throwIfAborted', {
        configurable: true,
        writable: true,
        value: function throwIfAborted() {
          if (!this.aborted) return;
          if ('reason' in this && this.reason !== undefined) throw this.reason;
          if (typeof g.DOMException === 'function') {
            throw new g.DOMException('The operation was aborted.', 'AbortError');
          }
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          throw err;
        },
      });
    }

    if (typeof AbortSig.timeout !== 'function' && typeof g.AbortController === 'function') {
      Object.defineProperty(AbortSig, 'timeout', {
        configurable: true,
        writable: true,
        value: function timeout(ms) {
          const controller = new g.AbortController();
          const delay = Math.max(0, Number(ms) || 0);
          const timer = (g.setTimeout || setTimeout)(() => {
            let reason;
            if (typeof g.DOMException === 'function') {
              reason = new g.DOMException('The operation timed out.', 'TimeoutError');
            } else {
              reason = new Error('The operation timed out.');
              reason.name = 'TimeoutError';
            }
            try {
              controller.abort(reason);
            } catch {
              controller.abort();
            }
          }, delay);
          if (typeof timer?.unref === 'function') timer.unref();
          return controller.signal;
        },
      });
    }
  }

  const Obj = g.Object || Object;
  if (typeof Obj.hasOwn !== 'function') {
    Object.defineProperty(Obj, 'hasOwn', {
      configurable: true,
      writable: true,
      value: function hasOwn(target, prop) {
        if (target === null || target === undefined) {
          throw new TypeError('Cannot convert undefined or null to object');
        }
        return Object.prototype.hasOwnProperty.call(Object(target), prop);
      },
    });
  }

  const defineAt = (proto) => {
    if (!proto || typeof proto.at === 'function') return;
    Object.defineProperty(proto, 'at', {
      configurable: true,
      writable: true,
      value: function at(n) {
        const len = this.length >>> 0;
        let index = Math.trunc(Number(n)) || 0;
        if (index < 0) index += len;
        if (index < 0 || index >= len) return undefined;
        return this[index];
      },
    });
  };
  defineAt((g.Array || Array).prototype);
  defineAt((g.String || String).prototype);
  if (typeof g.Uint8Array === 'function') {
    defineAt(Object.getPrototypeOf(g.Uint8Array.prototype));
  }

  const StrProto = (g.String || String).prototype;
  if (StrProto && typeof StrProto.replaceAll !== 'function') {
    Object.defineProperty(StrProto, 'replaceAll', {
      configurable: true,
      writable: true,
      value: function replaceAll(search, replacement) {
        if (search instanceof RegExp) {
          if (!search.global) {
            throw new TypeError('String.prototype.replaceAll called with a non-global RegExp argument');
          }
          return this.replace(search, replacement);
        }
        const needle = String(search);
        const source = String(this);
        if (typeof replacement === 'function') {
          if (!needle) {
            let out = replacement('', 0, source);
            for (let i = 0; i < source.length; i++) {
              out += source[i] + replacement('', i + 1, source);
            }
            return out;
          }
          let out = '';
          let last = 0;
          let idx = source.indexOf(needle, last);
          while (idx !== -1) {
            out += source.slice(last, idx) + replacement(needle, idx, source);
            last = idx + needle.length;
            idx = source.indexOf(needle, last);
          }
          return out + source.slice(last);
        }
        return source.split(needle).join(String(replacement));
      },
    });
  }

  const defineReplaceChildren = (proto) => {
    if (!proto || typeof proto.replaceChildren === 'function') return;
    Object.defineProperty(proto, 'replaceChildren', {
      configurable: true,
      writable: true,
      value: function replaceChildren(...nodes) {
        while (this.firstChild) this.removeChild(this.firstChild);
        if (nodes.length && typeof this.append === 'function') {
          this.append(...nodes);
        } else {
          for (const item of nodes) {
            this.appendChild(typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item);
          }
        }
      },
    });
  };
  defineReplaceChildren(g.Element?.prototype);
  defineReplaceChildren(g.DocumentFragment?.prototype);
}

installBrowserCompatPolyfills();

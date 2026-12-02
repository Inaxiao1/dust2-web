import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowserCompatPolyfills } from '../shared/compat-polyfill.js';

test('installBrowserCompatPolyfills provides AbortSignal.throwIfAborted, AbortSignal.timeout, Object.hasOwn, at, and replaceChildren on legacy engines', async () => {
  class LegacyAbortSignal {
    constructor() {
      this.aborted = false;
      this.reason = undefined;
    }
  }
  class LegacyAbortController {
    constructor() {
      this.signal = new LegacyAbortSignal();
    }
    abort(reason) {
      this.signal.aborted = true;
      this.signal.reason = reason;
    }
  }
  class LegacyArray extends Array {}
  class LegacyString extends String {}
  class LegacyElement {
    constructor() { this.children = []; }
    get firstChild() { return this.children[0] || null; }
    removeChild(node) {
      const i = this.children.indexOf(node);
      if (i >= 0) this.children.splice(i, 1);
    }
    append(...items) { this.children.push(...items); }
  }

  // Strip native inherited .at on test subclasses so we actually exercise the polyfill path.
  LegacyArray.prototype.at = undefined;
  LegacyString.prototype.at = undefined;

  const mockGlobal = {
    AbortSignal: LegacyAbortSignal,
    AbortController: LegacyAbortController,
    DOMException,
    Object: {},
    Array: LegacyArray,
    String: LegacyString,
    Element: LegacyElement,
    setTimeout,
  };

  installBrowserCompatPolyfills(mockGlobal);

  // 1. AbortSignal.prototype.throwIfAborted
  const ac1 = new LegacyAbortController();
  assert.doesNotThrow(() => ac1.signal.throwIfAborted());
  ac1.abort();
  assert.throws(() => ac1.signal.throwIfAborted(), (err) => err.name === 'AbortError');

  const ac2 = new LegacyAbortController();
  const customReason = new Error('cancelled by user');
  ac2.abort(customReason);
  assert.throws(() => ac2.signal.throwIfAborted(), (err) => err === customReason);

  // 2. AbortSignal.timeout
  const timeoutSig = LegacyAbortSignal.timeout(15);
  assert.equal(timeoutSig.aborted, false);
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(timeoutSig.aborted, true);
  assert.throws(() => timeoutSig.throwIfAborted(), (err) => err.name === 'TimeoutError');

  // 3. Object.hasOwn
  const nullProto = Object.create(null);
  nullProto.k = 1;
  assert.equal(mockGlobal.Object.hasOwn(nullProto, 'k'), true);
  assert.equal(mockGlobal.Object.hasOwn(nullProto, 'missing'), false);

  // 4. Array.prototype.at & String.prototype.at
  const arr = new LegacyArray('a', 'b', 'c');
  assert.equal(arr.at(-1), 'c');
  assert.equal(arr.at(0), 'a');
  assert.equal(arr.at(9), undefined);
  const str = new LegacyString('Digit5');
  assert.equal(str.at(-1), '5');

  // 5. Element.prototype.replaceChildren
  const el = new LegacyElement();
  el.append('old1', 'old2');
  el.replaceChildren('new1');
  assert.deepEqual(el.children, ['new1']);
});

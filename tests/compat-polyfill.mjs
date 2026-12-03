import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installBrowserCompatPolyfills } from '../shared/compat-polyfill.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

  // Strip native inherited .at / .replaceAll on test subclasses so we actually exercise the polyfill path.
  LegacyArray.prototype.at = undefined;
  LegacyString.prototype.at = undefined;
  LegacyString.prototype.replaceAll = undefined;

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

  // 6. String.prototype.replaceAll
  const s = new LegacyString('a-b-c');
  assert.equal(s.replaceAll('-', '_'), 'a_b_c');
  assert.equal(s.replaceAll(/-/g, '/'), 'a/b/c');
  assert.throws(() => s.replaceAll(/-/, '/'), TypeError);
});

test('vite build target and built JS bundles avoid ES2022 static blocks and Safari <16.4 syntax', () => {
  const viteConfigSrc = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
  assert.doesNotMatch(viteConfigSrc, /target:\s*['"]es2022['"]/, 'vite.config.js must downlevel below es2022');
  assert.match(viteConfigSrc, /es2020/, 'vite.config.js should target es2020');
  assert.match(viteConfigSrc, /safari14|ios14/, 'vite.config.js should include Safari/iOS 14 compatibility target');

  const checkFiles = [];
  const distAssetsDir = path.join(ROOT, 'dist', 'assets');
  if (fs.existsSync(distAssetsDir)) {
    for (const name of fs.readdirSync(distAssetsDir)) {
      if (name.endsWith('.js')) checkFiles.push(path.join(distAssetsDir, name));
    }
  }
  const modeUiDir = path.join(ROOT, 'scripts', 'maps', 'mode-ui');
  if (fs.existsSync(modeUiDir)) {
    for (const name of fs.readdirSync(modeUiDir)) {
      if (name.endsWith('.js')) checkFiles.push(path.join(modeUiDir, name));
    }
  }
  assert.ok(checkFiles.length > 0, 'expected JS files to audit');

  const forbidden = [
    ['class static initialization block (static { ... }, Safari 16.4+)', /\bstatic\s*\{/],
    ['ES2021 logical assignment (??=, ||=, &&=)', /(\?\?=|\|\|=|&&=)/],
    ['RegExp lookbehind (Safari 16.4+)', /\(\?<[=!]/],
  ];

  for (const file of checkFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    for (const [label, pattern] of forbidden) {
      assert.equal(pattern.test(src), false, `${rel} contains unsupported syntax: ${label}`);
    }
  }
});

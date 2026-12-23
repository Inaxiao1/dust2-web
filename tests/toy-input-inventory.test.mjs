import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {toyMatchShell} from '../scripts/toy-required.mjs';

// Review source templates by default, or inspect a staged Toy without executing its scripts.
// A declaration inside a loop counts once. Keep this separate from the SDK behaviour tests.
const packaged = Boolean(process.env.TOY_INPUT_DIR);
const root = packaged ? resolve(process.env.TOY_INPUT_DIR) : fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(join(root, file), 'utf8');

function codeFiles(dir) {
  return readdirSync(join(root, dir), {recursive:true, withFileTypes:true})
    .filter(e => e.isFile() && /\.(?:html?|[cm]?[jt]sx?)$/i.test(e.name))
    .map(e => relative(root, join(e.parentPath, e.name)));
}

const textAndFileFields = [
  'textarea:reportNoteInput', 'search:reportSearchInput',
  'text:crosshair-code', 'textarea:布局代码', 'file:preferences-file', // import
  'password:customRoomPassword', 'password:roomPasswordInput', 'password:请输入房间密码',
];

// Selector strings and the PWA install prompt are not editors.
const otherEditors = [
  /\bcreateElement\s*\(\s*["'\x60](?:input|textarea)["'\x60]/i,
  /\bcreateElementNS\s*\([^,]+,\s*["'\x60](?:input|textarea)["'\x60]/i,
  /<\w+\b[^>]*\s(?:contenteditable\b|role\s*=\s*["']?textbox\b)/i,
  /\.(?:contentEditable|designMode)\s*=(?!=)/i,
  /\bsetAttribute\s*\(\s*["'\x60](?:contenteditable|role["'\x60]\s*,\s*["'\x60]textbox)/i,
  /(?<![\w.])(?:(?:window|globalThis)\.)?prompt\s*\(/,
];

function attr(tag, key) {
  const m = new RegExp('\\s' + key + '\\s*=\\s*(?:"([^"]*)"|\\x27([^\\x27]*)\\x27|([^\\s/>]+))', 'i').exec(tag);
  return m?.[1] ?? m?.[2] ?? m?.[3] ?? '';
}

test('Toy source and packaged controls match the reviewed input inventory', t => {
  const files = packaged ? codeFiles('.') : [
    'private.html', ...['client', 'shared', 'scripts/maps/mode-ui'].flatMap(codeFiles),
  ];
  const fields = [], settings = {}, additional = [];
  const scenes = new Set();
  let sdkCalls = 0;
  for (const file of files) {
    const code = !packaged && file === 'private.html' ? toyMatchShell(read(file)) : read(file);
    for (const [, name] of code.matchAll(/(?:\bscene\s*:|\bcheckToyText\()\s*["'\x60]([a-z_]+)["'\x60]/g)) scenes.add(name);
    assert.doesNotMatch(code, /(?:toggleCustomPassword|toggleJoinPassword|data-pw-toggle)\b/, file);
    sdkCalls += [...code.matchAll(/\bcheckInputSafety\s*\(/g)].length;
    for (const [tag, element] of code.matchAll(/<(input|textarea)\b[^>]*>/gi)) {
      const type = element.toLowerCase() === 'textarea' ? 'textarea' : (attr(tag,'type') || 'text').toLowerCase();
      if (['range','checkbox','number','color'].includes(type)) {
        settings[type] = (settings[type] || 0) + 1;
      } else {
        const name = attr(tag,'id') || attr(tag,'aria-label') || attr(tag,'placeholder') || file;
        fields.push(type + ':' + name);
      }
    }
    for (const pattern of otherEditors) {
      const editor = pattern.exec(code);
      if (editor) additional.push(file + ':' + code.slice(0, editor.index).split('\n').length);
    }
  }
  t.diagnostic((packaged ? 'Toy package' : 'Source') + ' — ' + files.length + ' files, ' +
    fields.length + ' text/password/file declarations, settings ' + JSON.stringify(settings) + ', SDK calls ' + sdkCalls);
  assert.deepEqual(additional, [], 'Review new editor paths before release');
  assert.deepEqual(fields.sort(), [...textAndFileFields].sort(), 'Check text destinations and update the Toy inventory');
  assert.deepEqual(settings, {range:16, checkbox:12, number:6, color:1});
  assert.deepEqual([...scenes].sort(), ['crosshair_code','report_note','report_search','touch_layout']);
  // The standalone lobby shell and Vite client use separate copies of the shared helper.
  assert.equal(sdkCalls, packaged ? 2 : 1, 'Review SDK call sites together with the controls they check');
});

test('Toy drops standalone-only entry controls without disturbing the independent web page', () => {
  const source = readFileSync(new URL('../private.html', import.meta.url), 'utf8');
  const shell = toyMatchShell(source);
  for (const id of ['nickname','room-code','join-button']) {
    assert.ok(source.includes('id="' + id + '"'));
    assert.ok(!shell.includes('id="' + id + '"'));
  }
  assert.match(shell, /id="start-button"/);
  assert.match(shell, /data-operator-slot/);
  assert.throws(() => toyMatchShell(source.replace('<!-- STANDALONE_ONLY -->', '')), /entry markup/);
});

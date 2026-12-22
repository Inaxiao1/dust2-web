import test from 'node:test';
import assert from 'node:assert/strict';
import {replaceRoomUrl} from '../client/room-history.js';
import {directoryJoinPath, consumeDirectoryJoin, formatBroadRegion, mountRoomDirectory} from '../scripts/maps/mode-ui/room-directory.js';

const room = {mapId:'de_mirage', mapNameZh:'荒漠迷城', code:'ABCD', mode:'deathmatch', winTarget:40, remainingSeconds:660,
  humans:1, bots:9, players:['<img onerror=alert(1)>'], nodeLabel:'昆明三区', joinable:true, capacity:10, qualityAvailable:true};

test('WebKit history restrictions cannot interrupt joining a selected Toy room', () => {
  const url = new URL('https://game.test/play.html?map=de_mirage&join=1&room=ABCD&matchMode=deathmatch&quickJoin=1');
  const blocked = {replaceState(){throw new DOMException('The operation is insecure.', 'SecurityError');}};
  const target = consumeDirectoryJoin(url, next => replaceRoomUrl(next, blocked));
  assert.deepEqual(target, {code:'ABCD', mode:'deathmatch', quickJoin:true});
  assert.equal(url.searchParams.has('join'), false);
  assert.throws(() => replaceRoomUrl(url, {replaceState(){throw new TypeError('bad URL');}}), TypeError);
});

test('cross-map links preserve the graphics preference and only start the chosen existing room once', () => {
  for (const [graphics, qualityAvailable, prefix] of [
    ['quality', true, '/perf/quality/'], ['performance', true, '/perf/'], ['quality', false, '/perf/'],
  ]) {
    const url = new URL(directoryJoinPath({...room, qualityAvailable}, graphics), 'https://game.test');
    assert.equal(url.pathname, prefix + 'play/de_mirage/');
    const changes = [], replace = value => changes.push(value.href);
    assert.deepEqual(consumeDirectoryJoin(url, replace), {code:'ABCD', mode:'deathmatch'});
    assert.equal(changes.length, 1);
    assert.equal(url.search, '?room=ABCD');
    assert.equal(consumeDirectoryJoin(url, replace), null);
    assert.equal(changes.length, 1);
  }
  assert.equal(directoryJoinPath({...room, mapId:'../maps'}, 'quality'), null);
  assert.equal(directoryJoinPath({...room, code:'A&B'}, 'quality'), null);
});

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.attributes = {}; this.dataset = {}; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  setAttribute(key, value) { this.attributes[key] = value; }
}

function browser(t) {
  const document = new EventTarget(), window = new EventTarget();
  document.createElement = tag => new Element(tag);
  const requests = [], timers = new Map();
  let timer = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    timers.set(++timer, {callback, ms});
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id));
  t.mock.method(globalThis, 'fetch', (path, options) => new Promise(resolve => requests.push({
    path, options, respond:data => resolve({ok:true, json:async () => data}), fail:() => resolve({ok:false}),
  })));
  const previous = Object.fromEntries(['window', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, {document, window});
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value) Object.defineProperty(globalThis, key, value);
      else delete globalThis[key];
    }
  });
  return {requests, document, window, timers, section:new Element('section')};
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('formatBroadRegion normalizes specific cities into broad regions without leaking city names', () => {
  assert.equal(formatBroadRegion('襄阳一区', 'xiangyang32'), '华中');
  assert.equal(formatBroadRegion('襄阳二区', 'xiangyang84'), '华中');
  assert.equal(formatBroadRegion('华中二区', 'node2'), '华中');
  assert.equal(formatBroadRegion('昆明三区', 'kunming'), '西南');
  assert.equal(formatBroadRegion('宁波二区', 'ningbo'), '华东');
  assert.equal(formatBroadRegion('深圳节点', 'sz1'), '华南');
  assert.equal(formatBroadRegion('北京BGP', 'bj1'), '华北');
  assert.equal(formatBroadRegion('', 'xiangyang32'), '华中');
  assert.equal(formatBroadRegion('', 'primary'), '');
  assert.equal(formatBroadRegion(undefined, ''), '');
  assert.equal(formatBroadRegion('某小城机房', 'node9'), '国服');
});

test('room cards show identity, targets, remaining time, counts and broad region without exposing player names or cities', async t => {
  const {section, requests} = browser(t);
  let graphics = 'quality';
  const directory = mountRoomDirectory(section, {graphics:() => graphics,
    lastSession:() => ({mapId:'de_nuke', room:room.code})});
  assert.equal(requests[0].path, '/perf/rooms.json');
  assert.equal(requests[0].options.cache, 'no-store');
  const rooms = [
    room,
    {...room, mapId:'de_nuke', mapNameZh:'核子危机', mode:'defuse', winTarget:8, remainingSeconds:0, qualityAvailable:false, players:undefined, nodeId:'primary', nodeLabel:undefined, locked:true},
    {...room, code:'FULL', humans:5, capacity:5, bots:5, nodeId:'xiangyang32', nodeLabel:'襄阳一区', joinable:false},
    {...room, code:'DONE', humans:1, capacity:10, bots:9, joinable:false, phase:'matchEnded'},
    {...room, humans:0},
  ];
  requests[0].respond({rooms});
  await flush();
  const [, status, list] = section.children;
  assert.equal(status.textContent, '3 个房间 · 7 名玩家在线');
  const [mirage, nuke, full] = list.children;
  const [header, stats, footer] = mirage.children;
  assert.equal(header.children[0].children[0].textContent, '荒漠迷城');
  assert.equal(header.children[0].children[1].children[0].textContent, '团队死斗 · 40杀');
  assert.equal(header.children[1].className, 'directory-code');
  assert.deepEqual(header.children[1].children.map(el => el.textContent), ['房间号', 'ABCD']);
  assert.deepEqual(
    stats.children.map(stat => stat.children.map(el => el.textContent)),
    [['玩家', '1 / 10'], ['人机', '9'], ['剩余', '11 分钟']],
  );
  assert.deepEqual(footer.children[0].children.map(el => el.textContent), ['服务器区域', '西南']);
  const mirageDump = JSON.stringify(mirage.children);
  assert.ok(!mirageDump.includes(room.players[0]));
  assert.ok(!mirageDump.includes('昆明'));
  assert.match(footer.children[1].href, /^\/perf\/quality\//);

  assert.equal(nuke.children[0].children[0].children[1].children[0].textContent, '竞技爆破 · 8胜');
  assert.deepEqual(
    nuke.children[1].children.map(stat => stat.children.map(el => el.textContent)),
    [['玩家', '1 / 10'], ['人机', '9']],
  );
  assert.equal(nuke.children[2].children[0].children[1].textContent, '未标注');
  assert.equal(nuke.children[2].children[1].textContent, '重新加入 · 高帧率');
  assert.match(nuke.children[2].children[1].href, /^\/perf\/play\/de_nuke\//);

  assert.equal(full.children[2].children[0].children[1].textContent, '华中');
  assert.ok(!JSON.stringify(full.children).includes('襄阳'));
  assert.equal(full.children[2].children[1].tag, 'span');
  assert.equal(full.children[2].children[1].textContent, '已满员');

  directory.refresh();
  requests[1].respond({rooms:[{...room, players:['重命名']}, ...rooms.slice(1)]});
  await flush();
  assert.equal(list.children[0], mirage);
  graphics = 'performance';
  directory.render();
  assert.match(list.children[0].children[2].children[1].href, /^\/perf\/play\//);
  directory.dispose();
});

test('visible polling expires, aborts on hide and disposal, ignores stale data and resumes after BFCache', async t => {
  const {section, requests, document, window, timers} = browser(t);
  const directory = mountRoomDirectory(section, {graphics:() => 'performance'});
  const [,status,list] = section.children;
  directory.refresh();
  assert.equal(requests.length, 1);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(requests[0].options.signal.aborted, true);
  assert.equal(timers.size, 0);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  requests[1].respond({rooms:[], partial:true});
  await flush();
  assert.match(status.textContent, /部分地图暂未响应/);
  requests[0].respond({rooms:[room]});
  await flush();
  assert.equal(list.children.length, 0);
  directory.refresh();
  requests[2].fail();
  await flush();
  assert.match(status.textContent, /暂时无法获取/);
  const [timerId, next] = [...timers].find(([,value]) => value.ms === 5000);
  timers.delete(timerId);
  next.callback();
  requests[3].respond({rooms:[]});
  await flush();
  assert.match(status.textContent, /均无玩家在线/);
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(timers.size, 0);
  window.dispatchEvent(new Event('pageshow'));
  assert.equal(requests.length, 5);
  directory.dispose();
  assert.equal(requests[4].options.signal.aborted, true);
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('pageshow'));
  assert.equal(requests.length, 5);
  assert.equal(timers.size, 0);
});

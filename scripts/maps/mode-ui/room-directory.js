import {fetchGameApi} from './origin-failover.js';

const roomCode = /^[A-Z0-9]{4,12}$/;
const mapId = /^de_[a-z0-9_]+$/;
export const modeLabels = {defuse:'竞技爆破', deathmatch:'团队死斗', infection:'生化对抗'};

const BROAD_REGION_RULES = [
  ['华中', /华中|襄阳|十堰|武汉|宜昌|荆州|黄石|孝感|湖北|郑州|洛阳|开封|河南|长沙|株洲|湘潭|衡阳|湖南|南昌|赣州|江西|xiangyang|shiyan|wuhan|hubei|zhengzhou|henan|changsha|hunan|nanchang|jiangxi|huazhong|\bwh\b|\bxy\b/i],
  ['华南', /华南|广州|深圳|佛山|东莞|珠海|中山|惠州|汕头|湛江|广东|南宁|柳州|桂林|广西|海口|三亚|海南|guangzhou|shenzhen|foshan|dongguan|zhuhai|guangdong|nanning|guangxi|haikou|hainan|huanan|\bgz\b|\bsz\b/i],
  ['华东', /华东|上海|杭州|宁波|温州|嘉兴|绍兴|金华|台州|浙江|南京|苏州|无锡|常州|扬州|徐州|南通|江苏|合肥|芜湖|安徽|福州|厦门|泉州|福建|济南|青岛|烟台|威海|山东|shanghai|hangzhou|ningbo|wenzhou|zhejiang|nanjing|suzhou|wuxi|jiangsu|hefei|anhui|fuzhou|xiamen|quanzhou|fujian|jinan|qingdao|shandong|huadong|\bsh\b|\bhz\b|\bnb\b/i],
  ['华北', /华北|北京|天津|石家庄|唐山|保定|廊坊|张家口|秦皇岛|河北|太原|大同|山西|呼和浩特|包头|乌兰察布|内蒙|beijing|tianjin|shijiazhuang|hebei|taiyuan|shanxi|neimeng|huabei|\bbj\b|\btj\b/i],
  ['西南', /西南|昆明|大理|曲靖|云南|成都|绵阳|德阳|四川|重庆|贵阳|遵义|贵州|拉萨|西藏|kunming|yunnan|chengdu|sichuan|chongqing|guiyang|guizhou|lhasa|tibet|xinan|\bkm\b|\bcd\b|\bcq\b/i],
  ['西北', /西北|西安|咸阳|宝鸡|陕西|兰州|甘肃|银川|宁夏|西宁|青海|乌鲁木齐|新疆|xi'?an|shaanxi|lanzhou|gansu|yinchuan|ningxia|xining|qinghai|urumqi|xinjiang|xibei/i],
  ['东北', /东北|沈阳|大连|鞍山|辽宁|长春|吉林|哈尔滨|大庆|黑龙江|shenyang|dalian|liaoning|changchun|jilin|harbin|heilongjiang|dongbei/i],
  ['港澳台', /港澳台|香港|澳门|台湾|台北|新北|高雄|hong\s*kong|macau|macao|taiwan|taipei|\bhk\b|\bmo\b|\btw\b/i],
  ['海外', /海外|新加坡|东京|大阪|日本|首尔|韩国|美国|美西|美东|洛杉矶|圣何塞|硅谷|西雅图|法兰克福|德国|伦敦|英国|欧洲|悉尼|澳洲|singapore|tokyo|osaka|japan|seoul|korea|usa|us-|silicon|seattle|frankfurt|germany|london|europe|sydney|\bsg\b|\bjp\b|\bkr\b|\bus\b/i],
];

export function formatBroadRegion(label, nodeId = '') {
  const rawLabel = typeof label === 'string' ? label.trim() : '';
  const rawId = typeof nodeId === 'string' ? nodeId.trim() : '';
  for (const candidate of [rawLabel, rawId]) {
    if (!candidate) continue;
    for (const [region, pattern] of BROAD_REGION_RULES) {
      if (pattern.test(candidate)) return region;
    }
  }
  if (!rawLabel) return '';
  if (/^(?:国服|默认|主服|自动|专线|加速)/.test(rawLabel)) return rawLabel.replace(/[一二三四五六七八九十\d]+区?$/, '') || '国服';
  return '国服';
}

function staticRuntime() {
  const rt = globalThis.__CS2_STATIC_RUNTIME__;
  return rt && typeof rt === 'object' ? rt : null;
}

function availableRooms(rooms) {
  return rooms.filter(room => room && mapId.test(room.mapId) && roomCode.test(room.code)
    && Object.hasOwn(modeLabels, room.mode) && room.phase !== 'matchEnded'
    && Number.isInteger(room.capacity) && room.capacity > 0
    && Number.isInteger(room.humans) && room.humans > 0 && room.humans <= room.capacity
    && Number.isInteger(room.bots) && room.bots >= 0);
}

export function directoryJoinPath(room, graphics) {
  if (!mapId.test(room.mapId) || !roomCode.test(room.code) || !Object.hasOwn(modeLabels, room.mode)) return null;
  const quality = graphics === 'quality' && room.qualityAvailable;
  const rt = staticRuntime();
  const nodeParam = typeof room.nodeId === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(room.nodeId) ? room.nodeId : '';
  if (rt) {
    const params = new URLSearchParams({map:room.mapId, room:room.code, join:'1', matchMode:room.mode});
    if (quality) params.set('quality', '1');
    if (nodeParam) params.set('node', nodeParam);
    return (rt.staticPlayPath || './play.html') + '?' + params;
  }
  const params = new URLSearchParams({room:room.code, join:'1', matchMode:room.mode});
  if (nodeParam) params.set('node', nodeParam);
  return '/perf/' + (quality ? 'quality/' : '') + 'play/' + room.mapId + '/?' + params;
}

// A plain ?room= invitation keeps its usual confirmation. Only directory links start a join.
export function consumeDirectoryJoin(url, replace) {
  const isPerfPath = /^\/perf\/(?:quality\/)?play\/de_[a-z0-9_]+\/$/.test(url.pathname);
  const isStaticPlay = /(?:^|\/)play\.html$/i.test(url.pathname) && mapId.test(url.searchParams.get('map') || '');
  if ((!isPerfPath && !isStaticPlay) || url.searchParams.get('join') !== '1') return null;
  const code = url.searchParams.get('room'), mode = url.searchParams.get('matchMode');
  const quickJoin = url.searchParams.get('quickJoin') === '1';
  url.searchParams.delete('join');
  url.searchParams.delete('matchMode');
  url.searchParams.delete('quickJoin');
  replace(url);
  return roomCode.test(code || '') && Object.hasOwn(modeLabels, mode)
    ? {code, mode, ...(quickJoin ? {quickJoin: true} : {})}
    : null;
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

export function mountRoomDirectory(section, {
  graphics, onJoin, onCount, lastSession, thumbnail, visible = () => true,
}) {
  const heading = node('div', 'directory-heading', '');
  const title = node('h2', '', thumbnail ? '在线房间' : '联机大厅');
  const refreshButton = node('button', 'directory-refresh', '刷新房间');
  refreshButton.type = 'button';
  heading.append(title, refreshButton);
  const status = node('p', 'directory-status', '正在获取在线房间…');
  status.setAttribute('role', 'status');
  const list = node('div', 'directory-list', '');
  section.append(heading, status, list);
  let rooms = null, clusterMeta = null, signature = null, request = null, nextPoll, deadline;
  let expandedRoom = null;
  let away = false, disposed = false, partial = false;

  function setStatus(value) {
    if (status.textContent !== value) status.textContent = value;
  }

  function row(room, graphicsMode, last) {
    const locked = room.locked === true;
    const card = node('article', 'directory-room' + (locked ? ' is-locked' : ''), '');
    const name = room.mapNameZh || room.mapName || room.mapId;
    const targetTag = Number.isInteger(room.winTarget) && room.winTarget > 0
      ? (room.mode === 'deathmatch' ? ` · ${room.winTarget}杀` : ` · ${room.winTarget}胜`)
      : '';
    const heading = node('div', 'directory-match', '');
    const mode = node('div', 'directory-mode', '');
    mode.append(node('span', '', modeLabels[room.mode] + targetTag));
    if (locked) {
      const lockBadge = document.createElement('span');
      lockBadge.className = 'room-lock-badge';
      lockBadge.innerHTML = '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><rect x="2.25" y="5.25" width="7.5" height="5.25" rx="0.8" stroke="currentColor" stroke-width="1.2"/><path d="M4 5.25V3.75a2 2 0 1 1 4 0v1.5" stroke="currentColor" stroke-width="1.2"/></svg><span>加密</span>';
      mode.append(lockBadge);
    }
    heading.append(node('h3', '', name), mode);
    const code = node('div', 'directory-code', '');
    code.append(node('span', '', '房间号'), node('strong', '', room.code));

    const stats = node('dl', 'directory-stats', '');
    const statItems = [
      ['玩家', `${room.humans} / ${room.capacity}`, 'directory-stat-humans'],
      ['人机', String(room.bots), 'directory-stat-bots'],
    ];
    const remSec = Number(room.remainingSeconds);
    if (Number.isFinite(remSec) && remSec > 0) {
      statItems.push(['剩余', `${Math.max(1, Math.ceil(remSec / 60))} 分钟`, 'directory-stat-time']);
    }
    for (const [label, value, extraClass] of statItems) {
      const stat = node('div', 'directory-stat ' + extraClass, '');
      stat.append(node('dt', '', label), node('dd', '', value));
      stats.append(stat);
    }

    const footer = node('footer', 'directory-card-footer', '');
    const region = node('div', 'directory-region', '');
    const broadRegion = formatBroadRegion(room.nodeLabel, room.nodeId);
    region.append(node('span', '', '服务器区域'), node('strong', '', broadRegion || '未标注'));
    const seats = room.capacity - room.humans;
    const joinable = room.joinable && seats > 0;
    const fallback = graphicsMode === 'quality' && !room.qualityAvailable;
    const rejoin = last?.room === room.code && (last.mapId ?? 'de_dust2') === room.mapId;
    const joinLabel = rejoin ? '重新加入' : (locked ? '输入密码' : '加入房间');
    const action = node(
      joinable ? 'a' : 'span',
      'directory-join' + (joinable && locked ? ' directory-join-locked' : ''),
      joinable ? joinLabel + (fallback ? ' · 高帧率' : '') : (seats ? '节点已满' : '已满员'),
    );
    if (joinable) {
      action.href = directoryJoinPath(room, graphicsMode);
      action.dataset.room = room.mapId + ':' + room.code;
      action.setAttribute('aria-label', action.textContent + '，' + name + '，' + room.code);
      action.onclick = event => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !disposed) onJoin?.(event, room);
      };
    }
    if (thumbnail) {
      // Lobby rows keep the join action visible while secondary stats expand in place.
      const key = room.mapId + ':' + room.code;
      const details = node('details', 'room-details', '');
      const summary = node('summary', 'room-summary', '');
      const src = thumbnail(room.mapId);
      if (src) {
        const thumb = node('img', 'directory-thumb', '');
        thumb.alt = '';
        thumb.loading = 'lazy';
        thumb.onerror = () => thumb.remove();
        thumb.src = src;
        summary.append(thumb);
      }
      summary.append(heading, node('strong', 'room-players', room.humans + '/' + room.capacity));
      summary.title = '查看房间号、区域和对局信息';
      summary.dataset.room = 'details:' + key;
      footer.append(region, code);
      details.append(summary, footer, stats);
      details.open = expandedRoom === key;
      details.ontoggle = () => {
        if (!details.isConnected) return;
        if (details.open) {
          expandedRoom = key;
          for (const other of list.querySelectorAll('details[open]')) if (other !== details) other.open = false;
        } else if (expandedRoom === key) expandedRoom = null;
      };
      action.textContent = joinable ? (rejoin ? '重连' : locked ? '密码' : '加入') : (seats ? '节点满' : '已满');
      card.append(details, action);
      return card;
    }
    const header = node('header', 'directory-card-header', '');
    header.append(heading, code);
    footer.append(region, action);
    card.append(header, stats, footer);
    return card;
  }

  function render() {
    if (rooms === null || disposed) return;
    const graphicsMode = graphics(), last = lastSession?.();
    const state = JSON.stringify([rooms, graphicsMode, last?.room, last?.mapId, partial],
      (key, value) => key === 'players' ? undefined : value);
    if (signature === state) return;
    signature = state;
    const focusedRoom = document.activeElement?.dataset?.room;
    list.replaceChildren(...rooms.map(room => row(room, graphicsMode, last)));
    if (focusedRoom) {
      const next = Array.from(list.querySelectorAll('[data-room]')).find(link => link.dataset.room === focusedRoom);
      (next || refreshButton).focus({preventScroll:true});
    }
    const humans = rooms.reduce((count, room) => count + room.humans, 0);
    const capText = clusterMeta?.totalCapacity ? `（上限 ${clusterMeta.totalCapacity}）` : '';
    const summary = rooms.length ? rooms.length + ' 个房间 · ' + humans + ' 名玩家在线' + capText : (partial ? '已响应的地图暂无玩家在线' : '当前所有地图均无玩家在线。');
    setStatus(summary + (partial ? ' · 部分地图暂未响应' : ''));
    onCount?.(rooms.length, humans, clusterMeta);
  }

  function active() { return !disposed && !away && !document.hidden && visible(); }
  function pause() {
    clearTimeout(nextPoll);
    clearTimeout(deadline);
    const pending = request;
    request = null;
    pending?.abort();
  }
  async function refresh() {
    if (!active() || request) return;
    clearTimeout(nextPoll);
    const current = new AbortController();
    request = current;
    deadline = setTimeout(() => current.abort(), 9000);
    try {
      const { response } = await fetchGameApi('/perf/rooms.json', {cache:'no-store', signal:current.signal, timeoutMs:3500});
      if (!response.ok) throw Error('Room directory unavailable');
      const data = await response.json();
      if (!Array.isArray(data.rooms)) throw Error('Invalid room directory');
      if (request !== current || !active()) return;
      rooms = availableRooms(data.rooms);
      clusterMeta = data.cluster && typeof data.cluster === 'object' ? data.cluster : null;
      partial = data.partial === true;
      render();
    } catch {
      if (request !== current || !active()) return;
      rooms = null;
      signature = null;
      list.replaceChildren();
      onCount?.(0, 0);
      setStatus('暂时无法获取在线房间，请刷新重试。');
    } finally {
      if (request === current) {
        clearTimeout(deadline);
        request = null;
        if (active()) nextPoll = setTimeout(refresh, 5000);
      }
    }
  }
  const syncVisibility = () => { if (active()) refresh(); else pause(); };
  const pageHide = () => { away = true; pause(); };
  const pageShow = () => { away = false; syncVisibility(); };
  refreshButton.onclick = refresh;
  document.addEventListener('visibilitychange', syncVisibility);
  window.addEventListener('pagehide', pageHide);
  window.addEventListener('pageshow', pageShow);
  refresh();
  return {refresh, render, syncVisibility, dispose() {
    disposed = true;
    pause();
    document.removeEventListener('visibilitychange', syncVisibility);
    window.removeEventListener('pagehide', pageHide);
    window.removeEventListener('pageshow', pageShow);
    refreshButton.onclick = null;
    section.replaceChildren();
  }};
}

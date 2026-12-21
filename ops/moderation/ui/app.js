const $ = (selector) => document.querySelector(selector);
const filters = new Map([
  ['pending', '待处理'], ['reports', '玩家举报'], ['automatic', '自动检测'], ['banned', '封禁中'], ['all', '全部'],
]);
const actions = { claim: '认领', release: '释放', reopen: '重新打开', reviewed: '完成复核', dismissed: '证据不足', ban: '封禁', unban: '解封' };
const reasons = {
  aimbot: '自瞄', wallhack: '透视', silent_aim: '静默瞄准', speed_hack: '异常移速', griefing: '恶意挂机', abusive_name: '违规昵称或骚扰',
};
const rules = {
  CLIENT_CHEAT_SIG: '客户端异常特征', CLIENT_UNTRUSTED_INPUT: '非可信输入', CLIENT_TRANSPORT_HOOK: '客户端通信异常',
  MOVE_COMPENSATION_CHEAT: '异常移动补偿', PSILENT_VSPIKE: '射击视角回弹', BACKTRACK_SPOOF: '回溯时间异常',
  AIM_SNAP_HS_REPEAT: '多次转向爆头', SHOT_FLOOD: '射击频率异常',
  KD_HS_EXTREME: '极端真人 K/D 与爆头率', HS_OUTLIER: '高爆头率', SILENT_AIM_DESYNC: '射击与移动视角偏差',
  ROBOTIC_AIM_LOCK: '重复锁瞄角度', AC_ENFORCE_KICK: '自动处罚执行', AIM_SNAP_HS: '急转后爆头',
  AIM_SNAP_HS_EXTREME: '急转瞄头', MANUAL_BAN_REVIEW: '后台人工封禁', SHOT_REJECT_BURST: '拒绝射击集中出现',
};
const metrics = {
  hk: '真人击杀', hhs: '真人爆头', k: '击杀', d: '死亡', hs: '爆头', kd: 'K/D', hsPct: '爆头率',
  hits6s: '6 秒内偏差次数', hits15s: '15 秒内补偿次数', dYawDeg: '视角差', errDeg: '误差角', touch: '触屏模式', banDays: '处罚天数', ipBanned: '当时连带封禁 IP', rules: '相关规则', trigger: '触发规则',
  dtMs: '回弹间隔（毫秒）', preDeg: '射击前转角', postDeg: '射击后转角', retDeg: '回弹误差',
  meanErrDeg: '平均误差', stdDeg: '误差标准差', headErrDeg: '头部误差', dist: '距离',
  snapDeg: '转角', desyncDeg: '偏差', deg: '角度', headErr: '瞄头误差', risk: '风险分',
  untrusted: '合成输入计数', hit: '命中', killed: '击杀命中', sh: '射击', rej: '拒绝射击', p50: '延迟中位数',
  p95: '延迟 P95', srvP50: '服务器延迟中位数', gapMax: '最长数据间隔', wb: '穿墙击杀', smk: '穿烟击杀', air: '腾空击杀', nosc: '未开镜击杀', jitter: '抖动', jit: '抖动', wpn: '武器', deterministicStrikes: '确定性触发数',
};
const roleLabels = { admin: '管理员', reviewer: '审核员' };
const statusLabels = { reviewed: '已复核', dismissed: '证据不足', banned: '已封禁', unbanned: '已解封' };
const auditStatus = { done: '已记录', pending: '等待节点确认', failed: '未执行', uncertain: '需核对节点结果' };
const day = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const full = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' });
const pageSize = 16;
let user;
let items = [];
let nodes = [];
let active = '';
let filter = 'pending';
let view = 'queue';
let page = 0;
let detailSequence = 0;
let lookupSequence = 0;
let lookupUid = '';
let searchedName = '';

function el(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(text, action, className) {
  const element = el('button', text, className);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

function tag(text, color = '') { return el('span', text, 'tag ' + color); }
function nodeLabel(id) { return nodes.find((node) => node.id === id)?.label || id || '未知节点'; }
function time(at, withYear = false) { return at ? (withYear ? full : day).format(at) : '—'; }
function displayRule(rule) { return rules[rule] || rule || '未知规则'; }
function friendly(key, value) {
  if (key === 'rules' && Array.isArray(value)) return value.map(displayRule).join('、') || '无';
  if (key === 'trigger') return displayRule(value);
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (key === 'hsPct') return value + '%';
  if (key.endsWith('Deg') || ['deg', 'headErr'].includes(key)) return value + '°';
  if (['p50', 'p95', 'srvP50', 'gapMax', 'jit', 'jitter'].includes(key)) return value + ' ms';
  return String(value);
}
function displayMetrics(values) {
  return Object.entries(values || {}).filter(([key]) => metrics[key])
    .map(([key, value]) => metrics[key] + ' ' + friendly(key, value)).join(' · ');
}

function showStatus(message = '', error = false) {
  const status = $('#status');
  status.hidden = !message;
  status.textContent = message;
  status.classList.toggle('error', error);
}

function signedOut() {
  user = null;
  items = [];
  nodes = [];
  active = '';
  ++detailSequence;
  ++lookupSequence;
  lookupUid = '';
  searchedName = '';
  $('#player-lookup').reset();
  $('#player-name-search').reset();
  clearPlayerResults();
  $('#player-detail').hidden = true;
  $('#player-detail').replaceChildren();
  $('#player-lookup-error').textContent = '';
  $('#workspace').hidden = true;
  $('#login').hidden = false;
}

async function api(url, body) {
  const response = await fetch(url, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : {});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && url !== '/api/login') signedOut();
    throw new Error(data.error || '请求失败。');
  }
  return data;
}

function signedIn(nextUser) {
  user = nextUser;
  $('#identity').textContent = user.name;
  $('#role').textContent = roleLabels[user.role];
  $('[data-view="players"]').hidden = user.role !== 'admin';
  $('#login').hidden = true;
  $('#workspace').hidden = false;
  void setView('queue');
}

function renderNodes() {
  const list = nodes.map((node) => {
    const item = el('li');
    const color = !node.online ? '' : node.hasEvidence ? 'online' : 'partial';
    item.append(el('span', '', 'dot ' + color), el('span', node.label));
    item.title = !node.online ? '无法连接' : node.hasEvidence ? '数据可用' : '部分检测记录不可用';
    return item;
  });
  $('#nodes').replaceChildren(...list);
}

function visibleItems() {
  const search = $('#search').value.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === 'pending' && !item.pending) return false;
    if (filter === 'reports' && !item.reportCount) return false;
    if (filter === 'automatic' && !item.automatic) return false;
    if (filter === 'banned' && !item.ban) return false;
    return !search || [item.name, item.uidSuffix, ...item.nodes.map(nodeLabel)].some((value) => value.toLowerCase().includes(search));
  });
}

function itemStatus(item) {
  if (item.ban) return tag('封禁中', 'red');
  if (item.owner) return tag('已认领', 'amber');
  if (item.pending) return tag('待处理', 'amber');
  return tag(statusLabels[item.status] || '已处理', 'green');
}

function renderQueue() {
  const metricsData = [
    ['待处理', items.filter((item) => item.pending).length],
    ['待审举报', items.filter((item) => item.pending && item.reportCount).length],
    ['待审检测', items.filter((item) => item.pending && item.automatic).length],
    ['封禁中', items.filter((item) => item.ban).length],
  ];
  $('#metrics').replaceChildren(...metricsData.map(([label, value]) => {
    const metric = el('div', undefined, 'metric');
    metric.append(el('span', label), el('strong', String(value)));
    return metric;
  }));
  $('#filters').replaceChildren(...[...filters].map(([key, label]) => {
    const control = button(label, () => {
      filter = key;
      page = 0;
      renderQueue();
    }, key === filter ? 'selected' : '');
    control.setAttribute('aria-pressed', String(key === filter));
    return control;
  }));

  const found = visibleItems();
  const totalPages = Math.max(1, Math.ceil(found.length / pageSize));
  page = Math.min(page, totalPages - 1);
  const list = $('#cases');
  const header = el('div', undefined, 'case-head');
  header.append(el('span', '玩家'), el('span', '来源'), el('span', '状态'));
  list.replaceChildren(header);
  if (!found.length) list.append(el('p', nodes.some((node) => node.online) ? '没有符合条件的案件。' : '暂无可连接的对战节点。', 'empty'));
  for (const item of found.slice(page * pageSize, (page + 1) * pageSize)) {
    const row = button('', () => {
      select(item.id, true);
    }, 'case-row' + (item.id === active ? ' selected' : ''));
    row.setAttribute('aria-pressed', String(item.id === active));
    const who = el('span');
    const name = el('strong', item.name, 'case-name');
    name.title = item.name;
    who.append(name, el('small', item.uidSuffix ? 'UID · ' + item.uidSuffix : '身份未匹配', 'code'));
    const source = el('span', undefined, 'tags');
    if (item.reportCount) source.append(tag(item.reportCount + ' 条举报'));
    if (item.automatic) source.append(tag('检测', 'amber'));
    if (!item.reportCount && !item.automatic) source.append(tag('人工'));
    const stage = el('span');
    stage.append(itemStatus(item), el('small', item.owner || time(item.latestAt)));
    row.append(who, source, stage);
    list.append(row);
  }
  const prev = button('上一页', () => { page--; renderQueue(); });
  const next = button('下一页', () => { page++; renderQueue(); });
  prev.disabled = page === 0;
  next.disabled = page + 1 >= totalPages;
  $('#pagination').replaceChildren(prev, el('span', found.length + ' 个案件 · ' + (page + 1) + '/' + totalPages), next);
}

function section(title, ...children) {
  const part = el('section', undefined, 'detail-section');
  part.append(el('h3', title), ...children);
  return part;
}

function auditRows(records, compact = false) {
  if (!records.length) return el('p', '暂无操作记录。', 'empty');
  const list = el('ul', undefined, 'evidence-list');
  for (const record of records) {
    const item = el('li');
    if (!compact) item.append(button(record.player, async () => { await setView('queue'); await select(record.case_id, true); }, 'case-link'));
    item.append(
      el('strong', record.actor + ' · ' + (actions[record.action] || record.action)),
      el('span', record.note, 'muted'),
      el('small', time(record.at, true) + ' · ' + (auditStatus[record.result] || record.result)),
    );
    list.append(item);
  }
  return list;
}

function reportRows(reports) {
  const list = el('ul', undefined, 'evidence-list');
  for (const report of reports) {
    const line = el('li');
    const labels = report.reasons.map((reason) => reasons[reason] || reason).join('、');
    line.append(el('strong', labels || '玩家举报'), el('small', [nodeLabel(report.node), report.map, report.room, time(report.at)].filter(Boolean).join(' · ')));
    if (report.note) line.append(el('span', report.note));
    if (report.serverStats) line.append(el('small', '服务器记录 · ' + displayMetrics({ k: report.serverStats.kills, d: report.serverStats.deaths, hsPct: report.serverStats.hsPct })));
    if (report.clientStats) line.append(el('small', '举报方客户端记录 · ' + displayMetrics({ k: report.clientStats.kills, d: report.clientStats.deaths, hsPct: report.clientStats.hsPct })));
    if (report.rules.length) line.append(el('small', '关联检测 · ' + report.rules.map(displayRule).join('、')));
    list.append(line);
  }
  return list;
}

function eventRows(events) {
  const list = el('ul', undefined, 'evidence-list');
  for (const event of events) {
    const line = el('li');
    const label = event.kind === 'signal' ? displayRule(event.rule) : '对局汇总';
    const details = event.kind === 'signal' ? displayMetrics(event.metrics) : displayMetrics({ ...event.combat, ...event.network });
    line.append(el('strong', label), el('small', [nodeLabel(event.node), event.map, event.room, time(event.at)].filter(Boolean).join(' · ')));
    if (details) line.append(el('span', details, 'muted'));
    list.append(line);
  }
  return list;
}

function actionPanel(item, sanction, direct = false) {
  const mine = item.owner === user.name;
  const admin = user.role === 'admin';
  const canRelease = item.owner && (mine || admin);
  const canSanction = admin && (!item.owner || mine) && sanction?.available;
  const actionsRow = el('div', undefined, 'actions');
  const feedback = el('p', '', 'error');
  feedback.setAttribute('role', 'alert');
  const note = el('textarea');
  note.maxLength = 500;
  note.rows = 3;
  const days = el('select');
  days.setAttribute('aria-label', '封禁时长');
  for (const duration of [7, 30, 90]) {
    const option = el('option', duration + ' 天');
    option.value = duration;
    days.append(option);
  }
  async function send(action) {
    feedback.textContent = '';
    const needsNote = !['claim', 'release', 'reopen'].includes(action);
    const isSanction = ['ban', 'unban'].includes(action);
    if (needsNote && !note.value.trim()) {
      feedback.textContent = '请填写处理依据。';
      note.focus();
      return;
    }
    if (isSanction) {
      const who = item.name === item.uid ? item.uid : item.name + '\n' + item.uid;
      const duration = action === 'ban' ? ' ' + days.value + ' 天' : '';
      if (!window.confirm('确认' + actions[action] + duration + '？\n' + who)) return;
    }
    const controls = [...actionsRow.querySelectorAll('button, select')];
    for (const control of controls) control.disabled = true;
    try {
      const body = { action, note: note.value, days: Number(days.value) };
      if (isSanction) body.expectedBanAt = item.ban?.issuedAt || 0;
      if (direct) {
        await api('/api/players/action', { ...body, uid: item.uid });
        await lookupPlayer(item.uid);
      } else {
        await api('/api/cases/' + item.id + '/action', body);
        await loadQueue();
      }
      showStatus(actions[action] + '成功。');
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      for (const control of controls) control.disabled = false;
    }
  }
  if (!direct) {
    if (!item.owner && (item.pending || item.ban)) actionsRow.append(button('认领案件', () => send('claim')));
    if (!item.archivedAt && !item.owner && !item.pending && !item.ban) actionsRow.append(button('重新打开', () => send('reopen')));
    if (canRelease) actionsRow.append(button('释放案件', () => send('release')));
    if (mine && item.pending) {
      actionsRow.append(button('完成复核', () => send('reviewed')), button('证据不足', () => send('dismissed')));
    }
  }
  if (canSanction) {
    if (sanction.action === 'unban') actionsRow.append(button('解封', () => send('unban'), 'danger'));
    else actionsRow.append(days, button('封禁', () => send('ban'), 'danger'));
  }
  const slot = section(direct ? '封禁管理' : '处理案件');
  if (item.owner) slot.append(el('p', '负责人 · ' + item.owner, 'muted'));
  if (!admin && item.reportCount) slot.append(el('small', '封禁和解封由管理员执行。'));
  if (admin && !item.uid && item.reportCount) {
    slot.append(el('p', '该举报尚未匹配玩家 UID。请先核对身份。', 'muted'));
    actionsRow.append(button('查找玩家', async () => {
      searchedName = '';
      lookupUid = '';
      await setView('players');
      $('#player-name').value = item.name;
      $('#player-name').focus();
      await findPlayers(item.name);
    }));
  } else if (admin && !canSanction && sanction?.reason) {
    slot.append(el('p', sanction.reason, 'muted'));
  }
  if (!direct && !item.owner && !item.pending && !item.ban) slot.append(el('p', statusLabels[item.status] || '已处理', 'muted'));
  if (canSanction || (!direct && mine && item.pending)) {
    const label = el('label', '处理依据');
    label.append(note);
    slot.append(label);
  }
  slot.append(actionsRow, feedback);
  return slot;
}

function renderDetail({ item, records, archivedEvidence, sanction }, target = $('#detail'), direct = false) {
  const heading = el('header', undefined, 'detail-heading');
  const labels = el('div', undefined, 'tags');
  labels.append(direct && !item.ban ? tag('未封禁', 'green') : itemStatus(item), ...item.nodes.map((node) => tag(nodeLabel(node))));
  heading.append(el('h2', item.name), el('p', item.uid || '举报尚未关联玩家 UID', 'code'), labels);
  const sections = [heading];
  if (item.unobserved) sections.push(section('身份核对', el('p', '近期记录中未匹配到昵称，请核对上方完整 UID 后再操作。', 'muted')));
  if (item.archivedAt) sections.push(section('结案时证据', el('small', time(item.archivedAt, true))));
  if (item.ban) {
    const reason = displayRule(item.ban.reason);
    sections.push(section('当前封禁', el('p', reason), el('small', [nodeLabel(item.ban.node), time(item.ban.issuedAt, true) + ' 至 ' + time(item.ban.until, true)].join(' · '))));
  }
  sections.push(actionPanel(item, sanction, direct));
  if (item.reports.length) sections.push(section('玩家举报 · ' + item.reports.length, reportRows(item.reports)));
  if (item.evidencePartial) sections.push(section('证据状态', el('small', '部分节点的详细记录暂时无法读取。')));
  const recent = item.events.slice(0, 25);
  if (recent.length) sections.push(section(item.archivedAt ? '归档检测与对局记录' : '检测与对局记录 · 最近 48 小时', eventRows(recent)));
  else sections.push(section('检测与对局记录', el('p', '最近 48 小时无可用记录。', 'muted')));
  if (archivedEvidence) {
    const container = el('details');
    container.append(el('summary', '结案快照 · ' + time(archivedEvidence.archivedAt, true)));
    if (archivedEvidence.reports.length) container.append(reportRows(archivedEvidence.reports));
    if (archivedEvidence.events.length) container.append(eventRows(archivedEvidence.events));
    sections.push(section('已归档证据', container));
  }
  if (records.length) sections.push(section('处理记录', auditRows(records, true)));
  target.replaceChildren(...sections);
}

async function select(id, scroll = false) {
  active = id;
  renderQueue();
  const sequence = ++detailSequence;
  try {
    const data = await api('/api/cases/' + id);
    if (sequence !== detailSequence) return;
    renderDetail(data);
    if (scroll && window.matchMedia('(max-width: 650px)').matches) $('#detail').scrollIntoView({ block: 'start' });
  } catch (error) {
    if (sequence === detailSequence) $('#detail').replaceChildren(el('p', error.message, 'empty error'));
  }
}

async function loadQueue() {
  try {
    const data = await api('/api/queue');
    items = data.items;
    nodes = data.nodes;
    renderNodes();
    const offline = nodes.filter((node) => !node.online);
    showStatus(offline.length ? '暂时无法读取：' + offline.map((node) => node.label).join('、') : '');
    const current = items.find((item) => item.id === active) || visibleItems()[0];
    if (current) await select(current.id);
    else {
      active = '';
      renderQueue();
      $('#detail').replaceChildren(el('p', '选择一个案件查看证据。', 'empty'));
    }
  } catch (error) { showStatus(error.message, true); }
}

function clearPlayerResults() {
  const results = $('#player-results');
  results.hidden = true;
  results.replaceChildren();
}

async function findPlayers(name) {
  const sequence = ++lookupSequence;
  searchedName = name.trim();
  lookupUid = '';
  $('#player-uid').value = '';
  $('#player-detail').hidden = true;
  const result = $('#player-results');
  const feedback = $('#player-lookup-error');
  feedback.textContent = '';
  showStatus();
  result.replaceChildren(el('p', '正在查找玩家…', 'empty'));
  result.hidden = false;
  try {
    const data = await api('/api/players/search', { name: searchedName });
    if (sequence !== lookupSequence) return;
    const { players, partial, truncated } = data;
    const heading = section('昵称查询结果', el('small', players.length ? '选择对应账号后查看封禁状态。' : '现有记录中未找到这个昵称。'));
    if (partial) heading.append(el('small', '部分节点的对局记录暂时无法读取。'));
    if (truncated) heading.append(el('small', '仅显示最近的 40 个匹配账号。'));
    const sources = { telemetry: '对局记录', report: '举报记录', ban: '封禁记录' };
    const list = el('ul');
    for (const player of players) {
      const li = el('li');
      const row = button('', () => { void lookupPlayer(player.uid); }, 'player-result');
      row.dataset.uid = player.uid;
      row.setAttribute('aria-pressed', 'false');
      const tags = el('span', undefined, 'tags');
      if (player.banned) tags.append(tag('封禁中', 'red'));
      tags.append(...player.sources.map((source) => tag(sources[source])));
      row.append(el('strong', player.name), el('small', player.uid, 'code'), tags,
        el('small', [player.nodes.map(nodeLabel).join('、'), time(player.at, true)].filter(Boolean).join(' · ')));
      li.append(row);
      list.append(li);
    }
    result.replaceChildren(heading, list);
    result.hidden = false;
  } catch (error) {
    if (sequence !== lookupSequence) return;
    clearPlayerResults();
    feedback.textContent = error.message;
  }
}

async function lookupPlayer(uid) {
  const sequence = ++lookupSequence;
  lookupUid = '';
  const result = $('#player-detail');
  const feedback = $('#player-lookup-error');
  feedback.textContent = '';
  showStatus();
  result.hidden = true;
  try {
    const data = await api('/api/players/lookup', { uid });
    if (sequence !== lookupSequence) return;
    lookupUid = data.item.uid;
    $('#player-uid').value = lookupUid;
    for (const row of document.querySelectorAll('.player-result')) row.setAttribute('aria-pressed', String(row.dataset.uid === lookupUid));
    renderDetail(data, result, true);
    result.hidden = false;
  } catch (error) {
    if (sequence === lookupSequence) feedback.textContent = error.message;
  }
}

async function loadAudit() {
  try {
    const data = await api('/api/audit');
    $('#audit-view').replaceChildren(auditRows(data.records));
  } catch (error) { showStatus(error.message, true); }
}

async function setView(next) {
  if (next === 'players' && user?.role !== 'admin') return;
  view = next;
  $('#heading').textContent = { queue: '案件队列', players: '查找玩家', audit: '操作记录' }[view];
  $('#queue-view').hidden = view !== 'queue';
  $('#audit-view').hidden = view !== 'audit';
  $('#players-view').hidden = view !== 'players';
  for (const option of document.querySelectorAll('[data-view]')) {
    option.classList.toggle('selected', option.dataset.view === view);
    if (option.dataset.view === view) option.setAttribute('aria-current', 'page');
    else option.removeAttribute('aria-current');
  }
  showStatus();
  if (view === 'queue') await loadQueue();
  if (view === 'audit') await loadAudit();
  if (view === 'players') {
    if (lookupUid) await lookupPlayer(lookupUid);
    else if (searchedName) await findPlayers(searchedName);
  }
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#login-error').textContent = '';
  const data = new FormData(event.target);
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    const next = await api('/api/login', { name: String(data.get('name')).trim(), key: String(data.get('key')).trim() });
    event.target.reset();
    signedIn(next.user);
  } catch (error) { $('#login-error').textContent = error.message; }
  finally { if (submit) submit.disabled = false; }
});
$('#logout').addEventListener('click', async () => {
  try { await api('/api/logout', {}); signedOut(); }
  catch (error) { showStatus(error.message, true); }
});
$('#player-name-search').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try { await findPlayers($('#player-name').value); }
  finally { if (submit) submit.disabled = false; }
});
$('#player-lookup').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  searchedName = '';
  clearPlayerResults();
  try { await lookupPlayer($('#player-uid').value.trim()); }
  finally { if (submit) submit.disabled = false; }
});
$('#refresh').addEventListener('click', () => {
  if (view === 'queue') void loadQueue();
  if (view === 'audit') void loadAudit();
  if (view === 'players') {
    if (lookupUid) void lookupPlayer(lookupUid);
    else if (searchedName) void findPlayers(searchedName);
  }
});
$('#search').addEventListener('input', () => { page = 0; renderQueue(); });
for (const option of document.querySelectorAll('[data-view]')) {
  option.addEventListener('click', () => { void setView(option.dataset.view); });
}
api('/api/session').then((data) => signedIn(data.user)).catch(() => signedOut());

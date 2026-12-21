import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { nicknameKey } from './player-search.js';
import { accountKey, buildCases, caseSummary, createNodeQueue, ModerationError, sanctionAvailability } from './queue.js';

const HOUR_MS = 60 * 60 * 1000;
const SESSION_AGE = 8 * HOUR_MS;
const namePattern = /^[\p{L}\p{N}_.-]{1,32}$/u;
const nodePattern = /^[a-zA-Z0-9_-]{1,32}$/;
const uidPattern = /^[a-zA-Z0-9_-]{6,128}$/;
const officialUidPattern = /^(?:toid_v1_[a-zA-Z0-9]{1,16}_[a-zA-Z0-9_-]{43}|GUEST-[A-Z0-9]{4,8})$/;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const staticFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);
const responseHeaders = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function origin(raw, loopbackOnly = false) {
  const url = new URL(raw);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((!local && (loopbackOnly || url.protocol !== 'https:')) || !['http:', 'https:'].includes(url.protocol)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Invalid moderation origin');
  }
  return url.origin;
}

export function validateConfig(raw) {
  const staff = raw.staff || [];
  const nodes = raw.nodes || [];
  const port = raw.port ?? 8092;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid moderation port');
  if (!Array.isArray(staff) || !Array.isArray(nodes) || !staff.length || !nodes.length || nodes.length > 16) {
    throw new Error('Moderation requires at least one staff account and game node');
  }
  if (new Set(staff.map((user) => user.name)).size !== staff.length
      || new Set(nodes.map((node) => node.id)).size !== nodes.length) throw new Error('Duplicate staff or node identifiers');
  for (const user of staff) {
    if (!namePattern.test(user.name ?? '') || !['reviewer', 'admin'].includes(user.role)
        || !/^[a-f0-9]{64}$/.test(user.keyHash ?? '')) throw new Error('Invalid moderation staff account');
  }
  return {
    port, publicOrigin: origin(raw.publicOrigin || 'http://127.0.0.1:' + port),
    database: path.resolve(raw.database || '.runtime/moderation.sqlite'),
    staff,
    nodes: nodes.map((node) => {
      if (!nodePattern.test(node.id ?? '')) throw new Error('Invalid moderation node ID');
      return { id: node.id, label: String(node.label || node.id).slice(0, 32), origin: origin(node.origin, true) };
    }),
  };
}

function json(res, status, body, headers = {}) {
  res.writeHead(status, { ...responseHeaders, ...headers, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';', 1)[0] !== 'application/json') throw new ModerationError(415, '请求格式无效。');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new ModerationError(413, '请求过长。');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new ModerationError(400, '请求格式无效。'); }
}

function openDatabase(database) {
  fs.mkdirSync(path.dirname(database), { recursive: true, mode: 0o700 });
  fs.closeSync(fs.openSync(database, 'a', 0o600));
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS cases (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open', closed_at INTEGER NOT NULL DEFAULT 0, closed_keys TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY, case_id TEXT NOT NULL, player TEXT NOT NULL, actor TEXT NOT NULL,
      action TEXT NOT NULL, note TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL,
      evidence TEXT
    );
    CREATE INDEX IF NOT EXISTS audit_case_id ON audit(case_id, id);
    UPDATE audit SET result='uncertain' WHERE result='pending';
  `);
  if (!db.prepare('PRAGMA table_info(audit)').all().some((column) => column.name === 'evidence')) {
    db.exec('ALTER TABLE audit ADD COLUMN evidence TEXT');
  }
  if (!db.prepare('PRAGMA table_info(cases)').all().some((column) => column.name === 'closed_keys')) {
    db.exec("ALTER TABLE cases ADD COLUMN closed_keys TEXT NOT NULL DEFAULT '[]'");
  }
  return db;
}

export function createModerationServer(rawConfig) {
  const config = validateConfig(rawConfig);
  const queue = createNodeQueue(config.nodes);
  const db = openDatabase(config.database);
  const sessions = new Map();
  const locks = new Set();
  const staff = new Map(config.staff.map((user) => [user.name, user]));
  const secure = config.publicOrigin.startsWith('https:') ? '; Secure' : '';
  const cookieName = secure ? '__Host-cs2-moderation' : 'cs2-moderation';
  const cookie = (token, maxAge) => cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + secure;

  function sessionToken(req) {
    return (req.headers.cookie || '').split(';').map((value) => value.trim())
      .find((value) => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1) || '';
  }

  function session(req) {
    const key = sessionToken(req);
    const current = sessions.get(key);
    if (!current || current.until <= Date.now()) {
      sessions.delete(key);
      return null;
    }
    return current.user;
  }

  function login(body) {
    const candidate = staff.get(body.name);
    const submitted = typeof body.key === 'string' ? body.key : '';
    const matches = timingSafeEqual(Buffer.from(digest(submitted), 'hex'), Buffer.from(candidate?.keyHash || '0'.repeat(64), 'hex'));
    if (!candidate || !matches) throw new ModerationError(401, '审核员账号或访问密钥不正确。');
    const now = Date.now();
    for (const [token, value] of sessions) if (value.until <= now || value.user.name === candidate.name) sessions.delete(token);
    const key = randomBytes(32).toString('base64url');
    const user = { name: candidate.name, role: candidate.role };
    sessions.set(key, { user, until: now + SESSION_AGE });
    return { key, user };
  }

  const addAudit = db.prepare('INSERT INTO audit (case_id, player, actor, action, note, result, at, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const changeResult = db.prepare('UPDATE audit SET result=? WHERE id=?');
  const ensureCase = db.prepare('INSERT INTO cases (id,name) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name');
  const assign = db.prepare('UPDATE cases SET owner=? WHERE id=?');
  const existingClosedKeys = db.prepare('SELECT closed_keys FROM cases WHERE id=?');
  const closeCase = db.prepare("UPDATE cases SET owner='', status=?, closed_at=?, closed_keys=? WHERE id=?");
  function mergeClosedKeys(id, nextKeys) {
    const row = existingClosedKeys.get(id);
    let prior = [];
    if (row?.closed_keys) {
      try {
        const parsed = JSON.parse(row.closed_keys);
        if (Array.isArray(parsed)) prior = parsed;
      } catch {}
    }
    return JSON.stringify([...new Set([...prior, ...nextKeys])]);
  }
  const loginAttempts = new Map();
  const LOGIN_WINDOW_MS = 5 * 60 * 1000;
  const LOGIN_MAX_ATTEMPTS = 20;
  function checkLoginRateLimit(ip) {
    const now = Date.now();
    const cutoff = now - LOGIN_WINDOW_MS;
    const prev = loginAttempts.get(ip) || [];
    const recent = prev.filter((ts) => ts > cutoff);
    if (recent.length >= LOGIN_MAX_ATTEMPTS) {
      loginAttempts.set(ip, recent);
      throw new ModerationError(429, '登录尝试过于频繁，请稍后再试。');
    }
    recent.push(now);
    loginAttempts.set(ip, recent);
    if (loginAttempts.size > 512) {
      for (const [k, list] of loginAttempts) {
        if (!list.length || list[list.length - 1] <= cutoff) loginAttempts.delete(k);
      }
    }
  }
  const reopenCase = db.prepare("UPDATE cases SET status='open', closed_at=0, closed_keys='[]', owner=? WHERE id=?");
  const auditFields = 'id, case_id, player, actor, action, note, result, at';
  const auditList = db.prepare('SELECT ' + auditFields + ' FROM audit ORDER BY id DESC LIMIT 150');
  const caseAudit = db.prepare('SELECT ' + auditFields + ' FROM audit WHERE case_id=? ORDER BY id DESC LIMIT 30');
  const lastEvidence = db.prepare("SELECT action, at, evidence FROM audit WHERE case_id=? AND result='done' AND evidence IS NOT NULL ORDER BY id DESC LIMIT 1");
  const validCase = (id) => /^[ur]-[a-zA-Z0-9_-]{24}$/.test(id);

  function commit(change) {
    db.exec('BEGIN IMMEDIATE');
    try {
      change();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function parsePlayerUid(value) {
    const uid = typeof value === 'string' ? value.trim() : '';
    if (!uidPattern.test(uid)) throw new ModerationError(400, '请输入完整玩家 UID。');
    return uid;
  }

  async function lookupItem(uid, feed) {
    const id = accountKey(uid);
    const existing = buildCases(feed.snapshots, db).find((entry) => entry.id === id);
    if (existing) return queue.withEvidence(existing, feed);
    const item = {
      id, uid, name: uid, latestAt: 0, owner: '', status: 'open', pending: false, nodes: [],
      reportCount: 0, signalCount: 0, automatic: false, ban: null, reports: [], evidenceKeys: [],
      events: feed.snapshots.filter((node) => !node.evidence.lazyDetail).flatMap((node) =>
        node.evidence.events.filter((event) => event.uid === uid).map((event) => ({ ...event, node: node.nodeId }))),
    };
    const expanded = await queue.withEvidence(item, feed);
    if (!expanded.events.length) {
      if (!officialUidPattern.test(uid)) throw new ModerationError(404, '未找到这个玩家 UID，请核对后输入完整 ID。');
      return { ...expanded, unobserved: true };
    }
    const recent = expanded.events.reduce((newest, event) => event.at > newest.at ? event : newest);
    return {
      ...expanded, name: recent.name || expanded.events.find((event) => event.name)?.name || uid,
      latestAt: recent.at, nodes: [...new Set(expanded.events.map((event) => event.node))],
    };
  }

  async function act(id, user, body, directUid = '') {
    const { action } = body;
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
    const sanction = action === 'ban' || action === 'unban';
    if (!['claim', 'release', 'reopen', 'reviewed', 'dismissed', 'ban', 'unban'].includes(action)) {
      throw new ModerationError(400, '请选择有效的处理操作。');
    }
    if (directUid && !sanction) throw new ModerationError(400, '按 UID 处理只支持封禁和解封。');
    if ((sanction || directUid) && user.role !== 'admin') throw new ModerationError(403, '此操作需要管理员权限。');
    if (locks.has(id)) throw new ModerationError(409, '该案件正在处理中。');
    locks.add(id);
    try {
      const feed = await queue.load({ fresh: sanction });
      const item = directUid ? await lookupItem(directUid, feed) : buildCases(feed.snapshots, db).find((entry) => entry.id === id);
      if (!item) throw new ModerationError(404, '案件已变化，请刷新队列。');
      if (item.owner && item.owner !== user.name && !(action === 'release' && user.role === 'admin')) {
        throw new ModerationError(409, '该案件已由 ' + item.owner + ' 认领。');
      }
      if (action === 'claim' || action === 'release') {
        if (action === 'claim' && !item.pending && !item.ban) throw new ModerationError(409, '案件已结案。');
        if ((action === 'claim' && item.owner === user.name) || (action === 'release' && !item.owner)) return;
        commit(() => {
          ensureCase.run(id, item.name);
          assign.run(action === 'claim' ? user.name : '', id);
          addAudit.run(id, item.name, user.name, action, '', 'done', Date.now(), null);
        });
        return;
      }
      if (action === 'reopen') {
        if (item.pending) throw new ModerationError(409, '案件已在队列中。');
        commit(() => {
          reopenCase.run(user.name, id);
          addAudit.run(id, item.name, user.name, action, '', 'done', Date.now(), null);
        });
        return;
      }
      if (!sanction && item.owner !== user.name) throw new ModerationError(409, '请先认领该案件。');
      if (!note) throw new ModerationError(400, '请填写处理依据。');
      if (!sanction && !item.pending) throw new ModerationError(409, '案件已结案。');
      if (sanction && (directUid || body.expectedBanAt !== undefined)
          && body.expectedBanAt !== (item.ban?.issuedAt || 0)) {
        throw new ModerationError(409, '封禁状态已变化，请重新查询。');
      }
      if (sanction && !item.uid) throw new ModerationError(409, '该举报尚未关联玩家 UID。');
      const days = Number(body.days);
      if (action === 'ban' && ![7, 30, 90].includes(days)) throw new ModerationError(400, '请选择封禁时长。');
      const actionNote = directUid ? '按 UID 处理 · ' + note : note;
      const auditNote = action === 'ban' ? `${days} 天 · ${actionNote}` : actionNote;
      const now = Date.now();
      const { evidenceKeys, ...caseView } = directUid ? item : await queue.withEvidence(item, feed);
      const evidence = JSON.stringify({ ...caseView, reports: caseView.reports.slice(0, 20), events: caseView.events.slice(0, 25) });
      if (!sanction) {
        commit(() => {
          ensureCase.run(id, item.name);
          closeCase.run(action, now, mergeClosedKeys(id, evidenceKeys), id);
          addAudit.run(id, item.name, user.name, action, auditNote, 'done', now, evidence);
        });
        return;
      }
      const auditId = addAudit.run(id, item.name, user.name, action, auditNote, 'pending', now, evidence).lastInsertRowid;
      try {
        const added = await queue.setBan(item, action, days, feed);
        if (added) evidenceKeys.push(added);
      } catch (error) {
        changeResult.run(error instanceof ModerationError ? 'failed' : 'uncertain', auditId);
        queue.invalidate();
        if (error instanceof ModerationError) throw error;
        throw new ModerationError(503, '节点未确认操作结果。请刷新核对封禁状态。');
      }
      queue.invalidate();
      commit(() => {
        ensureCase.run(id, item.name);
        closeCase.run(action === 'ban' ? 'banned' : 'unbanned', Date.now(), mergeClosedKeys(id, evidenceKeys), id);
        changeResult.run('done', auditId);
      });
    } finally { locks.delete(id); }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, config.publicOrigin);
      const route = url.pathname;
      if (req.method === 'GET' && staticFiles.has(route)) {
        const [filename, contentType] = staticFiles.get(route);
        const contents = fs.readFileSync(new URL('ui/' + filename, import.meta.url));
        res.writeHead(200, { ...responseHeaders, 'Content-Type': contentType + '; charset=utf-8' }).end(contents);
        return;
      }
      if (req.method === 'POST' && req.headers.origin !== config.publicOrigin) throw new ModerationError(403, '请求来源无效。');
      if (req.method === 'POST' && route === '/api/login') {
        checkLoginRateLimit(req.socket?.remoteAddress || 'unknown');
        const { key, user } = login(await readBody(req));
        json(res, 200, { user }, { 'Set-Cookie': cookie(key, SESSION_AGE / 1000) });
        return;
      }
      const user = session(req);
      if (!user) throw new ModerationError(401, '请先登录。');
      if (req.method === 'GET' && route === '/api/session') {
        json(res, 200, { user });
        return;
      }
      if (req.method === 'POST' && route === '/api/logout') {
        sessions.delete(sessionToken(req));
        json(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
        return;
      }
      if (req.method === 'GET' && route === '/api/audit') {
        json(res, 200, { records: auditList.all() });
        return;
      }
      if (req.method === 'GET' && route === '/api/queue') {
        const feed = await queue.load();
        const items = buildCases(feed.snapshots, db);
        json(res, 200, { items: items.map(caseSummary), nodes: feed.connection, at: feed.at });
        return;
      }
      if (req.method === 'POST' && route === '/api/players/search') {
        if (user.role !== 'admin') throw new ModerationError(403, '此操作需要管理员权限。');
        const body = await readBody(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (name.length > 32 || !nicknameKey(name)) throw new ModerationError(400, '请输入玩家昵称。');
        const feed = await queue.load();
        json(res, 200, await queue.findPlayers(name, feed));
        return;
      }
      if (req.method === 'POST' && ['/api/players/lookup', '/api/players/action'].includes(route)) {
        if (user.role !== 'admin') throw new ModerationError(403, '此操作需要管理员权限。');
        const body = await readBody(req);
        const uid = parsePlayerUid(body.uid);
        if (route.endsWith('/action')) {
          await act(accountKey(uid), user, body, uid);
          json(res, 200, { ok: true });
          return;
        }
        const feed = await queue.load({ fresh: true });
        const { evidenceKeys, ...item } = await lookupItem(uid, feed);
        json(res, 200, { item, sanction: sanctionAvailability(item, feed), records: caseAudit.all(item.id) });
        return;
      }
      const [, api, collection, id, tail, extra] = route.split('/');
      if (api === 'api' && collection === 'cases' && validCase(id || '') && !extra) {
        if (req.method === 'POST' && tail === 'action') {
          await act(id, user, await readBody(req));
          json(res, 200, { ok: true });
          return;
        }
        if (req.method === 'GET' && tail === undefined) {
          const feed = await queue.load();
          const item = buildCases(feed.snapshots, db).find((entry) => entry.id === id);
          const saved = lastEvidence.get(id);
          if (!item && !saved) throw new ModerationError(404, '该案件的来源记录暂时不可用。');
          const archive = saved ? { ...JSON.parse(saved.evidence), archivedAt: saved.at } : null;
          const archivedStatus = saved?.action === 'ban' ? 'banned' : saved?.action === 'unban' ? 'unbanned' : saved?.action;
          const { evidenceKeys, ...caseView } = item ? await queue.withEvidence(item, feed) : {};
          json(res, 200, {
            item: item ? caseView : { ...archive, ban: null, owner: '', pending: false, status: archivedStatus },
            archivedEvidence: item && archive ? archive : null,
            sanction: item ? sanctionAvailability(item, feed) : null,
            records: caseAudit.all(id),
          });
          return;
        }
      }
      json(res, 404, { error: '页面不存在。' });
    } catch (error) {
      if (!res.headersSent && !res.destroyed) json(res, error.status || 500, { error: error.status ? error.message : '请求处理失败，请重试。' });
      if (!error.status) console.error('Moderation request failed:', error.code || error.name);
    }
  });
  server.on('close', () => db.close());
  return { server, config };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, name, role] = process.argv.slice(2);
  if (command === '--key') {
    if (!namePattern.test(name ?? '') || !['admin', 'reviewer'].includes(role)) {
      throw new Error('Usage: node ops/moderation/server.js --key <name> <admin|reviewer>');
    }
    const key = randomBytes(32).toString('base64url');
    console.log(JSON.stringify({ key, staffEntry: { name, role, keyHash: digest(key) } }, null, 2));
  } else {
    const configFile = process.env.CS2_MODERATION_CONFIG || '.runtime/moderation.json';
    const { server, config } = createModerationServer(JSON.parse(fs.readFileSync(configFile, 'utf8')));
    server.listen(config.port, '127.0.0.1', () => console.log('Moderation listening at http://127.0.0.1:' + config.port));
  }
}

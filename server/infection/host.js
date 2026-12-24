import { leftMatch, retireVacantRoom } from '../room-lifecycle.js';
import { createRoomLoop } from '../room-loop.js';
import { newRoomCode, roomPassword, tokensMatch } from '../room-access.js';
import { releaseNotices } from '../../scripts/release-notices.mjs';
import { weaponMotion } from './motion.js';
import { assetSender } from './assets.js';
import { clusterIpHash, formatBanRemaining } from '../ban-store.js';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { build } from 'vite';
import { loadMap } from './maps.js';
import { navigation } from './bots.js';
import { resolveRoster } from '../infection-round.js';
import { Room } from './rooms.js';
import { tickRate, snapshotTicks, protocol, infectionRoles, arsenals } from '../../shared/infection.js';
import { infectionModelPath } from '../../shared/infection-models.js';
import { registerRoleModels } from '../role-models.js';
import { CLIENT_BUILD, RULES_VERSION, ASSET_VERSION, compatibilityError } from '../../shared/online-build.js';
import { createPlayerTelemetry } from '../player-telemetry.js';
import { createAntiCheat } from '../anti-cheat.js';

const base = fileURLToPath(new URL('../../', import.meta.url));
// shared/physics.js has one global collision world per JS worker.
let running = false;
export async function launch(options) {
  if (running) throw Error('Use a separate process for each infection map');
  running = true;
  try {
    const host = await createHost(options);
    let closed = false;
    return {
      ...host,
      close() {
        if (closed) return;
        closed = true;
        try {
          host.close();
        } finally {
          running = false;
        }
      },
    };
  } catch (error) {
    running = false;
    throw error;
  }
}
async function createHost({
  port = 39731,
  root = resolve(base, '../地图评估'),
  key = 'pyramid',
  maxRooms = 4,
  catalog = infectionRoles,
  roster = {},
  registry,
} = {}) {
  resolveRoster(catalog, roster);
  const rooms = new Map(),
    files = new Map();
  let map;
  try {
    map = await loadMap(key, root, registry);
  } catch (err) {
    if (err.code !== 'ENOENT' || key !== 'pyramid') throw err;
    if (process.env.DUSTII_PRIVATE_MAP_ID) throw err;
    console.warn('金字塔资源缺失，使用训练仓');
    map = await loadMap('depot', root);
  }
  const nav = navigation(map);
  const telemetryUrl = (process.env.PERF_TELEMETRY_URL || '').trim();
  const telemetryToken = (process.env.PERF_TELEMETRY_TOKEN || '').trim();
  const telemetryOutbox = [];
  let telemetryFlushing = false;
  async function flushTelemetry() {
    if (!telemetryUrl || !telemetryToken || !telemetryOutbox.length || telemetryFlushing) return;
    telemetryFlushing = true;
    const batch = telemetryOutbox.splice(0, 64);
    try {
      await fetch(telemetryUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + telemetryToken },
        body: JSON.stringify({ events: batch }),
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      telemetryOutbox.unshift(...batch);
      if (telemetryOutbox.length > 512) telemetryOutbox.length = 512;
    } finally {
      telemetryFlushing = false;
    }
  }
  const telemetryFlushTimer = telemetryUrl && telemetryToken
    ? setInterval(() => void flushTelemetry(), 5000)
    : null;
  telemetryFlushTimer?.unref?.();
  const emitSecurityEvent = (event) => {
    if (!telemetryUrl || !telemetryToken || !event) return;
    if (telemetryOutbox.length < 512) telemetryOutbox.push(event);
    if (event.k === 'ac' || telemetryOutbox.length >= 16) void flushTelemetry();
  };
  const hashIp = (value) => {
    if (typeof value === 'string' && /^[a-f0-9]{12}$/.test(value)) return value;
    return createHash('sha256').update(String(value || '')).digest('hex').slice(0, 12);
  };
  const mapId = map.key.startsWith('de_') ? map.key : 'de_' + map.key;
  const telemetry = createPlayerTelemetry({ mapId, emitEvent: emitSecurityEvent, hashIp });
  const acBanUrl = telemetryUrl && telemetryToken
    ? telemetryUrl.replace(/\/internal\/telemetry(?:\?.*)?$/, '/internal/ac-ban')
    : '';
  const antiCheat = createAntiCheat({
    mapId,
    emitEvent: emitSecurityEvent,
    persistBans: !acBanUrl,
    onBanIssued: acBanUrl
      ? (payload) => {
          void fetch(acBanUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + telemetryToken },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(3000),
          }).catch(() => {});
        }
      : null,
  });
  const bundle = await build({
    configFile: false,
    define: { __CS2_RELEASE_NOTICES__: JSON.stringify(releaseNotices()) },
    publicDir: false,
    logLevel: 'error',
    build: {
      target: ['es2020', 'safari14', 'chrome87', 'ios14'],
      write: false,
      lib: { entry: resolve(base, 'client/infection/main.js'), formats: ['es'], name: 'InfectionPlay' },
    },
  });
  const output = (Array.isArray(bundle) ? bundle[0] : bundle).output;
  files.set('/play.css', ['text/css', output.find((o) => o.fileName.endsWith('.css'))?.source ?? '']);
  files.set('/play.js', ['application/javascript', output.find((o) => o.type === 'chunk').code]);
  const [shell, entry] = await Promise.all(
    ['index.html', 'client/infection/index.html'].map((file) => readFile(resolve(base, file), 'utf8'))
  );
  const shared = shell.match(/(<div id="loading-screen"[\s\S]+?)<!-- match-ui:end -->/);
  if (!shared || !entry.includes('<!-- match-ui -->')) throw Error('Missing shared match interface');
  const prefix = process.env.DUSTII_PRIVATE_MAP_ID;
  const html = prefix
    ? entry
        .replace('<head>', '<head><base href="/perf/">')
        .replace('href="play.css"', 'href="play/' + prefix + '/play.css"')
        .replace('src="play.js"', 'src="play/' + prefix + '/play.js"')
    : entry;
  files.set('/', ['text/html; charset=utf-8', html.replace('<!-- match-ui -->', () => shared[1])]);
  if (map.asset) files.set('/arena.glb', ['model/gltf-binary', map.asset]);
  const models = await registerRoleModels(files, catalog, (role, view) =>
    readFile(
      resolve(root, 'InfectionActors', view === 'first' ? 'Fitted' : '.', infectionModelPath(role, view))
    )
  );
  files.set('/config', [
    'application/json',
    JSON.stringify({
      catalog,
      models,
      map: {
        key: map.key,
        name: map.name,
        center: map.center,
        radar: nav.radar,
        boxes: map.boxes,
        ladders: map.ladders,
        walls: map.walls,
        exclude: map.exclude,
        lighting: map.lighting,
        ao: map.shading,
      },
    }),
  ]);
  const gear = new Map([
    ['squad', 'characters-cs2/ct-sas.glb'],
    ['stances', 'characters-cs2/animations.glb'],
  ]);
  // Only selected weapons download their motion. Optional weapons already
  // have separate files. Keep the fallback when external assets are absent.
  const common = await readFile(resolve(base, 'public/assets/viewmodel/animations.glb')).catch(() => null);
  for (const key of [...new Set([...Object.keys(arsenals), 'knife', 'hegrenade'])]) {
    if (common)
      files.set('/gear/' + (key === 'knife' ? 'dual' : key) + '-motion', [
        'model/gltf-binary',
        weaponMotion(common, key),
      ]);
  }
  const sendAsset = assetSender();
  const http = createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    // Standalone simulation tests use the same public files as /perf/assets/.
    if (!prefix && /^\/assets\/asset-manifest(?:-mobile)?\.json$/.test(path)) {
      return sendAsset(
        req,
        res,
        path,
        'application/json',
        () => readFile(resolve(base, 'public' + path)),
        'no-cache'
      );
    }
    if (!prefix && /^\/assets\/audio\/music\/(?:manifest\.json|optional\/[\w-]+\/[\w.-]+\.mp3)$/.test(path)) {
      return sendAsset(
        req,
        res,
        path,
        path.endsWith('.json') ? 'application/json' : 'audio/mpeg',
        () => readFile(resolve(base, 'public' + path)),
        'private, max-age=900'
      );
    }
    if (!prefix && path === '/download-config.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          schemaVersion: 1,
          assetBaseURL: null,
          mapBaseURL: null,
          fallbackToGameServer: false,
        })
      );
    }
    if (
      !prefix &&
      /^\/assets\/(?:gloves|weapons|characters-cs2\/arms|viewmodel)\/(?:[\w-]+\/)*[\w.-]+\.(?:glb|webp|png|jpg)$/.test(
        path
      )
    ) {
      const ext = path.split('.').pop();
      return sendAsset(
        req,
        res,
        path,
        ext === 'glb' ? 'model/gltf-binary' : 'image/' + ext,
        () => readFile(resolve(base, 'public' + path)),
        'private, max-age=900'
      );
    }
    if (/^\/assets\/ui-cs2\/[a-zA-Z0-9_-]+\.svg$/.test(path)) {
      return sendAsset(
        req,
        res,
        path,
        'image/svg+xml',
        () => readFile(resolve(base, 'public' + path)),
        'private, max-age=900'
      );
    }
    if (
      /^\/assets\/audio\/(?:cs2\/(?:manifest\.json|[\w.-]+\.(?:mp3|wav|ogg))|footstep_concrete_00[0-4]\.ogg)$/.test(
        path
      )
    ) {
      const mime = path.endsWith('.json')
        ? 'application/json'
        : path.endsWith('.ogg')
          ? 'audio/ogg'
          : path.endsWith('.wav')
            ? 'audio/wav'
            : 'audio/mpeg';
      return sendAsset(
        req,
        res,
        path,
        mime,
        () => readFile(resolve(base, 'public' + path)),
        'private, max-age=900'
      );
    }
    if (path.startsWith('/gear/') && gear.has(path.slice(6))) {
      return sendAsset(
        req,
        res,
        path,
        'model/gltf-binary',
        () => readFile(resolve(base, 'public/assets', gear.get(path.slice(6)))),
        'private, max-age=900'
      );
    }
    if (path === '/room-directory.json' || path === '/internal-rooms.json') {
      const rows = [...rooms.values()].map((room) => room.directoryEntry());
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(
        JSON.stringify(
          path === '/room-directory.json'
            ? rows.filter((row) => row.humans)
            : {
                rooms: [...rooms.keys()],
                totalRooms: rooms.size,
                net: telemetry.liveNetworkSnapshot(),
                maxRooms,
                humans: rows.reduce((n, r) => n + r.humans, 0),
                bots: rows.reduce((n, r) => n + r.bots, 0),
              }
        )
      );
    }
    if (path === '/internal/ac-bans-sync') {
      const remote = req.socket?.remoteAddress || '';
      const loopback = !req.headers['x-forwarded-for'] && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote);
      const auth = String(req.headers.authorization || '');
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (req.method !== 'POST' || !loopback || !telemetryToken || !tokensMatch(telemetryToken, token)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false }));
      }
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total <= 1024 * 1024) chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          const changed = antiCheat.mergeBans(body);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true, changed, summary: antiCheat.summary() }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false }));
        }
      });
      return;
    }
    const file = files.get(path);
    if (path === '/health')
      return res.end(JSON.stringify({ protocol, map: map.key, rooms: rooms.size, antiCheat: antiCheat.summary() }));
    if (!file) {
      res.writeHead(404);
      return res.end();
    }
    return sendAsset(
      req,
      res,
      path,
      file[0],
      () => file[1],
      file[0] === 'model/gltf-binary' ? 'private, max-age=120' : 'no-store'
    );
  });
  const wss = new WebSocketServer({
    server: http,
    path: '/ws',
    maxPayload: 1024,
    perMessageDeflate: false,
    verifyClient: ({ origin, req }) =>
      !origin ||
      origin === 'http://' + req.headers.host ||
      (process.env.DUSTII_PRIVATE_MAP_ID && req.headers['x-cs2-gateway'] === '1'),
  });
  wss.on('connection', (socket, request) => {
    let room,
      peer,
      rate = 0,
      epoch = performance.now();
    const gateway = request.headers['x-cs2-gateway'] === '1' && !!process.env.DUSTII_PRIVATE_MAP_ID;
    const timeout = setTimeout(() => socket.close(4000, '加入超时'), 30000);
    socket.alive = true;
    socket.on('pong', () => (socket.alive = true));
    socket.on('error', () => socket.terminate());
    socket.on('close', (code, reason) => {
      clearTimeout(timeout);
      if (!peer) return;
      room.disconnect(peer, socket, leftMatch(code, reason));
      retireVacantRoom(rooms, room.key, room);
    });
    socket.on('message', (bytes, binary) => {
      if (binary) return socket.close(4000, '仅接受 JSON');
      const now = performance.now();
      if (now - epoch >= 1000) {
        epoch = now;
        rate = 0;
      }
      if (++rate > 100) return socket.close(4000, '输入过于频繁');
      try {
        const msg = JSON.parse(bytes.toString());
        if (!peer) {
          if (msg?.type !== 'join' || msg.version !== protocol || msg.mode !== 'infection')
            throw Error('无效模式或版本');
          const incompatible = compatibilityError(msg);
          if (incompatible) {
            socket.send(JSON.stringify({ type: 'error', code: 'INCOMPATIBLE_CLIENT', message: incompatible }));
            return;
          }
          const verifiedUid = gateway && typeof request?.headers?.['x-cs2-verified-uid'] === 'string'
            ? request.headers['x-cs2-verified-uid'].trim().slice(0, 128)
            : '';
          const join = verifiedUid ? { ...msg, playerUid: verifiedUid } : msg;
          const rawRemoteIp = request?.socket?.remoteAddress || '';
          const banIpHeader = gateway && /^[a-f0-9]{20}$/.test(request.headers['x-cs2-ban-ip-hash'])
            ? request.headers['x-cs2-ban-ip-hash'].slice(0, 24)
            : '';
          const ban = antiCheat.checkBan({
            uid: typeof join.playerUid === 'string' ? join.playerUid.trim().slice(0, 128) : null,
            ipHash: banIpHeader || null,
            rawIp: banIpHeader ? null : rawRemoteIp,
          });
          if (ban.banned) {
            socket.send(JSON.stringify({
              type: 'error',
              code: 'ANTICHEAT_BANNED',
              message: `检测到异常作弊行为，当前账号已被封禁（剩余${formatBanRemaining(ban.remainingSec)}）。`,
            }));
            return;
          }
          const code = typeof join.room === 'string' ? join.room.trim().toUpperCase() : '';
          const password = roomPassword(join.password);
          if (join.existing || code || join.resumeToken) {
            room = rooms.get(code);
            if (!room) {
              return socket.send(
                JSON.stringify({
                  type: 'error',
                  code: 'ROOM_GONE',
                  message: '房间已经关闭，请返回大厅重新选择',
                })
              );
            }
            const resumePeer = join.resumeToken ? room.peers.get(join.resumeToken) : null;
            const resumeIdentityMismatch = Boolean(
              resumePeer && !room.hasValidResumeToken(join.resumeToken, join.playerUid)
            );
            if (resumeIdentityMismatch) {
              return socket.send(
                JSON.stringify({
                  type: 'error',
                  code: 'RESUME_IDENTITY_MISMATCH',
                  message: '恢复席位与当前账号不匹配，请返回大厅重新加入。',
                })
              );
            }
            if (join.resumeOnly === true && !room.hasValidResumeToken(join.resumeToken, join.playerUid)) {
              return socket.send(
                JSON.stringify({
                  type: 'error',
                  code: 'RESUME_EXPIRED',
                  message: '席位已释放，请重新加入房间。',
                })
              );
            }
            if (room.password && !room.hasValidResumeToken(join.resumeToken, join.playerUid) && !tokensMatch(room.password, password)) {
              socket.send(
                JSON.stringify({
                  type: 'error',
                  code: password ? 'WRONG_PASSWORD' : 'PASSWORD_REQUIRED',
                  message: password ? '房间密码错误，请核对后重试。' : '请输入房间密码。',
                })
              );
              return;
            }
          } else {
            if (rooms.size >= maxRooms) throw Error('服务器当前房间数量已达上限');
            room = new Room(newRoomCode(rooms), { map, nav, catalog, roster, password, antiCheat, telemetry });
          }
          if (!room.hasValidResumeToken(join.resumeToken, join.playerUid) && !room.directoryEntry().joinable) {
            return socket.send(
              JSON.stringify({ type: 'error', code: 'ROOM_FULL', message: '房间已满，请返回大厅重新选择' })
            );
          }
          const clientIpHash = gateway && /^[a-f0-9]{12}$/.test(request.headers['x-cs2-client-ip-hash'])
            ? request.headers['x-cs2-client-ip-hash'].slice(0, 16)
            : hashIp(rawRemoteIp);
          const banIpHash = banIpHeader || clusterIpHash(rawRemoteIp);
          peer = room.connect(socket, join, {
            ipHash: clientIpHash,
            banIpHash,
            transport: gateway && request?.headers?.['x-cs2-transport'] === 'udp' ? 'udp' : 'ws',
          });
          rooms.set(room.key, room);
          clearTimeout(timeout);
        } else {
          if (peer.socket !== socket) return;
          if (msg?.ackSid !== undefined) room.acknowledge(peer, msg.ackSid);
          if (msg?.type === 'ping' && Number.isFinite(msg.time)) {
            telemetry.recordClientPing(peer.securityId, { rtt: msg.rtt, fps: msg.fps });
            socket.send(JSON.stringify({ type: 'pong', time: msg.time }));
          } else if (msg?.type === 'snapAck') {
            // The acknowledgement was handled above. Keep the message type
            // explicit so the shared protocol does not classify it as unknown.
          }
          else if (msg?.type === '_bp') {
            // Gateway backpressure telemetry is transport metadata and does not
            // belong to the infection rules layer.
          }
          else if (msg?.type === 'input') room.input(peer, msg);
          else if (msg?.type === 'buy') {
            if (typeof msg.weapon !== 'string') throw Error('无效的购买物品。');
            const result = room.buy(peer, msg.weapon);
            if (!result.ok) socket.send(JSON.stringify({ type: 'error', code: result.code || 'BUY_REJECTED', message: result.message }));
            else socket.send(JSON.stringify({ type: 'purchase', ...result }));
          } else if (msg?.type === 'refund') {
            const result = room.refund(peer, msg.weapon);
            socket.send(JSON.stringify(result.ok ? { type: 'refund', ...result } : { type: 'error', code: 'REFUND_REJECTED', message: result.message }));
          } else if (msg?.type) socket.send(JSON.stringify({ type: 'error', code: 'UNKNOWN_MESSAGE', message: '不支持的消息类型。' }));
        }
      } catch (e) {
        socket.close(
          e.message === '该席位仍在线' ? 4010 : 4000,
          e instanceof SyntaxError ? 'JSON 格式错误' : e.message.slice(0, 36)
        );
      }
    });
  });
  let ping = 0;
  const timer = createRoomLoop({
    rooms,
    tickRate,
    snapshotRate: tickRate / snapshotTicks,
    maxSteps: 3,
    beforePoll(now) {
      if (now >= ping) {
        ping = now + 5000;
        for (const s of wss.clients) {
          if (!s.alive) s.terminate();
          else {
            s.alive = false;
            s.ping();
          }
        }
      }
    },
    // Actors still advance during the grace period, even when the room is empty.
    active: (room, key, wall) => !retireVacantRoom(rooms, key, room, wall),
    advance: (room) => room.advance(),
    publish: (room, wall) => room.publish(wall),
    onError(err, room, key) {
      console.error('暂停异常房间', key, err);
      rooms.delete(key);
      for (const p of room.peers.values()) p.socket?.close(1011, '房间重置');
    },
  }).start();
  function close() {
    clearInterval(timer);
    if (telemetryFlushTimer) clearInterval(telemetryFlushTimer);
    void flushTelemetry();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    http.close();
    http.closeAllConnections();
  }
  await new Promise((ok, fail) => {
    http.once('error', fail);
    http.listen(port, '127.0.0.1', ok);
  }).catch((e) => {
    close();
    throw e;
  });
  return { port: http.address().port, rooms, close, map };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = await launch({
    port: Number(process.env.PORT ?? process.env.INFECTION_PORT ?? 39731),
    maxRooms: Number(process.env.DUST2_PRIVATE_MAX_ROOMS || 4),
    key: process.env.INFECTION_MAP || 'pyramid',
  });
  if (process.env.DUSTII_PRIVATE_MAP_ID)
    console.log(
      JSON.stringify({
        service: 'dust2-private-game',
        mapId: process.env.DUSTII_PRIVATE_MAP_ID,
        port: host.port,
      })
    );
  else console.log(host.map.name, 'http://127.0.0.1:' + host.port);
  process.once('SIGTERM', host.close);
  process.once('SIGINT', host.close);
}

import { RoomLifetime } from '../room-lifecycle.js';
import { SnapshotSender } from '../snapshot-stream.js';
import { randomUUID, randomInt } from 'node:crypto';
import { encodeDeltaSnapshot } from '../../shared/snapshot-delta.js';
import { sentViewTime, tickTime } from '../../shared/snapshot-view.js';
import { tickRate, snapshotTicks, protocol, arsenals, infectionRules } from '../../shared/infection.js';
import { InfectionMatch } from './match.js';
import { CLIENT_BUILD, RULES_VERSION, ASSET_VERSION } from '../../shared/online-build.js';

// The transport authenticates a seat with a random resume key. The game never receives a client-selected ID.
export class Room {
  constructor(
    key,
    {
      password = '',
      antiCheat = null,
      telemetry = null,
      afkKickMs = Math.max(0, Number(process.env.DUST2_AFK_KICK_MS ?? 120000)),
      afkWarnMs = null,
      ...options
    }
  ) {
    this.key = key;
    this.password = password;
    this.antiCheat = antiCheat;
    this.telemetry = telemetry;
    this.afkKickMs = Number.isFinite(afkKickMs) && afkKickMs > 0 ? Math.floor(afkKickMs) : 0;
    const warn = afkWarnMs === null || afkWarnMs === undefined
      ? Math.round(this.afkKickMs * 0.75)
      : Number(afkWarnMs);
    this.afkWarnMs = this.afkKickMs > 0 && Number.isFinite(warn) && warn > 0 && warn < this.afkKickMs
      ? Math.floor(warn)
      : 0;
    this.afkLastCheck = 0;
    this.options = options;
    this.peers = new Map();
    this.round = 0;
    this.frame = 0;
    this.lifetime = new RoomLifetime({
      clock: () => Math.round((this.frame * 1000) / tickRate),
      paddingMs: 2000,
      onExpire: (peer) => this.release(peer),
    });
    this.wins = { survivors: 0, infected: 0, draw: 0 };
    this.restart = null;
    this.start();
  }
  resetStream(peer) {
    peer.views.clear();
    peer.stream?.reset();
    peer.full = true;
    peer.round = this.round;
    peer.eventCursor = peer.confirmedEvent = this.match.serial;
  }
  acknowledge(peer, ackSid) {
    if (!peer.stream || !peer.socket || this.peers.get(peer.secret) !== peer) return;
    const confirmed = peer.stream.acknowledge(ackSid);
    if (confirmed) {
      peer.confirmedEvent = confirmed.marker;
      const rtt = Date.now() - confirmed.sentAt;
      if (rtt >= 1 && rtt <= 2000) this.telemetry?.recordServerRtt(peer.securityId, rtt);
    }
    if (ackSid === 0) peer.eventCursor = peer.confirmedEvent;
  }
  hasValidResumeToken(token, playerUid = null) {
    const peer = this.peers.get(token);
    if (!peer) return false;
    return !peer.playerUid || (typeof playerUid === 'string' && peer.playerUid === playerUid.trim());
  }
  securityId(peer) {
    return this.key + ':' + peer.id;
  }
  securityPlayer(peer) {
    const actor = this.match.actors.get(peer.id);
    const body = actor?.body;
    const kit = actor?.kit;
    return {
      id: this.securityId(peer),
      bot: Boolean(actor?.bot),
      alive: actor?.state?.status === 'alive',
      weapon: kit?.slots?.[kit.slot]?.id || (actor?.spec?.gun ? actor.weapon : 'knife'),
      x: body?.x || 0,
      y: body?.y || 0,
      z: body?.z || 0,
      vx: body?.vx || 0,
      vy: body?.vy || 0,
      vz: body?.vz || 0,
      yaw: body?.yaw || 0,
      pitch: body?.pitch || 0,
      crouch: Boolean(body && body.height < 1.6),
      grounded: Boolean(body?.grounded),
    };
  }
  startSecurity(peer, context = {}) {
    if (!this.antiCheat && !this.telemetry) return;
    peer.securityId = this.securityId(peer);
    peer.securityFinished = false;
    const common = {
      playerId: peer.securityId,
      uid: peer.playerUid || null,
      ip: context.ipHash || '',
      banIpHash: context.banIpHash || '',
      name: 'Player ' + peer.id,
      room: this.key,
      mode: 'infection',
      transport: context.transport === 'udp' ? 'udp' : 'ws',
      touchMode: peer.touchMode,
    };
    this.telemetry?.startSession(common);
    this.antiCheat?.startSession({
      ...common,
      ipHash: context.ipHash || '',
      onKick: ({ message }) => {
        peer.securityKicked = true;
        if (peer.socket?.readyState === 1) {
          peer.socket.send(JSON.stringify({ type: 'error', code: 'ANTICHEAT_KICK', message }));
          setTimeout(() => peer.socket?.close(1008, 'Anti-cheat'), 40).unref?.();
        }
      },
    });
  }
  resetAfk(peer, now = Date.now()) {
    peer.afkMs = 0;
    peer.afkTickAt = now;
    peer.afkWarned = false;
  }
  isActiveInput(peer, msg) {
    if (!msg || typeof msg !== 'object') return false;
    let active = Math.abs(Number(msg.forward) || 0) > 0.05 || Math.abs(Number(msg.right) || 0) > 0.05;
    if (msg.jump || msg.crouch || msg.fire || msg.alt || msg.use || msg.skill || msg.throw || msg.reload
      || msg.interact || msg.toggleBurst || msg.cancelGrenade) active = true;
    if (!active && Array.isArray(msg.moves)) {
      active = msg.moves.some((move) => move && (
        Math.abs(Number(move.forward) || 0) > 0.05 ||
        Math.abs(Number(move.right) || 0) > 0.05 ||
        move.jump === true ||
        move.crouch === true
      ));
    }
    const slot = Number(msg.slot) || 0;
    if (slot > 0 && slot !== peer.afkLastSlot) active = true;
    if (slot > 0) peer.afkLastSlot = slot;
    const shotId = Number(msg.shotId) || 0;
    if (shotId > 0 && shotId !== peer.afkLastShotId) active = true;
    if (shotId > 0) peer.afkLastShotId = shotId;
    const jumpId = Number(msg.jumpId) || 0;
    if (jumpId > 0 && peer.afkLastJumpId !== null && jumpId !== peer.afkLastJumpId) active = true;
    if (jumpId > 0) peer.afkLastJumpId = jumpId;
    const reloadId = Number(msg.reloadId) || 0;
    if (reloadId > 0 && peer.afkLastReloadId !== null && reloadId !== peer.afkLastReloadId) active = true;
    if (reloadId > 0) peer.afkLastReloadId = reloadId;
    if (Number.isInteger(msg.zoomLevel)) {
      if (peer.afkLastZoom !== null && msg.zoomLevel !== peer.afkLastZoom) active = true;
      peer.afkLastZoom = msg.zoomLevel;
    }
    const yaw = Number(msg.yaw), pitch = Number(msg.pitch);
    if (Number.isFinite(yaw) && Number.isFinite(pitch)) {
      if (peer.afkLastAim) {
        let dy = yaw - peer.afkLastAim.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        if (Math.hypot(dy, pitch - peer.afkLastAim.pitch) >= 0.015) {
          active = true;
          peer.afkLastAim = { yaw, pitch };
        }
      } else {
        peer.afkLastAim = { yaw, pitch };
      }
    }
    return active;
  }
  checkAfk(wallNow = Date.now()) {
    if (!this.afkKickMs || wallNow - this.afkLastCheck < 1000) return;
    this.afkLastCheck = wallNow;
    for (const peer of this.peers.values()) {
      const socket = peer.socket;
      const actor = this.match.actors.get(peer.id);
      if (!socket || !actor || peer.waiting || actor.state.status !== 'alive') continue;
      const last = peer.afkTickAt || wallNow;
      peer.afkTickAt = wallNow;
      peer.afkMs = Math.min(this.afkKickMs + 5000, peer.afkMs + Math.min(5000, Math.max(0, wallNow - last)));
      if (!peer.afkWarned && this.afkWarnMs && peer.afkMs >= this.afkWarnMs && peer.afkMs < this.afkKickMs) {
        peer.afkWarned = true;
        const remaining = Math.max(1, Math.ceil((this.afkKickMs - peer.afkMs) / 1000));
        socket.send(JSON.stringify({ type: 'error', code: 'AFK_WARNING', message: `检测到您已挂机，${remaining} 秒后若无操作将自动移出房间。` }));
      }
      if (peer.afkMs < this.afkKickMs) continue;
      socket.send(JSON.stringify({ type: 'error', code: 'AFK_KICK', message: '您因长时间挂机已被移出房间。' }));
      this.disconnect(peer, socket, true);
      if (!peer.waiting) {
        this.match.link(peer.id, true);
        const replacement = this.match.actors.get(peer.id);
        if (replacement) replacement.bot = true;
      }
      setTimeout(() => socket.close(1000, 'AFK'), 40).unref?.();
    }
  }
  finishSecurity(peer, reason = 'disconnect') {
    if (!peer.securityId || peer.securityFinished) return;
    peer.securityFinished = true;
    this.telemetry?.finishSession(peer.securityId, reason);
    this.antiCheat?.endSession(peer.securityId);
  }
  securityEvents(events) {
    if ((!this.antiCheat && !this.telemetry) || !Array.isArray(events) || !events.length) return;
    // Network recovery can replay up to 128 events. Observers consume each once per round.
    if (events.at(-1).seq <= this.securityCursor) return;
    const players = new Map();
    const eventId = (id) => this.match.actors.get(id)?.bot ? 'bot:' + id : this.securityId({ id });
    for (const peer of this.peers.values()) {
      if (!peer.waiting && peer.socket) players.set(peer.securityId, this.securityPlayer(peer));
    }
    const mapped = [];
    for (const event of events) {
      if (event.seq <= this.securityCursor) continue;
      this.securityCursor = event.seq;
      const actor = event.by ? this.match.actors.get(event.by) : this.match.actors.get(event.id);
      const source = event.kind === 'shot' ? event.id : event.by;
      const actorId = source ? eventId(source) : null;
      const victimId = event.id ? eventId(event.id) : null;
      if (event.kind === 'shot' && actorId) {
        mapped.push({
          type: 'shot',
          shooterId: actorId,
          aim: { yaw: actor?.body?.yaw || 0, pitch: actor?.body?.pitch || 0 },
        });
      } else if (event.kind === 'hit' && actorId && victimId) {
        mapped.push({
          type: 'hit',
          shooterId: actorId,
          targetId: victimId,
          damage: event.damage,
          weapon: event.weapon || actor?.kit?.slots?.[actor.kit.slot]?.id || 'knife',
          headshot: Boolean(event.head),
        });
      } else if (['down', 'eliminate', 'infect'].includes(event.kind) && actorId && victimId) {
        mapped.push({
          type: 'kill',
          killerId: actorId,
          victimId,
          weapon: event.weapon || actor?.kit?.slots?.[actor.kit.slot]?.id || 'knife',
          headshot: Boolean(event.head),
        });
      }
    }
    if (!mapped.length) return;
    this.telemetry?.observeRoomEvents({ players }, mapped);
    this.antiCheat?.observeRoomEvents({ players }, mapped, Date.now());
  }
  directoryEntry() {
    const capacity = this.match.actors.size;
    const humans = [...this.peers.values()].filter((p) => p.socket).length;
    return {
      code: this.key,
      mode: 'infection',
      humans,
      capacity,
      bots: capacity - humans,
      locked: Boolean(this.password),
      joinable: this.peers.size < capacity,
      phase: this.match.state.phase,
      round: this.round,
    };
  }
  start() {
    this.match = new InfectionMatch({ ...this.options, seed: randomInt(0x100000000), round: ++this.round });
    this.restart = null;
    this.baseline = null;
    this.published = 0;
    this.securityCursor = 0;
    for (const peer of this.peers.values()) {
      this.resetStream(peer);
      if (!peer.socket) {
        peer.waiting = true;
        continue;
      }
      peer.waiting = false;
      this.match.link(peer.id, true, peer.weapon);
    }
  }
  connect(socket, join, context = {}) {
    if (join.version !== protocol) throw Error('客户端版本不匹配');
    const weapon = Object.hasOwn(arsenals, join.weapon) && join.weapon !== 'deagle' ? join.weapon : 'ak47';
    this.lifetime.prune();
    let peer = this.peers.get(join.resumeToken);
    const resumed = Boolean(peer);
    if (resumed && !this.hasValidResumeToken(join.resumeToken, join.playerUid))
      throw Error('席位与账号不匹配');
    if (!resumed && join.resumeOnly === true) throw Error('席位已释放，请重新加入房间。');
    if (peer?.socket) throw Error('该席位仍在线');
    if (!peer) {
      const occupied = new Set([...this.peers.values()].map((p) => p.id));
      const id = [...this.match.actors.keys()].find((k) => !occupied.has(k));
      if (!id) throw Error('房间人数已满，请换房');
      const playerUid = typeof join.playerUid === 'string' && /^[A-Za-z0-9._:@-]{1,128}$/.test(join.playerUid.trim())
        ? join.playerUid.trim()
        : null;
      peer = {
        id,
        secret: randomUUID(),
        weapon,
        playerUid,
        touchMode: join.touchMode === 1,
        buyAt: -Infinity,
        waiting: this.match.state.phase !== 'warmup',
      };
      this.peers.set(peer.secret, peer);
    }
    if (resumed) {
      if (typeof join.playerUid === 'string' && /^[A-Za-z0-9._:@-]{1,128}$/.test(join.playerUid.trim()))
        peer.playerUid = join.playerUid.trim();
      peer.touchMode = join.touchMode === 1;
    }
    if (this.match.state.phase === 'warmup') peer.waiting = false;
    peer.securityKicked = false;
    peer.socket = socket;
    this.resetAfk(peer);
    peer.afkLastSlot = 0;
    peer.afkLastShotId = 0;
    peer.afkLastJumpId = null;
    peer.afkLastReloadId = null;
    peer.afkLastZoom = null;
    peer.afkLastAim = null;
    peer.views = new Map();
    peer.stream = join.snapshotDelta === 1 && join.ackDelta === 1 ? new SnapshotSender() : null;
    this.resetStream(peer);
    this.lifetime.joined(peer.secret);
    if (!peer.waiting) this.match.link(peer.id, true, peer.weapon);
    this.startSecurity(peer, context);
    socket.send(
      JSON.stringify({
        type: 'welcome',
        mode: 'infection',
        clientBuild: CLIENT_BUILD,
        rulesVersion: RULES_VERSION,
        assetVersion: ASSET_VERSION,
        ackDelta: peer.stream ? 1 : 0,
        id: peer.id,
        resumeToken: peer.secret,
        reconnectGraceMs: infectionRules.grace * 1000,
        resumed,
        room: this.key,
        locked: Boolean(this.password),
        capacity: this.match.actors.size,
        tickRate,
        snapshotRate: tickRate / snapshotTicks,
        movementProtocol: 1,
        shotProtocol: 1,
        version: protocol,
      })
    );
    return peer;
  }
  release(peer) {
    if (peer.socket || this.peers.get(peer.secret) !== peer) return;
    this.peers.delete(peer.secret);
    if (!peer.waiting && this.match.state.phase === 'warmup') {
      this.match.link(peer.id, true);
      this.match.actors.get(peer.id).bot = true;
    }
  }
  disconnect(peer, socket, left = false) {
    if (peer.socket !== socket || this.peers.get(peer.secret) !== peer) return;
    this.securityEvents(this.match.events);
    this.finishSecurity(peer, left ? 'normal' : 'disconnect');
    peer.socket = null;
    peer.stream = null;
    peer.views.clear();
    if (!peer.waiting) this.match.link(peer.id, false);
    if (left) this.release(peer);
    else this.lifetime.reserve(peer.secret, peer, infectionRules.grace * 1000);
    if (![...this.peers.values()].some((p) => p.socket)) this.lifetime.vacant();
  }
  input(peer, msg) {
    if (peer.waiting || !peer.socket || this.peers.get(peer.secret) !== peer) return false;
    // Only use a frame sent to this seat during this life. A client never
    // supplies a timestamp, an enemy position or an amount of compensation.
    const receivedAt = Date.now();
    const viewTime = sentViewTime(peer.views, msg, snapshotTicks);
    const player = this.securityPlayer(peer);
    const actor = this.match.actors.get(peer.id);
    if (!this.match.acceptsInput(actor, msg)) {
      this.telemetry?.recordInput(peer.securityId, msg, false, player.alive, receivedAt);
      return false;
    }
    const input = this.match.normalizeInput(msg, viewTime);
    this.antiCheat?.onInput(player, input, msg, receivedAt);
    if (viewTime !== null) {
      // Both values are round-relative milliseconds. The last argument is the wall clock for evidence.
      this.antiCheat?.observeViewTime(peer.securityId, {
        viewTime, receivedAt: tickTime(this.match.frames, tickRate), maxAllowedRewindMs: 200,
      }, receivedAt);
    }
    if (input.fire && !actor.input.fire && actor.spec.gun && player.alive && this.match.state.phase !== 'warmup') {
      const last = Array.isArray(msg.moves) ? msg.moves.at(-1) : null;
      const shot = { ...input, seq: msg.seq, shotId: msg.seq };
      if (Number.isFinite(last?.yaw) && Math.abs(last.yaw) <= 2 * Math.PI && Number.isFinite(last.pitch))
        shot.moves = [last];
      const check = this.antiCheat?.evaluateShot(player, shot, { receivedAt }, receivedAt);
      if (check && !check.allow) {
        input.fire = false;
        this.telemetry?.recordShotRejected(peer.securityId, check.reason, receivedAt);
      }
    }
    const accepted = this.match.applyInput(actor, input);
    this.telemetry?.recordInput(peer.securityId, input, accepted, player.alive, receivedAt);
    if (accepted && this.isActiveInput(peer, input)) this.resetAfk(peer, receivedAt);
    return accepted;
  }
  buy(peer, weapon) {
    if (!peer || this.peers.get(peer.secret) !== peer || peer.waiting)
      return { ok: false, message: '当前席位还不能购买武器。' };
    const now = (this.frame * 1000) / tickRate;
    if (now - peer.buyAt < 250) return { ok: false, code: 'BUY_RATE', message: '购买操作过于频繁。' };
    peer.buyAt = now;
    const result = this.match.buy(peer.id, weapon);
    if (result.ok && result.slot === 1) peer.weapon = result.weapon;
    return result;
  }
  refund(peer, weapon) {
    if (!peer || this.peers.get(peer.secret) !== peer || peer.waiting)
      return { ok: false, message: '当前席位还不能退还武器。' };
    return this.match.refund(peer.id, weapon);
  }
  // Manual stepping for simulations uses the same phases as the worker.
  tick() {
    this.advance();
    if (this.frame % snapshotTicks === 0) this.publish();
  }
  advance() {
    this.frame++;
    if (this.restart !== null && this.frame >= this.restart) this.start();
    // Return an expired warmup seat to its bot before advancing the round.
    this.lifetime.prune();
    this.match.step();
    this.checkAfk();
    if (this.frame % tickRate === 0) {
      for (const peer of this.peers.values()) {
        if (peer.socket) this.telemetry?.samplePlayerSpeed(this.securityPlayer(peer));
      }
    }
    if (this.match.state.winner && this.restart === null) {
      this.wins[this.match.state.winner]++;
      this.restart = this.frame + tickRate * 6;
    }
  }
  publish(now = Date.now()) {
    this.published++;
    const current = { ...this.match.snapshot(), type: 'snapshot', room: this.key, tick: this.match.frames };
    const time = this.match.recordPoses();
    const events = current.events;
    this.securityEvents(events);
    current.events = [];
    // Private ammo and inventory stay outside the shared public snapshot.
    current.drops = current.drops.slice();
    const patches = new Map();
    let legacyDelta;
    const batches = new Map();
    for (const peer of this.peers.values()) {
      const socket = peer.socket;
      if (!socket || socket.readyState !== 1) continue;
      if (peer.round !== this.round) this.resetStream(peer);
      if (socket.bufferedAmount > 128 * 1024) {
        if (socket.bufferedAmount > 512 * 1024) socket.terminate();
        peer.full = true;
        continue;
      }
      const full = peer.full || this.published % 45 === 0;
      const packet = peer.stream
        ? peer.stream.encode(current, now, { full, cache: patches, marker: this.match.serial })
        : full
          ? current
          : (legacyDelta ??= encodeDeltaSnapshot(current, this.baseline));
      if (!packet) continue;
      // A congested socket catches up from its own cursor. Keep events out
      // of the cached deltas so another seat cannot replay them by mistake.
      let batch = batches.get(peer.eventCursor);
      if (!batch) {
        batch = events.filter((e) => e.seq > peer.eventCursor);
        batches.set(peer.eventCursor, batch);
      }
      const state = batch.length ? { ...packet, events: batch } : packet;
      socket.send(
        JSON.stringify({
          type: 'frame',
          state,
          me: peer.waiting ? null : this.match.personal(peer.id),
          wins: this.wins,
          waiting: peer.waiting,
        })
      );
      if (!peer.waiting) {
        peer.views.set(current.tick, {
          round: current.round,
          life: this.match.actors.get(peer.id).state.life,
          time,
        });
        // Eight 15 Hz frames cover network jitter. The hit query separately caps rewind at 200 ms.
        if (peer.views.size > 8) peer.views.delete(peer.views.keys().next().value);
      }
      peer.eventCursor = this.match.serial;
      peer.full = false;
    }
    this.baseline = current;
  }
}

import { RoomLifetime } from '../room-lifecycle.js';
import { SnapshotSender } from '../snapshot-stream.js';
import { randomUUID, randomInt } from 'node:crypto';
import { encodeDeltaSnapshot } from '../../shared/snapshot-delta.js';
import { sentViewTime } from '../../shared/snapshot-view.js';
import { tickRate, snapshotTicks, protocol, arsenals, infectionRules } from '../../shared/infection.js';
import { InfectionMatch } from './match.js';
import { CLIENT_BUILD, RULES_VERSION, ASSET_VERSION } from '../../shared/online-build.js';

// The transport authenticates a seat with a random resume key. The game never receives a client-selected ID.
export class Room {
  constructor(key, { password = '', ...options }) {
    this.key = key;
    this.password = password;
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
    if (confirmed) peer.confirmedEvent = confirmed.marker;
    if (ackSid === 0) peer.eventCursor = peer.confirmedEvent;
  }
  hasValidResumeToken(token, playerUid = null) {
    const peer = this.peers.get(token);
    if (!peer) return false;
    return !peer.playerUid || !playerUid || peer.playerUid === playerUid;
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
  connect(socket, join) {
    if (join.version !== protocol) throw Error('客户端版本不匹配');
    const weapon = Object.hasOwn(arsenals, join.weapon) && join.weapon !== 'deagle' ? join.weapon : 'ak47';
    this.lifetime.prune();
    let peer = this.peers.get(join.resumeToken);
    const resumed = Boolean(peer);
    if (resumed && peer.playerUid && join.playerUid && peer.playerUid !== join.playerUid)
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
    peer.socket = socket;
    peer.views = new Map();
    peer.stream = join.snapshotDelta === 1 && join.ackDelta === 1 ? new SnapshotSender() : null;
    this.resetStream(peer);
    this.lifetime.joined(peer.secret);
    if (!peer.waiting) this.match.link(peer.id, true, peer.weapon);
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
    return this.match.input(peer.id, msg, sentViewTime(peer.views, msg, snapshotTicks));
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
    if (this.match.state.winner && this.restart === null) {
      this.wins[this.match.state.winner]++;
      this.restart = this.frame + tickRate * 6;
    }
  }
  publish(now = performance.now()) {
    this.published++;
    const current = { ...this.match.snapshot(), type: 'snapshot', room: this.key, tick: this.match.frames };
    const time = this.match.recordPoses();
    const events = current.events;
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

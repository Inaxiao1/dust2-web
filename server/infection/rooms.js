import { randomUUID, randomInt } from 'node:crypto';
import { encodeDeltaSnapshot } from '../../shared/snapshot-delta.js';
import { tickRate, protocol, arsenals, infectionRules } from '../../shared/infection.js';
import { InfectionMatch } from './match.js';

// The transport authenticates a seat with a random resume key. The game never receives a client-selected ID.
export class Room {
  constructor(key, { password = '', ...options }) {
    this.key = key;
    this.password = password;
    this.options = options;
    this.peers = new Map();
    this.round = 0;
    this.frame = 0;
    this.wins = { survivors: 0, infected: 0, draw: 0 };
    this.restart = null;
    this.start();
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
    this.lastEvent = 0;
    for (const peer of this.peers.values()) {
      peer.views.clear();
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
    let peer = this.peers.get(join.resumeToken);
    if (peer?.socket) throw Error('该席位仍在线');
    if (!peer) {
      const occupied = new Set([...this.peers.values()].map((p) => p.id));
      const id = [...this.match.actors.keys()].find((k) => !occupied.has(k));
      if (!id) throw Error('房间人数已满，请换房');
      peer = { id, secret: randomUUID(), weapon, waiting: this.match.state.phase !== 'warmup' };
      this.peers.set(peer.secret, peer);
    }
    if (this.match.state.phase === 'warmup') peer.waiting = false;
    peer.socket = socket;
    peer.views = new Map();
    peer.full = true;
    peer.expires = null;
    if (!peer.waiting) this.match.link(peer.id, true, peer.weapon);
    socket.send(
      JSON.stringify({
        type: 'welcome',
        mode: 'infection',
        id: peer.id,
        resumeToken: peer.secret,
        room: this.key,
        version: protocol,
      })
    );
    return peer;
  }
  disconnect(peer, socket, left = false) {
    if (peer.socket !== socket) return;
    peer.socket = null;
    // Intentional exits do not reserve a seat. A live round still admits
    // replacements only as spectators. During warmup the bot can resume.
    if (left) {
      this.peers.delete(peer.secret);
      if (!peer.waiting) {
        const warm = this.match.state.phase === 'warmup';
        this.match.link(peer.id, warm);
        if (warm) this.match.actors.get(peer.id).bot = true;
      }
      return;
    }
    if (peer.waiting) this.peers.delete(peer.secret);
    else {
      this.match.link(peer.id, false);
      peer.expires = this.frame + 1 + infectionRules.grace * tickRate;
    }
  }
  input(peer, msg) {
    if (peer.waiting || !peer.socket || this.peers.get(peer.secret) !== peer) return false;
    // Only use a frame sent to this seat during this life. A client never
    // supplies a timestamp, an enemy position or an amount of compensation.
    const view = peer.views.get(msg.viewTick);
    const time = view && view.round === msg.round && view.life === msg.life ? view.time : null;
    return this.match.input(peer.id, msg, time);
  }
  tick() {
    this.frame++;
    if (this.restart !== null && this.frame >= this.restart) this.start();
    this.match.step();
    for (const [secret, peer] of this.peers) {
      if (peer.socket || this.frame < peer.expires) continue;
      // A departed player cannot be replaced mid-round. Free the reservation for next round.
      if (peer.waiting || this.match.state.phase !== 'warmup') this.peers.delete(secret);
    }
    if (this.match.state.winner && this.restart === null) {
      this.wins[this.match.state.winner]++;
      this.restart = this.frame + tickRate * 6;
    }
    if (this.frame % 2) return;
    const current = { ...this.match.snapshot(), type: 'snapshot', room: this.key, tick: this.match.frames };
    const time = this.match.recordPoses();
    current.events = current.events.filter((e) => e.seq > this.lastEvent);
    this.lastEvent = this.match.serial;
    // Do not alias mutable containers from the next simulation step.
    current.drops = current.drops.slice();
    const delta = encodeDeltaSnapshot(current, this.baseline);
    for (const peer of this.peers.values()) {
      const socket = peer.socket;
      if (!socket || socket.readyState !== 1) continue;
      if (socket.bufferedAmount > 128 * 1024) {
        if (socket.bufferedAmount > 512 * 1024) socket.terminate();
        peer.full = true;
        continue;
      }
      const state = peer.full || this.frame % 90 === 0 ? current : delta;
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
      peer.full = false;
    }
    this.baseline = current;
  }
}

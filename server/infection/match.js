import { stepRole } from '../../shared/infection-physics.js';
import { packMovementState } from '../../shared/movement-commands.js';
import { tickTime } from '../../shared/snapshot-view.js';
import { PlayerTimeline } from '../../shared/player-timeline.js';
import { createInfectionRound, infectionRules as rules } from '../infection-round.js';
import { arsenals, infectionRoles, tickRate } from '../../shared/infection.js';
import { canTeamUseWeapon, normalizeWeapon, WEAPONS } from '../../shared/weapons.js';
import { createPlayerState, isHullClear } from '../../shared/physics.js';
import { shotPose, loadout, selectWeapon, combat, Drops, infectionUtility, push } from './combat.js';
import { spawnFor } from './maps.js';
import { defenses, think } from './bots.js';

const dt = 1 / tickRate;
const speedScale = (a, now) => a.spec.speed * (now < a.slowUntil ? a.slow : 1) * (1 + 0.025 * (a.state.level - 1));
const live = (a) => a.state.status === 'alive';
const fixed = (n) => Math.round(n * 100) / 100;
const clamp = (n, limit) => (Number.isFinite(n) ? Math.max(-limit, Math.min(limit, n)) : 0);

export class InfectionMatch {
  constructor({
    map,
    count = 16,
    seed = 1,
    round = 1,
    catalog = infectionRoles,
    roster = {},
    nav,
    weapon = 'ak47',
  }) {
    const ids = Array.from({ length: count }, (_, i) => String(i + 1));
    this.game = createInfectionRound({ ids, seed, round, catalog, roster, protection: 1.6 });
    this.map = map;
    this.catalog = catalog;
    this.nav = nav;
    this.defenses = defenses(nav, seed);
    // Seed only the spread sampler. Bot choices and role selection keep their own streams.
    let spreadSeed = (seed ^ 0x531cb7a9) >>> 0;
    const random = () => (spreadSeed = (Math.imul(1664525, spreadSeed) + 1013904223) >>> 0) / 4294967296;
    this.frames = 0;
    this.poseHistory = new PlayerTimeline();
    this.round = round;
    this.events = [];
    this.serial = 0;
    this.utility = infectionUtility(() => Math.round(tickTime(this.frames, tickRate)), this.signal);
    this.grenades = this.utility.simulation.projectiles;
    this.links = [];
    this.drops = new Drops(rules.warmup, map.spawns, seed);
    this.state = this.game.snapshot();
    this.actors = new Map(
      this.state.players.map((state, i) => {
        const id = state.id;
        const a = {
          state,
          id,
          bot: true,
          aimSway: count <= 12 ? 0.038 : 0.047,
          random,
          body: createPlayerState(map.spawns[(i + (seed >>> 0)) % map.spawns.length]),
          weapon,
        };
        this.reset(a);
        return [id, a];
      })
    );
  }
  reset(a) {
    a.spec = this.catalog[a.state.role];
    const money = Number.isFinite(a.money) ? a.money : rules.startingMoney;
    const pistol = a.kit?.slots?.[1]?.id || 'deagle';
    Object.assign(a, {
      input: {},
      edges: {},
      held: null,
      throwUntil: 0,
      kit: a.spec.gun ? loadout(a.weapon, pistol) : null,
      money,
      now: this.state.time,
      lastCombat: this.state.time,
      ready: 0,
      pending: null,
      slowUntil: 0,
      slow: 1,
      shots: 0,
      triggerWasDown: false,
      picking: null,
      order: null,
      route: null,
      retryAt: 0,
      failed: null,
      retreatUntil: 0,
      focus: null,
      focusUntil: 0,
      thinkAt: 0,
      nextHop: 0,
      lastInput: -1,
      lastSeq: -1,
    });
  }
  link(id, connected, weapon) {
    const a = this.actors.get(id);
    if (!a) return;
    a.bot = false;
    a.order = a.route = null;
    a.input = {};
    a.edges = {};
    a.triggerWasDown = false;
    a.lastSeq = -1;
    if (connected && this.state.phase === 'warmup' && weapon && a.weapon !== weapon) {
      a.weapon = weapon;
      a.kit = loadout(weapon);
    }
    this.links.push({ round: this.round, id, type: connected ? 'reconnect' : 'disconnect' });
  }
  recordPoses() {
    const time = tickTime(this.frames, tickRate);
    // Round position exactly as in the public frame. Keep live actor state full precision.
    const poses = Array.from(this.actors.values(), shotPose);
    for (const p of poses) {
      p.x = fixed(p.x);
      p.y = fixed(p.y);
      p.z = fixed(p.z);
    }
    this.poseHistory.push(time, poses);
    return time;
  }
  input(id, msg, viewTime = null) {
    const a = this.actors.get(id);
    if (!this.acceptsInput(a, msg)) return false;
    return this.applyInput(a, this.normalizeInput(msg, viewTime));
  }
  acceptsInput(a, msg) {
    return a && !a.bot && msg?.round === this.round && msg.life === a.state.life &&
      Number.isSafeInteger(msg.seq) && msg.seq > a.lastSeq;
  }
  normalizeInput(msg, viewTime) {
    const i = {
      seq: msg.seq,
      viewTime,
      zoomLevel: msg.zoomLevel === 2 ? 2 : 1,
      yaw: clamp(msg.yaw, Math.PI * 2),
      pitch: clamp(msg.pitch, 1.48),
      forward: clamp(msg.forward, 1),
      right: clamp(msg.right, 1),
    };
    for (const k of ['jump', 'crouch', 'walk', 'fire', 'alt', 'use', 'skill', 'throw', 'reload'])
      i[k] = msg[k] === true;
    if (Number.isInteger(msg.slot) && msg.slot >= 0 && msg.slot < 3) i.slot = msg.slot;
    return i;
  }
  applyInput(a, i) {
    a.lastSeq = i.seq;
    a.lastInput = this.frames;
    // Preserve a press and release that both arrive between two simulation steps.
    for (const key of ['jump', 'fire', 'alt', 'skill', 'throw', 'reload'])
      if (i[key] && !a.input[key]) a.edges[key] = true;
    // Only the first simulated tick of a press can acknowledge its local preview.
    if (i.fire && !a.input.fire && a.edges.shotId == null) {
      a.edges.shotId = i.seq;
      a.edges.viewTime = i.viewTime;
    }
    if (i.slot !== undefined) a.edges.slot = i.slot;
    a.input = i;
    return true;
  }
  buyStatus(a) {
    if (!a?.state || this.state.phase !== 'warmup')
      return { buyAllowed: false, buyReason: '开战后不能购买或更换武器。' };
    if (!live(a)) return { buyAllowed: false, buyReason: '存活时才可以购买。' };
    if (!a.spec.gun) return { buyAllowed: false, buyReason: '感染者不能购买枪械。' };
    return { buyAllowed: true, buyReason: '' };
  }
  buy(id, rawWeapon) {
    const a = this.actors.get(id);
    const available = this.buyStatus(a);
    if (!available.buyAllowed) return { ok: false, message: available.buyReason };
    if (typeof rawWeapon !== 'string') return { ok: false, message: '无效的购买物品。' };
    const weapon = normalizeWeapon(rawWeapon), gun = WEAPONS[weapon];
    const team = a.spec.team === 'human' ? 'CT' : 'T';
    if (!gun || !Object.hasOwn(arsenals, weapon) || ![1, 2].includes(gun.slot) || !canTeamUseWeapon(team, weapon))
      return { ok: false, message: '该枪械不在当前阵营的购买清单中。' };
    const current = a.kit?.slots[gun.slot - 1];
    if (!current || current.id === weapon) return { ok: false, message: '已经装备这把武器。' };
    if (a.money < gun.price) return { ok: false, message: '余额不足。' };
    const primary = gun.slot === 1 ? weapon : a.kit.slots[0].id;
    const pistol = gun.slot === 2 ? weapon : a.kit.slots[1].id;
    const kit = loadout(primary, pistol);
    kit.slot = gun.slot - 1;
    a.kit = kit;
    if (gun.slot === 1) a.weapon = weapon;
    a.money -= gun.price;
    a.ready = Math.max(a.ready, this.state.time + 0.25);
    this.signal('buy', a.id, { weapon, money: a.money });
    return { ok: true, weapon, slot: gun.slot, money: a.money };
  }
  // Infection intentionally has no mid-round sale path. A new purchase
  // replaces the slot during warmup, and the next round starts with a fresh
  // preparation window rather than allowing a combat-time refund exploit.
  refund() {
    return { ok: false, message: '生化对抗开战后不能出售或退还武器。' };
  }
  signal = (kind, id, data = {}) => {
    this.events.push({ seq: ++this.serial, kind, id, ...data });
    if (this.events.length > 128) this.events.shift();
  };
  resolve(now, commands) {
    const changes = this.game.step(now, commands);
    if (!commands.length && now === this.state.time && !changes.length) return;
    this.state = this.game.snapshot();
    for (const state of this.state.players) {
      const a = this.actors.get(state.id),
        prior = a.state;
      a.state = state;
      if (prior.life !== state.life) {
        this.reset(a);
        if (prior.status === 'down') this.relocate(a);
      }
      if (!live(a)) {
        a.pending = null;
        a.picking = null;
        a.input = {};
      }
    }
    for (const e of changes) {
      // Nearby defenders need a moment to react when a teammate turns.
      // Keep movement and shield available. No delay on human inputs or later infections.
      if (e.kind === 'origin') {
        const origin = this.actors.get(e.id);
        // Small squads have fewer guns to cover a teammate during the first split.
        if (origin.bot) origin.ready = now + (this.actors.size <= 12 ? 1.6 : 1.1);
      }
      this.signal(e.kind, e.id, { by: e.by, damage: e.damage, head: e.head, weapon: e.weapon });
      if (e.kind === 'hit') {
        const victim = this.actors.get(e.id);
        victim.lastCombat = now;
        const hit = commands.find((c) => c.target === e.id && c.id === e.by && !c.applied);
        if (hit) hit.applied = true;
        if (hit?.impulse && live(victim))
          push(victim, hit.from ?? this.actors.get(e.by).body, hit.impulse, hit.head, now);
      }
    }
  }
  relocate(a) {
    const peers = [...this.actors.values()]
      .filter((q) => q !== a && live(q))
      .map((q) => ({ ...q.body, team: q.spec.team }));
    a.body = createPlayerState(spawnFor(this.map.spawns, peers, a.spec.team));
  }
  step() {
    if (this.state.phase === 'ended') return;
    const now = ++this.frames * dt;
    this.resolve(now, this.links.splice(0));
    const { phase } = this.state;
    if (phase === 'ended') return;
    const fighting = phase !== 'warmup';
    if (fighting) this.drops.step(now, this.signal);
    const alive = [...this.actors.values()].filter(live);
    if (this.frames % 4 === 1) this.defenses?.update(alive, now);
    const commands = [];
    const queue = (a, t, type, extra = {}) =>
      commands.push({
        round: this.round,
        id: a.id,
        life: a.state.life,
        type,
        target: t?.id,
        targetLife: t?.state.life,
        ...extra,
      });
    const foes = (a) => alive.filter((t) => a.spec.team !== t.spec.team);
    for (const a of alive) {
      a.now = now;
      if (a.bot) think(a, foes(a), this.nav, phase, this.drops.boxes);
      else if (this.frames - a.lastInput > 12 || a.state.disconnectedAt !== null) a.input = {};
      if (!a.bot) {
        a.held = a.input;
        // Held fire repeats. A held throw or skill must not consume the next charge.
        a.input = { ...a.input, throw: false, skill: false, ...a.edges };
        a.edges = {};
      }
      const { body: b, input: i, spec } = a;
      const scale = speedScale(a, now);
      stepRole(b, { ...i, speedScale: scale }, spec.jump);
      if (b.outOfWorld || b.y < -8) this.relocate(a);
      if (i.skill && spec.skill && fighting) queue(a, null, spec.skill);
    }
    // Horizontal separation only: never use another player as a step through the ceiling.
    for (let k = 0; k < alive.length; k++)
      for (let j = k + 1; j < alive.length; j++) {
        const a = alive[k].body,
          b = alive[j].body;
        if (a.y >= b.y + b.height || b.y >= a.y + a.height) continue;
        const dx = a.x - b.x,
          dz = a.z - b.z,
          l = Math.hypot(dx, dz);
        if (l > 0.63) continue;
        const bias = (0.64 - l) * 0.5;
        for (const p of [a, b]) {
          const f = p === a ? bias : -bias;
          const x = p.x + f * (l ? dx / l : 1),
            z = p.z + f * (l ? dz / l : 0);
          if (isHullClear({ x, z, y: p.y }, p.height)) {
            p.x = x;
            p.z = z;
          }
        }
      }
    const release = () => {
      for (const a of alive)
        if (a.held) {
          a.input = a.held;
          a.held = null;
        }
    };
    if (!fighting) {
      for (const a of alive) {
        if (!a.bot && a.state.disconnectedAt === null && a.input.slot !== undefined) selectWeapon(a);
      }
      release();
      return;
    }
    // Skills resolve before hit queries. An old-life action cannot survive a transformation.
    if (commands.length) this.resolve(now, commands.splice(0));
    for (const a of alive) {
      if (a.state.disconnectedAt !== null) continue;
      this.drops.pickup(a, this.signal);
      combat(a, foes(a), queue, this.signal, this.utility.simulation, this.poseHistory);
      if (a.spec.claw && a.state.hp < a.state.maxHp && now - a.lastCombat > 4 && this.frames % 6 === 0)
        queue(a, null, 'heal', { amount: Math.hypot(a.body.vx, a.body.vz) > 0.3 ? 10 : 30 });
    }
    release();
    this.utility.step(dt, this.actors, queue);
    if (commands.length) this.resolve(now, commands);
  }
  snapshot() {
    const { phase, winner, time, deadline, morale } = this.state;
    return {
      round: this.round,
      time: fixed(time),
      phase,
      winner,
      remaining: Math.ceil((phase === 'warmup' ? rules.warmup : deadline) - time),
      morale,
      events: this.events.slice(),
      drops: this.drops.boxes,
      // Older clients only unpack the leading three position fields.
      grenades: this.grenades.map((g) => [fixed(g.x),fixed(g.y),fixed(g.z),g.id,fixed(g.vx),fixed(g.vy),fixed(g.vz)]),
      players: Array.from(this.actors.values(), (a) => {
        const { id, state: s, body: b } = a;
        return {
          id,
          bot: a.bot,
          life: s.life,
          role: s.role,
          hp: Math.ceil(s.hp),
          maxHp: s.maxHp,
          status: s.status,
          score: s.score,
          level: s.level,
          down: s.respawnAt ? Math.ceil(s.respawnAt - time) : 0,
          shield: s.shieldUntil > time,
          immune: s.immuneUntil > time,
          x: fixed(b.x),
          y: fixed(b.y),
          z: fixed(b.z),
          yaw: fixed(b.yaw),
          pitch: fixed(b.pitch),
          height: b.height,
          ladder: !!b.ladderId,
          ground: b.grounded,
          moving: Math.hypot(b.vx, b.vz) > 0.35,
          quiet: !!a.input.walk || b.height < 1.6,
          weapon: a.kit?.slots[a.kit.slot].id ?? null,
          ...(a.throwUntil > time ? { throwUntil: fixed(a.throwUntil) } : {}),
          // Publish one end time, never magazine contents or reserve counts.
          ...(a.kit?.reload > time ? {reloadUntil:fixed(a.kit.reload)} : {}),
        };
      }),
    };
  }
  personal(id) {
    const a = this.actors.get(id);
    if (!a) return null;
    const buy = this.buyStatus(a);
    return {
      kit: a.kit,
      money: a.money,
      buyAllowed: buy.buyAllowed,
      buyReason: buy.buyReason,
      refundable: [],
      readyAt: a.ready,
      cooldown: Math.max(0, Math.ceil(a.state.readyAt - this.state.time)),
      pickup: a.picking?.at,
      seq: a.lastSeq,
      move: packMovementState(a.body),
      speedScale: speedScale(a, this.state.time),
    };
  }
}

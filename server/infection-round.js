// Isolated simulation. Only the authoritative game loop may enqueue resolved hits.
// Commands are in server order, in seconds since the round was created.
export const infectionRules = Object.freeze({
  warmup: 15, duration: 180, respawn: 5, grace: 12,
  carrierHp: 2200, alphaHp: 7000, guardianHp: 3600,
  shieldDuration: 4, shieldCooldown: 24, moraleStep: 0.12, moraleLimit: 6,
});

const R = infectionRules;
const isHuman = p => p.role === 'scout' || p.role === 'guardian';
const active = p => p.status === 'alive';
const finaleSize = n => n < 8 ? 0 : n === 8 ? 1 : n < 15 ? 2 : 3;

export function createInfectionRound({ ids, round, seed }) {
  if (!Array.isArray(ids) || ids.length < 4 || ids.length > 16 ||
      new Set(ids).size !== ids.length || !ids.every(id => typeof id === 'string' && id.length)) {
    throw new RangeError('Expected 4–16 unique seat IDs');
  }
  if (!Number.isSafeInteger(round) || round < 1 || !Number.isSafeInteger(seed)) {
    throw new RangeError('Missing round or server seed');
  }
  const seats = new Map(ids.map(id => [id, {
    id, role: 'scout', status: 'alive', hp: 100, maxHp: 100, life: 1, score: 0,
    respawnAt: null, disconnectedAt: null, shieldUntil: 0, readyAt: 0, infections: 0,
  }]));
  const players = [...seats.values()];
  const threshold = finaleSize(players.length);
  const deadline = R.warmup + R.duration;
  let phase = 'warmup', time = 0, winner = null, morale = 0, serial = 0, events = [];
  const emit = (kind, id, by) => events.push({ round, seq: ++serial, time, kind, id, by });
  function change(p, role, hp) {
    Object.assign(p, { role, life: p.life + 1, hp, maxHp: hp, shieldUntil: 0 });
  }
  function start() {
    phase = 'active';
    const pool = players.filter(active);
    let state = seed >>> 0;
    for (let i = 0; i < (players.length >= 12 ? 2 : 1) && pool.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const [p] = pool.splice(Math.floor(state / 4294967296 * pool.length), 1);
      change(p, i ? 'carrier' : 'alpha', i ? R.carrierHp : R.alphaHp);
      emit('origin', p.id);
    }
  }
  function settle() {
    const humans = players.filter(p => isHuman(p) && active(p)).length;
    const infected = players.some(p => !isHuman(p) && p.status !== 'out');
    if (!humans || !infected || time >= deadline) {
      winner = humans ? 'survivors' : infected ? 'infected' : 'draw';
      phase = 'ended';
      emit('result', winner);
    } else if (phase === 'active' && humans <= threshold) {
      phase = 'finale';
      emit('finale');
    }
  }
  function expire(p) {
    Object.assign(p, { hp: 0, status: 'out', respawnAt: null, shieldUntil: 0 });
  }
  function updateTimers() {
    for (const p of players) {
      if (p.status === 'out') continue;
      if (p.disconnectedAt !== null && time >= p.disconnectedAt + R.grace) {
        expire(p);
        emit('left', p.id);
      } else if (p.respawnAt !== null && time >= p.respawnAt) {
        Object.assign(p, { hp: p.maxHp, life: p.life + 1, respawnAt: null, status: 'alive' });
        emit('respawn', p.id);
      }
    }
    if (phase === 'warmup' && time >= R.warmup) start();
  }
  function apply(a) {
    if (a?.round !== round) return;
    const p = seats.get(a.id);
    if (!p || p.status === 'out') return;
    if (a.type === 'disconnect') { p.disconnectedAt ??= time; return; }
    if (a.type === 'reconnect') { p.disconnectedAt = null; return; }
    if (phase === 'warmup' || !active(p) || p.disconnectedAt !== null || p.life !== a.life) return;
    if (a.type === 'transform' && phase === 'finale' && p.role === 'scout') {
      change(p, 'guardian', R.guardianHp);
      emit('transform', p.id);
      return;
    }
    if (a.type === 'shield' && p.role === 'alpha' && time >= p.readyAt) {
      p.shieldUntil = time + R.shieldDuration;
      p.readyAt = time + R.shieldCooldown;
      emit('shield', p.id);
      return;
    }
    const t = seats.get(a.target);
    if (!t || !active(t) || a.targetLife !== t.life || isHuman(t) === isHuman(p)) return;
    if (!isHuman(p)) {
      if (a.type !== 'claw') return;
      if (t.role === 'scout') {
        change(t, 'carrier', R.carrierHp);
        p.score += 2;
        p.infections++;
        morale = Math.min(morale + 1, R.moraleLimit);
        emit('infect', t.id, p.id);
        if (p.role === 'carrier' && p.infections === 2) {
          p.maxHp += 1200;
          p.hp += 1200;
          emit('evolve', p.id);
        }
      } else {
        t.hp = Math.max(0, t.hp - (p.role === 'alpha' ? 1200 : 800));
        if (!t.hp) {
          expire(t);
          p.score += 2;
          emit('eliminate', t.id, p.id);
        }
      }
      return;
    }
    const melee = a.type === 'blade';
    if (!melee && (a.type !== 'shot' || p.role !== 'scout' ||
        !Number.isSafeInteger(a.damage) || a.damage < 1 || a.damage > 1000)) return;
    const damage = melee ? (p.role === 'guardian' ? 2000 : 500) :
      Math.round(a.damage * (1 + morale * R.moraleStep) * (t.shieldUntil > time ? .3 : 1));
    t.hp = Math.max(0, t.hp - damage);
    if (t.hp) return;
    t.shieldUntil = 0;
    p.score += melee ? 3 : 1;
    if (melee) expire(t);
    else { t.status = 'down'; t.respawnAt = time + R.respawn; }
    emit(melee ? 'eliminate' : 'down', t.id, p.id);
  }
  function snapshot() {
    return { round, time, phase, winner, threshold, morale, deadline, seq: serial,
      players: players.map(p => ({ ...p })) };
  }
  function step(now, commands = []) {
    if (!Number.isFinite(now) || now < time || !Array.isArray(commands)) throw new RangeError('Invalid tick');
    if (phase === 'ended') return [];
    events = [];
    // Catch up missed timer boundaries before admitting this tick's hits.
    while (time < now) {
      let next = Math.min(now, deadline);
      if (phase === 'warmup') next = Math.min(next, R.warmup);
      for (const p of players) {
        if (p.status === 'out') continue;
        if (p.respawnAt !== null) next = Math.min(next, p.respawnAt);
        if (p.disconnectedAt !== null) next = Math.min(next, p.disconnectedAt + R.grace);
      }
      time = next;
      updateTimers();
      if (phase !== 'warmup' && (time < now || time >= deadline)) settle();
      if (phase === 'ended') return events;
    }
    for (const cmd of commands) apply(cmd);
    if (phase !== 'warmup') settle();
    return events;
  }
  return { step, snapshot };
}

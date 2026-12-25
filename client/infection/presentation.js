import { getWeapon } from '../../shared/weapons.js';

// Convert one server update to the common HUD, observer and radar shapes.
// Only the local player gets private kit information.
export function infectionFrame({ state, me, kit, waiting, room, teamOf }) {
  const slot = kit?.slots[kit.slot],
    now = state.time;
  const viewer = {
    ...me,
    waiting,
    team: teamOf(me),
    health: me.hp,
    maxHealth: me.maxHp,
    alive: !waiting && me.status === 'alive',
    inventory: kit?.slots.map((s) => s.id) || [],
    weapon: slot?.id || 'knife',
    slot: kit ? kit.slot + 1 : 3,
    ammo: slot?.ammo,
    reserve: slot?.reserve,
    utilityCounts: { hegrenade: kit?.grenades || 0 },
    reloadRemaining: Math.max(0, (kit?.reload || 0) - now),
  };
  const scores = { CT: 0, T: 0 };
  const players = state.players.map((p) => {
    const team = teamOf(p);
    if (p.status !== 'out') scores[team]++;
    return {
      ...p,
      lifeId: p.life,
      team,
      alive: p.status === 'alive',
      crouch: p.height < 1.6,
      spawnProtectionRemaining: p.immune ? 1 : 0,
      name: '#' + p.id,
    };
  });
  return {
    viewer,
    snapshot: {
      room,
      players,
      grenades: (state.grenades || []).map(([x, y, z, id, vx, vy, vz], i) => ({
        id: id ?? 'legacy-' + i,
        weapon: 'hegrenade',
        x,
        y,
        z,
        vx,
        vy,
        vz,
      })),
      mode: 'infection',
      tick: state.tick,
      time: now * 1000,
      round: { phase: state.phase, number: state.round },
      scores,
    },
  };
}

const shield = Object.freeze({ label: '护盾', ariaLabel: '开启护盾', kind: 'skill', required: true });
const transform = Object.freeze({ label: '变身', ariaLabel: '变身守卫', kind: 'skill', required: true });

export function infectionSkill(skill, phase, playable) {
  if (!playable || phase === 'warmup') return null;
  if (skill === 'shield') return shield;
  if (skill === 'transform' && phase === 'finale') return transform;
  return null;
}

export function infectionTouchActions({ kit, weapon, alive, canCycle, warm, action, near }) {
  const slot = { hidden: !kit };
  return {
    buy: { hidden: !alive, disabled: !warm },
    inspect: action || { hidden: !kit },
    utility: { ...slot, label: '雷 ×' + (kit?.grenades || 0), disabled: !kit?.grenades || warm },
    interact: { hidden: !near },
    altFire: { hidden: alive ? weapon !== 'knife' && !(getWeapon(weapon).zoomFovs?.length > 1) : !canCycle },
    reload: { hidden: weapon === 'knife' },
    primary: slot,
    secondary: slot,
    knife: slot,
    bomb: { hidden: true },
    fire: alive && !kit ? { label: '轻击' } : undefined,
  };
}

const utilityEvents = { throw: 'grenade_thrown', bounce: 'grenade_bounce', blast: 'explosion' };
export function infectionUtilityEvent(event) {
  if (!Object.hasOwn(utilityEvents, event.kind) || !event.at) return null;
  const [x, y, z] = event.at;
  return { type: utilityEvents[event.kind], weapon: 'hegrenade', shooterId: event.id, origin: { x, y, z } };
}

// These are delivered in error envelopes but do not end the match.
export function handleInfectionNotice({ code, message }, shop, notice) {
  if (['BUY_REJECTED', 'REFUND_REJECTED', 'BUY_RATE'].includes(code)) {
    shop.result({ ok: false, message });
  } else if (code !== 'AFK_WARNING') return false;
  notice(message);
  return true;
}

// Keep temporary downs and permanent eliminations distinct from native kill stats.
export function infectionConfirmation(e, id) {
  if (e.by !== id || e.id === id || e.id == null) return null;
  const victim = '#' + e.id;
  if (e.kind === 'infect') return { title: '感染成功', victim };
  if (e.kind === 'down') return { title: e.head ? '爆头击倒' : '击倒', victim, headshot: !!e.head };
  if (e.kind === 'eliminate') return { title: '永久淘汰', victim };
  return null;
}

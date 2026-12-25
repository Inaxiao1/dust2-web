import { rewindShotTargets } from '../shot-targets.js';
import { resolveGunfire } from '../gunfire.js';
import { EQUIP_SECONDS, reloadCommitSeconds, loadAmmo } from '../firearm.js';
import { weaponFireInterval } from '../../shared/revolver.js';
import { Vector3 } from 'three';
import { WEAPONS } from '../../shared/weapons.js';
import { infectionPrimary, arsenals, infectionRules, meleeProfiles, supplies, tickRate } from '../../shared/infection.js';
import { GrenadeSimulation } from '../grenades.js';
import { raycastWorldContact, raycastGrenadeWorld } from '../../shared/physics.js';
import { clearLine } from './maps.js';

export const eye = (b) => new Vector3(b.x, b.y + b.height - 0.17, b.z);
export const direction = (b) =>
  new Vector3(-Math.sin(b.yaw) * Math.cos(b.pitch), Math.sin(b.pitch), -Math.cos(b.yaw) * Math.cos(b.pitch));
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export function loadout(key, pistol = 'deagle') {
  key = infectionPrimary(key);
  if (!Object.hasOwn(arsenals, pistol) || WEAPONS[pistol].slot !== 2) pistol = 'deagle';
  const gun = (id) => ({ id, ammo: WEAPONS[id].magazine, reserve: arsenals[id][0] });
  return {
    slots: [gun(key), gun(pistol), { id: 'knife', ammo: 0, reserve: 0 }],
    slot: 0,
    reload: 0,
    power: 0,
    grenades: 1,
  };
}
// The same spread cone, player hit volumes and penetration solver as GameRoom.
// Only infection's damage multipliers, morale and impulse belong to this mode.
export function shotPose(t) {
  return {
    id: t.id,
    lifeId: t.state.life,
    team: t.spec.team,
    alive: t.state.status === 'alive',
    protectionUntil: t.state.immuneUntil,
    x: t.body.x,
    y: t.body.y,
    z: t.body.z,
    crouch: t.body.crouch,
  };
}

function fireGun(a, targets, gun, signal, queue, history) {
  const zoomLevel =
    gun.zoomFovs.length > 1 && a.input.alt ? Math.min(a.input.zoomLevel || 1, gun.zoomFovs.length - 1) : 0;
  const { players, rewindMs } = rewindShotTargets(
    history,
    targets.map(shotPose),
    a.bot ? null : a.input.viewTime,
    a.now * 1000
  );
  const shooter = { id: a.id, team: a.spec.team };
  const results = new Map();
  const { origin, pellets: traces } = resolveGunfire({
    shooter,
    pose: a.body,
    weapon: gun,
    players,
    now: a.now,
    zoomLevel,
    random: a.random,
    headMultiplier: 2.5,
    onHit(victim, damage, hit) {
      const target = targets.find((t) => t.id === victim.id);
      const result = results.get(target) ?? { damage: 0, head: false };
      result.damage += damage;
      result.head ||= hit.headshot;
      results.set(target, result);
    },
  });
  const point = ({ x, y, z }) => ({ x: +x.toFixed(3), y: +y.toFixed(3), z: +z.toFixed(3) });
  const pellets = traces.map((trace) => {
    const pellet = { end: point(trace.end), hitWorld: trace.hitWorld };
    if (trace.segments.length) pellet.segments = trace.segments.map((s) => ({ exit: point(s.exit) }));
    return pellet;
  });
  signal('shot', a.id, {
    weapon: gun.id,
    life: a.state.life,
    shotId: a.input.shotId ?? 0,
    ...(rewindMs ? { rewindMs } : {}),
    origin: point(origin),
    ...(pellets.length === 1 ? pellets[0] : { pellets }),
  });
  for (const [target, { damage, head }] of results)
    queue(a, target, 'shot', {
      weapon: gun.id,
      head,
      damage: Math.min(1000, Math.max(1, Math.round(damage * (a.kit.power > a.now ? 1.35 : 1)))),
      impulse: arsenals[gun.id][1] * (head ? 1.35 : 1),
    });
}

// A magazine commits at the authored ammo event. Switching early cancels
// the remainder of the animation, not a committed magazine's ready time.
function advanceReload(kit, now) {
  if (!kit.reload) return;
  const slot = kit.slots[kit.slot],
    gun = WEAPONS[slot.id];
  const shell = gun.reloadStyle === 'shell';
  if (now >= kit.commitAt && !kit.committed) {
    // Supply boxes grant loose rounds. Preserve the remaining rounds on a tactical reload.
    loadAmmo(gun, slot, { replace: false });
    slot.readyAt = kit.reload;
    kit.committed = true;
  }
  if (now >= kit.reload) {
    kit.reload = 0;
    kit.continueShell = shell && slot.ammo < gun.magazine && slot.reserve > 0;
  }
}

export function withinArc(a, targets, profile) {
  const start = eye(a.body),
    aim = direction(a.body);
  return targets
    .filter((t) => {
      const point = eye(t.body);
      point.y = Math.min(point.y, Math.max(t.body.y + 0.38, start.y - 0.12));
      const v = point.clone().sub(start);
      return (
        v.length() <= profile.reach + t.spec.radius &&
        (v.length() < 0.35 || aim.dot(v.normalize()) >= profile.arc) &&
        clearLine(start, point)
      );
    })
    .sort((x, y) => distance(x.body, a.body) - distance(y.body, a.body))
    .slice(0, profile.targets);
}

export function push(victim, source, force, head, now) {
  const t = victim.body;
  const shield = victim.state.shieldUntil > now;
  const strength = shield ? 0.2 : 1 - victim.spec.resist;
  const unit = new Vector3(t.x - source.x, 0, t.z - source.z).normalize();
  const power = force * strength * (t.grounded ? 4.1 : 1.7);
  t.vx += unit.x * power;
  t.vz += unit.z * power;
  const scale = Math.max(1, Math.hypot(t.vx, t.vz) / 9);
  t.vx /= scale;
  t.vz /= scale;
  victim.slowUntil = Math.max(victim.slowUntil, now + (head ? 0.28 : 0.17) * strength);
  victim.slow = 1 - (head ? 0.56 : 0.37) * strength;
}

// Equipping is also legal during preparation, without advancing any attack.
export function selectWeapon(a) {
  const { input: i, kit, now } = a;
  if (kit && Number.isInteger(i.slot) && kit.slots[i.slot] && i.slot !== kit.slot && !a.pending) {
    kit.reload = 0;
    kit.continueShell = false;
    kit.slot = i.slot;
    a.throwUntil = 0;
    a.triggerWasDown = false;
    a.ready = Math.max(now + EQUIP_SECONDS, a.ready);
  }
}

export function combat(a, targets, queue, signal, utility, history) {
  const { input: i, kit, now } = a;
  const spec = a.spec;
  if (kit) advanceReload(kit, now);
  selectWeapon(a);
  const slot = kit?.slots[kit.slot],
    gun = slot && WEAPONS[slot.id];
  if (!i.fire || i.shotId) a.triggerWasDown = false;
  if (kit?.reload && gun.reloadStyle === 'shell' && i.fire && slot.ammo > 0) kit.reload = 0;
  if (a.pending && now >= a.pending.at) {
    const { profile, heavy } = a.pending;
    a.pending = null;
    for (const t of withinArc(a, targets, profile))
      queue(a, t, spec.claw ? 'claw' : 'blade', { heavy, impulse: 1.3 });
  }
  if (a.ready > now + 1e-8 || kit?.reload || a.pending || a.picking) return;
  if (kit && i.throw && kit.grenades > 0) {
    if (
      utility.throwGrenade(
        { ...a.body, id: a.id, lifeId: a.state.life, team: a.spec.team },
        'hegrenade',
        a.body
      )
    ) {
      kit.grenades--;
      a.ready = a.throwUntil = now + infectionRules.throwRecovery;
    }
    return;
  }
  if (gun && gun.id !== 'knife') {
    if (slot.readyAt > now) return;
    const continueShell = kit.continueShell;
    kit.continueShell = false;
    if (
      (i.reload || !slot.ammo || continueShell) &&
      slot.reserve &&
      slot.ammo < gun.magazine &&
      !(gun.reloadStyle === 'shell' && i.fire && slot.ammo > 0)
    ) {
      kit.reload = now + gun.reloadTime;
      kit.empty = !slot.ammo;
      kit.commitAt = now + reloadCommitSeconds(gun, kit.empty);
      kit.committed = false;
      signal('reload', a.id, { weapon: gun.id });
      return;
    }
    if (!i.fire || slot.ammo <= 0 || (!a.bot && !gun.automatic && a.triggerWasDown)) return;
    // Keep the fraction of the tick left over from the last automatic shot.
    // Never catch up after a pause, a switch or a reload.
    const start = gun.automatic && a.triggerWasDown && now - a.ready < 1 / tickRate ? a.ready : now;
    a.triggerWasDown = true;
    slot.ammo--;
    a.shots++;
    a.lastCombat = now;
    a.ready = start + weaponFireInterval(gun, 'primary');
    fireGun(a, targets, gun, signal, queue, history);
    return;
  }
  if (!i.fire && !i.alt) return;
  const heavy = !!i.alt;
  const profile = meleeProfiles[spec.claw ? 'claw' : 'blade'][+heavy];
  a.pending = { at: now + profile.delay, heavy, profile };
  a.ready = now + profile.period;
  a.lastCombat = now;
  queue(a, null, 'attack');
  signal(heavy ? 'heavy' : 'swing', a.id);
}
// The shared simulation owns flight, contact normals, bounces and the fuse.
// Only the damage policy and the compact event representation are mode-specific.
export function infectionUtility(clock, signal) {
  const blasts = [];
  const simulation = new GrenadeSimulation({
    clock,
    raycastWorld: raycastGrenadeWorld,
    raycastContact: raycastWorldContact,
    onExplosion: (g) => blasts.push(g),
    emit(type, event) {
      const { x, y, z } = event.origin;
      const at = [x, y, z].map((value) => Math.round(value * 100) / 100);
      if (type === 'grenade_thrown') signal('throw', event.shooterId, { at });
      if (type === 'grenade_bounce') signal('bounce', 0, { at });
      if (type === 'explosion') signal('blast', event.ownerId, { at });
    },
  });
  function step(dt, actors, queue) {
    if (!simulation.projectiles.length) return;
    simulation.tick(dt);
    for (const g of blasts) {
      const a = actors.get(g.ownerId);
      if (!a?.kit || a.state.life !== g.ownerLife || a.state.status !== 'alive') continue;
      const pos = new Vector3(g.x, g.y, g.z);
      for (const t of actors.values()) {
        if (t.spec.team === a.spec.team || t.state.status !== 'alive') continue;
        const aim = eye(t.body),
          d = aim.distanceTo(pos);
        if (d < 7 && clearLine(pos, aim))
          queue(a, t, 'shot', { weapon: 'hegrenade', damage: Math.ceil((7 - d) * 128), impulse: 2, from: pos });
      }
    }
    blasts.length = 0;
  }
  return { simulation, step };
}

export class Drops {
  constructor(first, locations, seed) {
    this.next = first + supplies.first;
    this.locations = locations;
    this.seed = seed >>> 0;
    this.boxes = [];
    this.serial = 0;
  }
  step(now, signal) {
    this.boxes = this.boxes.filter((b) => b.expires > now);
    if (now < this.next) return;
    this.next += supplies.interval;
    const start = (this.seed + this.serial * 7) % this.locations.length;
    for (let i = 0; i < 2; i++) {
      const pos = this.locations[(start + i * Math.floor(this.locations.length / 2)) % this.locations.length];
      const type = supplies.types[(this.serial + this.seed) % supplies.types.length];
      this.boxes.push({ id: ++this.serial, type, expires: now + supplies.ttl, x: pos.x, y: pos.y, z: pos.z });
    }
    signal('drop');
  }
  pickup(a, signal) {
    const { kit, body, now } = a;
    const box =
      a.input.use &&
      kit &&
      !a.pending &&
      this.boxes.find(
        (b) => distance(body, b) < supplies.range && clearLine(eye(body), { ...b, y: b.y + 0.45 })
      );
    if (!box) {
      a.picking = null;
      return;
    }
    if (a.picking?.id !== box.id) a.picking = { id: box.id, at: now + supplies.hold };
    if (now < a.picking.at) return;
    this.boxes.splice(this.boxes.indexOf(box), 1);
    a.picking = null;
    if (box.type === 'ammo') for (const s of kit.slots.slice(0, 2)) s.reserve = arsenals[s.id][0];
    else if (box.type === 'grenade') kit.grenades = Math.min(kit.grenades + 1, 3);
    else if (box.type === 'power') kit.power = now + 15;
    else {
      kit.slots[0] = loadout(box.type).slots[0];
      kit.slot = 0;
      kit.reload = 0;
      kit.continueShell = false;
      a.ready = Math.max(a.ready, now + EQUIP_SECONDS);
      a.triggerWasDown = false;
    }
    signal('pickup', a.id, { item: box.type });
  }
}

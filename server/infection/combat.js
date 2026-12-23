import { Vector3, Ray, Box3 } from 'three';
import { WEAPONS } from '../../shared/weapons.js';
import { arsenals, meleeProfiles, supplies } from '../../shared/infection.js';
import { raycastWorld } from '../../shared/physics.js';
import { clearLine } from './maps.js';

export const eye = (b) => new Vector3(b.x, b.y + b.height - 0.17, b.z);
export const direction = (b) =>
  new Vector3(-Math.sin(b.yaw) * Math.cos(b.pitch), Math.sin(b.pitch), -Math.cos(b.yaw) * Math.cos(b.pitch));
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export function loadout(key) {
  if (!Object.hasOwn(arsenals, key) || key === 'deagle') key = 'ak47';
  const gun = (id) => ({ id, ammo: WEAPONS[id].magazine, reserve: arsenals[id][0] });
  return {
    slots: [gun(key), gun('deagle'), { id: 'knife', ammo: 0, reserve: 0 }],
    slot: 0,
    reload: 0,
    power: 0,
    grenades: 1,
  };
}
function shotTargets(a, targets, gun, precision) {
  const b = a.body,
    origin = eye(b),
    forward = direction(b),
    ray = new Ray(origin, forward.clone());
  const targetBox = new Box3(),
    point = new Vector3(),
    results = new Map();
  const spread = precision
    ? 0
    : gun.pellets > 1
      ? 0.073
      : gun.id === 'awp'
        ? 0.001
        : b.crouch
          ? 0.003
          : 0.008;
  for (let i = 0; i < gun.pellets; i++) {
    const angle = i * 2.4 + a.shots * 1.7,
      radius = i === 0 && gun.pellets > 1 ? 0 : spread * Math.sqrt((i + 1) / gun.pellets);
    ray.direction.copy(forward);
    ray.direction.x += Math.cos(angle) * radius;
    ray.direction.y += Math.sin(angle) * radius;
    ray.direction.z -= Math.sin(b.yaw) * Math.cos(angle) * radius;
    ray.direction.normalize();
    let best = raycastWorld(origin, ray.direction, gun.range) ?? gun.range,
      victim,
      part;
    for (const t of targets) {
      const { x, y, z, height: h } = t.body,
        r = t.spec.radius;
      targetBox.min.set(x - r, y, z - r);
      targetBox.max.set(x + r, y + h, z + r);
      if (!ray.intersectBox(targetBox, point)) continue;
      const d = point.distanceTo(origin);
      if (d >= best) continue;
      best = d;
      victim = t;
      const u = (point.y - y) / h;
      part = u > 0.82 ? 2.5 : u < 0.38 ? 0.8 : u < 0.58 ? 1.1 : 1;
    }
    if (!victim) continue;
    const hit = results.get(victim) ?? { target: victim, damage: 0, head: false };
    hit.damage += gun.damage * part * gun.rangeModifier ** (best / 12.7);
    hit.head ||= part === 2.5;
    results.set(victim, hit);
  }
  return [...results.values()].map((hit) => ({
    ...hit,
    damage: Math.min(1000, Math.max(1, Math.round(hit.damage * (a.kit.power > a.now ? 1.35 : 1)))),
    impulse: arsenals[gun.id][1] * (hit.head ? 1.35 : 1),
  }));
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

export function combat(a, targets, queue, signal, grenades) {
  const { input: i, kit, now } = a;
  const spec = a.spec;
  if (kit && Number.isInteger(i.slot) && kit.slots[i.slot] && i.slot !== kit.slot && !a.pending) {
    kit.reload = 0;
    kit.slot = i.slot;
    a.ready = Math.max(now + 0.22, a.ready);
  }
  const slot = kit?.slots[kit.slot],
    gun = slot && WEAPONS[slot.id];
  if (kit?.reload && now >= kit.reload) {
    const fill = Math.min(slot.reserve, gun.magazine - slot.ammo);
    slot.reserve -= fill;
    slot.ammo += fill;
    kit.reload = 0;
  }
  if (a.pending && now >= a.pending.at) {
    const { profile, heavy } = a.pending;
    a.pending = null;
    for (const t of withinArc(a, targets, profile))
      queue(a, t, spec.claw ? 'claw' : 'blade', { heavy, impulse: 1.3 });
  }
  if (a.ready > now || kit?.reload || a.pending || a.picking) return;
  if (kit && i.throw && kit.grenades > 0) {
    kit.grenades--;
    a.ready = now + 0.7;
    const pos = eye(a.body),
      vel = direction(a.body).multiplyScalar(14);
    vel.y += 3;
    grenades.push({ pos, vel, by: a.id, life: a.state.life, at: now + 1.45 });
    signal('throw', a.id);
    return;
  }
  if (gun && gun.id !== 'knife') {
    if ((i.reload || !slot.ammo) && slot.reserve && slot.ammo < gun.magazine) {
      kit.reload = now + gun.reloadTime;
      signal('reload', a.id);
      return;
    }
    if (!i.fire || slot.ammo <= 0) return;
    slot.ammo--;
    a.shots++;
    a.lastCombat = now;
    a.ready = now + gun.fireInterval;
    signal('shot', a.id);
    for (const { target, ...hit } of shotTargets(a, targets, gun, i.alt && gun.id === 'awp'))
      queue(a, target, 'shot', hit);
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
export function fly(grenades, actors, dt, now, queue, signal) {
  for (let k = grenades.length - 1; k >= 0; k--) {
    const g = grenades[k],
      { pos, vel } = g;
    vel.y -= 15 * dt;
    const dir = vel.clone().normalize(),
      len = vel.length() * dt;
    const stop = raycastWorld(pos, dir, len + 0.04);
    if (stop !== null) {
      pos.addScaledVector(dir, Math.max(0, stop - 0.04));
      vel.multiplyScalar(-0.21);
    } else pos.addScaledVector(vel, dt);
    if (now < g.at) continue;
    grenades.splice(k, 1);
    signal('blast', g.by, { at: pos.toArray() });
    const a = actors.get(g.by);
    if (!a?.kit || a.state.life !== g.life || a.state.status !== 'alive') continue;
    for (const t of actors.values()) {
      if (t.spec.team === a.spec.team || t.state.status !== 'alive') continue;
      const aim = eye(t.body),
        d = aim.distanceTo(pos);
      if (d < 7 && clearLine(pos, aim))
        queue(a, t, 'shot', { damage: Math.ceil((7 - d) * 128), impulse: 2, from: pos });
    }
  }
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
    }
    signal('pickup', a.id, { item: box.type });
  }
}

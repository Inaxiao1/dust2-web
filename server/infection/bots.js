import { distance, eye } from './combat.js';
import { clearLine } from './maps.js';
import { follow, steer } from './bot-navigation.js';
export { navigation } from './bot-navigation.js';

// No assignment, temporary danger or random state is shared between rooms.
export function defenses(nav, seed) {
  if (!nav?.posts.length) return null;
  const blocked = new Map();
  let state = seed >>> 0;
  const roll = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  function choose(a, all, now, avoid) {
    const start = nav.nearest(a.body);
    const used = new Set(all.map((t) => t.order?.slot));
    // Prefer an escape that does not run straight through the attacker.
    const danger = avoid ? all.filter((t) => t.spec.claw && distance(t.body, a.body) < 7) : [];
    let best,
      score = Infinity;
    for (const post of nav.posts) {
      if (post === avoid || blocked.get(post) > now || a.failed?.get(post) > now) continue;
      const load = post.slots.filter((s) => used.has(s)).length;
      const jitter = roll() * 20;
      for (const slot of post.slots) {
        if (used.has(slot)) continue;
        // In small rooms pair up before opening another isolated position.
        const support = all.length <= 12 && load === 1 ? 26 : 0;
        const exposed = danger.some(({ body }) =>
          (body.x - a.body.x) * (slot.x - a.body.x) + (body.z - a.body.z) * (slot.z - a.body.z) > 0
        );
        const cost = (exposed ? 24 : 0) + nav.dist(start, slot) + load * 12 + jitter + roll() * 4 - support;
        if (cost < score) {
          best = { post, slot };
          score = cost;
        }
      }
    }
    a.order = best;
    a.route = null;
    a.retryAt = now + (best ? 0 : 1);
  }
  function update(alive, now) {
    const enemies = alive.filter((a) => a.spec.claw);
    for (const post of nav.posts) {
      if (
        enemies.some((t) =>
          post.slots.some(
            (s) =>
              Math.abs(s.y - t.body.y) < 1.65 &&
              distance(s, t.body) < 3.6 &&
              clearLine(eye(t.body), { ...s, y: s.y + 1.2 })
          )
        )
      )
        blocked.set(post, now + 9);
    }
    for (const a of alive) {
      if (!a.bot || !a.kit) continue;
      const old = a.order?.post;
      if (old && blocked.get(old) > now) {
        a.retreatUntil = now + 4;
        choose(a, alive, now, old);
      } else if (!old && !(a.retryAt > now)) choose(a, alive, now);
    }
  }
  return { update, blocked };
}
function hold(a, nav, seen) {
  const {
    body: b,
    input: i,
    now,
    order: { post, slot },
  } = a;
  const near = distance(b, slot) < 0.76;
  if (near && b.grounded) {
    a.route = null;
    if (!seen) {
      i.yaw = Math.atan2(b.x - post.watch.x, b.z - post.watch.z);
      i.pitch = Math.atan2(post.watch.y - b.y - 0.4, Math.hypot(b.x - post.watch.x, b.z - post.watch.z));
      const primary = a.kit.slots[0];
      i.reload = primary.ammo < 9 && primary.reserve > 0;
    }
    return;
  }
  if (!follow(a, nav, slot, !!seen)) {
    (a.failed ??= new Map()).set(post, now + 6);
    a.order = null;
    a.retryAt = now;
  }
}

export function think(a, targets, nav, phase, drops) {
  const b = a.body,
    now = a.now;
  if (now < a.thinkAt) return;
  a.thinkAt = now + 0.125;
  const scout = !!a.kit,
    guard = a.spec.base === 'guardian';
  const available = targets.map((t) => ({ t, d: distance(b, t.body) })).sort((x, y) => x.d - y.d);
  const visible = ({ t }) => clearLine(eye(b), eye(t.body));
  let seen = available.find(visible);
  let atk = seen || available[0];
  if (!scout && atk) {
    // Finish a pursuit instead of swapping targets every time a pillar occludes one.
    const current = available.find((x) => x.t.id === a.focus);
    if (!seen || seen.d > 3) {
      if (current && now < a.focusUntil && (!seen || current.d <= seen.d + 4)) atk = current;
      else if (seen && seen.d < 8) atk = seen;
      else if (!seen || available[0].d + 5 < seen.d) atk = available[0];
    }
    if (atk.t.id !== a.focus || now >= a.focusUntil) {
      a.focus = atk.t.id;
      a.focusUntil = now + 3.5;
    }
    if (seen !== atk) seen = visible(atk) ? atk : undefined;
  }
  const i = (a.input = { yaw: b.yaw, pitch: 0, skill: phase === 'finale' && scout });
  const sway = Math.sin(now * 2.8 + Number(a.id) * 5);
  if (seen) {
    const dx = seen.t.body.x - b.x,
      dz = seen.t.body.z - b.z;
    i.yaw = Math.atan2(-dx, -dz) + (scout ? (a.aimSway ?? 0.047) * sway : 0);
    i.pitch = Math.atan2(eye(seen.t.body).y - eye(b).y - 0.45, Math.max(0.1, Math.hypot(dx, dz)));
  }
  if (scout) {
    const ammo = a.kit.slots;
    i.slot = ammo[0].ammo + ammo[0].reserve ? 0 : ammo[1].ammo + ammo[1].reserve ? 1 : 2;
    i.fire = !!seen && seen.d < 32 && ((now + Number(a.id)) % 2.4 < 1.55 || seen.d < 5);
    const box =
      phase !== 'warmup' &&
      now >= (a.retreatUntil || 0) &&
      (!seen || seen.d > 8) &&
      drops.find(
        (x) => distance(x, b) < 4 && Math.abs(x.y - b.y) < 0.6 && clearLine(eye(b), { ...x, y: x.y + 0.45 })
      );
    if (box) {
      i.use = distance(b, box) < 1.65;
      if (!i.use) steer(b, i, box);
      return;
    }
    if (a.order) {
      hold(a, nav, seen);
      return;
    }
  }
  if (!atk) return;
  const { d, t } = atk;
  const close = d < (guard ? 2.72 : 2.06);
  if (!scout) {
    i.skill = a.spec.skill === 'shield' && !!seen && d < 13;
    i.fire = !!seen && close;
    i.alt = i.fire && guard && t.state.hp > a.spec.blade[0];
  }
  const waypoint = a.route?.points[a.route.index];
  // Do not drop a jump or crawl midway just because a target came into view.
  const crossing = waypoint && (waypoint.kind || waypoint.jump || !b.grounded);
  const needsRoute = !scout && !close &&
    (crossing || Math.abs(t.body.y - b.y) > 0.38 || nav?.acrossGap?.(b, t.body));
  if (nav && (!seen || b.ladderId || needsRoute)) {
    const slot = t.order?.slot;
    const goal = slot && distance(slot, t.body) < 1 ? slot : t.body;
    if (!follow(a, nav, goal, !!seen && close)) a.focusUntil = 0;
    return;
  }
  a.route = null;
  if (!seen) i.yaw = Math.atan2(b.x - t.body.x, b.z - t.body.z);
  i.forward = !seen || d > (scout ? 15 : 1.3) ? 1 : scout && d < 6 ? -1 : 0;
  if (scout) i.right = seen && d < 13 ? sway * 0.55 : 0;
  else if (guard && seen) i.forward = d < 1.95 ? -1 : d < 2.45 ? 0 : 1;
  if (!close && b.grounded && i.forward > 0 && Math.hypot(b.vx, b.vz) < 0.6 && now > a.nextHop) {
    i.jump = true;
    a.nextHop = now + 1.3;
  }
}

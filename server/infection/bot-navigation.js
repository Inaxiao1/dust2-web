import { isHullClear, raycastWorldSurfaces, STEP_HEIGHT, GRAVITY, JUMP_SPEED } from '../../shared/physics.js';
import { MinHeap } from '../../shared/min-heap.js';
import { distance } from './combat.js';
import { clearLine } from './maps.js';

const point = ([x, y, z]) => ({ x, y, z });
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const step = 0.8;
// Leave a small margin for discrete steps at 30 Hz. Includes the trench lip (1.375 m).
const climbLimit = JUMP_SPEED ** 2 / (2 * GRAVITY) - 0.04;
const at = (p, y) => ({ x: p.x, y, z: p.z });

// Shared static graph. Only actor-local path cursors change during play.
export function navigation(map) {
  const nodes = [],
    columns = new Map();
  const key = (i, j) => i * 10000 + j;
  const raw = map.defense ?? { posts: [], passages: [] };
  const samples = [
    ...map.spawns,
    ...raw.posts.flatMap((post) => post.slots.map(point)),
    ...raw.passages.flatMap((p) => p.points.map(point)),
  ];
  const bounds = (k) => samples.map((p) => p[k]);
  const [xmin, xmax, zmin, zmax] = ['x', 'z'].flatMap((k) => [
    Math.floor((Math.min(...bounds(k)) - 9) / step),
    Math.ceil((Math.max(...bounds(k)) + 9) / step),
  ]);
  for (let i = xmin; i <= xmax; i++)
    for (let j = zmin; j <= zmax; j++) {
      const x = i * step,
        z = j * step,
        column = [];
      for (const hit of raycastWorldSurfaces({ x, y: 14, z }, { x: 0, y: -1, z: 0 }, 20)) {
        const y = hit.point.y + 0.035;
        if (hit.normal.y < 0.6 || !isHullClear({ x, y, z })) continue;
        const node = { x, y, z, i, j, index: nodes.length, edges: [], incoming: [] };
        column.push(node);
        nodes.push(node);
      }
      if (column.length) columns.set(key(i, j), column);
    }
  function connect(a, b, points, cost) {
    const e = { a, b, points, cost };
    a.edges.push(e);
    b.incoming.push(e);
  }
  function link(a, b) {
    const dy = b.y - a.y;
    if (dy > climbLimit || dy < -5.6) return;
    const y = Math.max(a.y, b.y);
    if (!clearLine(at(a, y + 0.56), at(b, y + 0.56)) || !clearLine(at(a, y + 1.55), at(b, y + 1.55))) return;
    if (!isHullClear({ x: (a.x + b.x) * 0.5, z: (a.z + b.z) * 0.5, y })) return;
    connect(a, b, null, distance(a, b) + (dy > STEP_HEIGHT ? 3 : dy < -0.6 ? 0.7 : 0));
  }
  for (const a of nodes) {
    for (const [dx, dz] of [
      [1, 0],
      [0, 1],
      [1, 1],
      [-1, 1],
    ]) {
      for (const b of columns.get(key(a.i + dx, a.j + dz)) || []) {
        link(a, b);
        link(b, a);
      }
    }
  }
  function nearest(p) {
    let best,
      d = 2.2;
    const x = Math.round(p.x / step),
      z = Math.round(p.z / step);
    for (let i = x - 2; i <= x + 2; i++)
      for (let j = z - 2; j <= z + 2; j++) {
        for (const n of columns.get(key(i, j)) || []) {
          const score = distance(p, n) + Math.abs(n.y - p.y) * 0.35;
          if (score >= d) continue;
          const y = Math.max(p.y, n.y) + 0.72;
          if (!clearLine(at(n, y), at(p, y))) continue;
          d = score;
          best = n;
        }
      }
    return best;
  }
  const passages = [
    ...raw.passages,
    ...map.ladders.map(({ bottom: [x, y, z], normal: [nx, nz], exits }) => ({
      kind: 'ladder',
      points: [[x + nx * 1.05, y, z + nz * 1.05], exits[0]],
    })),
  ];
  const landings = [];
  for (const { kind, points, both } of passages) {
    const route = points.map((v, index) => ({ ...point(v), kind, jump: kind === 'hop' && index > 0 }));
    const a = nearest(route[0]),
      b = nearest(route.at(-1));
    if (!a || !b || a === b) continue;
    if (kind === 'hop' && route[0].y === route.at(-1).y) landings.push(route.at(-1));
    const cost = distance(a, b) * (kind === 'stairs' ? 1 : 1.8);
    connect(a, b, route, cost);
    if (both) connect(b, a, [...route].reverse(), cost);
  }
  // One reverse shortest-path tree per firing position, reused across rounds/rooms.
  function field(end) {
    const cost = new Float64Array(nodes.length).fill(Infinity),
      next = new Array(nodes.length);
    const heap = new MinHeap();
    cost[end.index] = 0;
    heap.push({ node: end, cost: 0 });
    while (heap.size) {
      const { node, cost: d } = heap.pop();
      if (d > cost[node.index]) continue;
      for (const e of node.incoming) {
        const k = e.a.index;
        if (d + e.cost >= cost[k]) continue;
        cost[k] = d + e.cost;
        next[k] = e;
        heap.push({ node: e.a, cost: cost[k] });
      }
    }
    return { next, cost };
  }
  const posts = raw.posts.map((p) => ({
    id: p.id,
    watch: point(p.watch),
    slots: p.slots.map((v) => ({ ...point(v), fixed: true })),
  }));
  const fields = new Map();
  for (const post of posts)
    for (const slot of post.slots) {
      const end = nearest(slot);
      if (!end || !isHullClear(at(slot, slot.y + 0.035)))
        throw Error('Invalid defensive position ' + post.id + ' ' + JSON.stringify(slot));
      fields.set(slot, field(end));
    }
  const dist = (start, slot) => (start ? (fields.get(slot)?.cost[start.index] ?? Infinity) : Infinity);
  // Chasing moving targets uses a bounded breadth-first search with reusable scratch space.
  const previous = new Array(nodes.length),
    queue = new Int32Array(nodes.length);
  function chase(start, end) {
    previous.fill(null);
    let tail = 1;
    queue[0] = start.index;
    previous[start.index] = true;
    let best = start,
      d = distance(start, end);
    for (let i = 0; i < tail && best !== end; i++) {
      const n = nodes[queue[i]];
      for (const edge of n.edges) {
        const b = edge.b;
        if (previous[b.index]) continue;
        previous[b.index] = edge;
        queue[tail++] = b.index;
        const cost = distance(b, end);
        if (cost < d) {
          d = cost;
          best = b;
        }
      }
    }
    const edges = [];
    while (best !== start) {
      const e = previous[best.index];
      edges.push(e);
      best = e.a;
    }
    return edges.reverse();
  }
  function path(from, to) {
    const start = nearest(from),
      end = nearest(to);
    if (!start || !end) return [to];
    const tree = fields.get(to);
    let edges = [];
    if (tree && Number.isFinite(tree.cost[start.index])) {
      for (let e = tree.next[start.index]; e; e = tree.next[e.b.index]) edges.push(e);
    } else edges = chase(start, end);
    const points = [];
    for (const e of edges) {
      if (e.points) points.push(...e.points);
      else points.push({ x: e.b.x, y: e.b.y, z: e.b.z, jump: e.b.y - e.a.y > STEP_HEIGHT });
    }
    points.push(to);
    return points;
  }
  // Reuse the walkable columns as a compact, height-shaded minimap.
  const rows = [];
  for (let j = zmin; j <= zmax; j++) {
    let row = '';
    for (let i = xmin; i <= xmax; i++) {
      const top = columns.get(key(i, j))?.[0];
      row += top ? String(Math.max(1, Math.min(9, Math.round(top.y) + 3))) : '0';
    }
    rows.push(row);
  }
  const radar = { step, left: (xmin - 0.5) * step, top: (zmin - 0.5) * step, rows };
  // Line of sight alone does not imply a walkable floor between two platforms.
  function acrossGap(from, to) {
    return landings.some((pad) => Math.abs(to.y - pad.y) < 0.4 && flat(to, pad) < 2.3 && flat(from, pad) > 2.3);
  }
  return { path, nearest, dist, posts, radar, acrossGap };
}

export function steer(body, input, goal, speed = 1) {
  const dx = goal.x - body.x,
    dz = goal.z - body.z,
    d = Math.hypot(dx, dz) || 1;
  const s = Math.sin(input.yaw),
    c = Math.cos(input.yaw);
  input.forward = ((-dx * s - dz * c) * speed) / d;
  input.right = ((dx * c - dz * s) * speed) / d;
}

// Movement and aim are independent, so a retreating bot can cover its escape.
export function follow(a, nav, goal, aiming = false) {
  const { body: b, input: i, now } = a;
  let r = a.route;
  if (!r || r.goal !== goal || (!r.fixed && now >= r.replan && b.grounded && !r.points[r.index]?.kind)) {
    r = a.route = {
      goal,
      points: nav.path(b, goal),
      index: 0,
      replan: now + 1,
      fixed: !!goal.fixed,
      last: now,
      best: Infinity,
    };
  }
  let next = r.points[r.index];
  while (r.index < r.points.length - 1) {
    if (next.kind === 'hop' && (!b.grounded || Math.abs(b.y - next.y) > 0.2)) break;
    const near = next.kind === 'hop' ? 0.26 : next.kind === 'crawl' ? 0.18 : next.kind ? 0.36 : 0.55;
    if (flat(b, next) > near || Math.abs(b.y - next.y) > 0.62 || b.ladderId) break;
    r.index++;
    next = r.points[r.index];
    r.last = now;
    r.best = Infinity;
  }
  const d = distance(b, next);
  if (d < r.best - 0.09) {
    r.last = now;
    r.best = d;
  }
  if (now - r.last > 1.7) {
    a.route = null;
    return false;
  }
  if (next.kind === 'hop' && next.jump) {
    const start = r.points[r.index - 1];
    const gap = next.y === start.y;
    if (gap && b.grounded && flat(b, start) < 0.55 && Math.abs(b.y - start.y) < 0.2) {
      if (now < a.nextHop) return true;
      steer(b, i, next);
      return true;
    }
    if (b.grounded && Math.abs(b.y - start.y) < 0.2 && (gap || next.y > b.y + 0.4)) {
      if (now < a.nextHop || (!gap && Math.hypot(b.vx, b.vz) > 1.2)) return true;
      i.jump = true;
      a.nextHop = now + 0.82;
    }
    steer(b, i, next, Math.min(1, flat(b, next) * 1.6));
    return true;
  }
  const climb = b.ladderId || next.kind === 'ladder';
  const crawl = next.kind === 'crawl' || (b.crouch && !isHullClear(at(b, b.y + 0.03)));
  i.crouch = !!crawl;
  if (!aiming || climb) {
    if (climb) i.fire = false;
    i.yaw = Math.atan2(b.x - next.x, b.z - next.z);
    i.pitch = climb ? 0.2 : 0;
  }
  if (b.ladderId) {
    i.forward = 1;
    i.right = 0;
    i.fire = false;
  } else {
    steer(b, i, next, Math.min(1, flat(b, next) * (crawl ? 3 : 1.6)));
    if (
      !crawl &&
      !climb &&
      b.grounded &&
      now >= a.nextHop &&
      (next.jump || (next.y > b.y + 0.46 && next.kind !== 'stairs') || now - r.last > 0.7)
    ) {
      // Cancel lateral momentum before a tight box jump. Air steering alone cannot
      // counter a full-speed turn within the width of the landing.
      const sideways =
        Math.abs((next.z - b.z) * b.vx - (next.x - b.x) * b.vz) / Math.max(0.01, flat(b, next));
      if (next.jump && sideways > 1.5) {
        i.forward = 0;
        i.right = 0;
      } else {
        i.jump = true;
        a.nextHop = now + 0.82;
      }
    }
  }
  return true;
}

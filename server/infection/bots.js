import { isHullClear, raycastWorldSurfaces } from '../../shared/physics.js';
import { distance, eye } from './combat.js';
import { clearLine } from './maps.js';

// Static, multi-floor navigation shared by all rooms on the same map.
export function navigation(map) {
  const nodes = [],
    columns = new Map(),
    step = 1.35;
  const bounds = (key) => map.spawns.map((p) => p[key]);
  const [xmin, xmax, zmin, zmax] = ['x', 'z'].flatMap((k) => [
    Math.min(...bounds(k)) - 6,
    Math.max(...bounds(k)) + 6,
  ]);
  const key = (x, z) => x * 10000 + z;
  for (let i = Math.floor(xmin / step); i <= xmax / step; i++)
    for (let j = Math.floor(zmin / step); j <= zmax / step; j++) {
      const x = i * step,
        z = j * step;
      const column = [];
      for (const hit of raycastWorldSurfaces({ x, y: 14, z }, { x: 0, y: -1, z: 0 }, 20)) {
        const y = hit.point.y + 0.035;
        if (hit.normal.y < 0.6 || !isHullClear({ x, y, z })) continue;
        const node = { x, y, z, i, j, index: nodes.length, edges: [] };
        column.push(node);
        nodes.push(node);
      }
      if (column.length) columns.set(key(i, j), column);
    }
  for (const a of nodes)
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ]) {
      for (const b of columns.get(key(a.i + dx, a.j + dz)) || []) {
        if (b.y - a.y > 1.58 || a.y - b.y > 5) continue;
        const y = Math.max(a.y, b.y) + 0.7;
        if (clearLine({ ...a, y }, { ...b, y })) a.edges.push(b.index);
      }
    }
  function nearest(p) {
    let best,
      dist = 3;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        for (const n of columns.get(key(Math.round(p.x / step) + i, Math.round(p.z / step) + j)) || []) {
          const d = distance(n, p);
          if (d < dist) {
            best = n;
            dist = d;
          }
        }
      }
    return best;
  }
  const path = new Int32Array(nodes.length),
    queue = new Int32Array(nodes.length);
  return (from, to) => {
    const start = nearest(from),
      end = nearest(to);
    if (!start || !end || start === end) return to;
    path.fill(-1);
    let tail = 1;
    queue[0] = path[start.index] = start.index;
    let best = start,
      d = distance(start, end);
    for (let i = 0; i < tail && best !== end; i++) {
      const a = nodes[queue[i]];
      for (const j of a.edges) {
        if (path[j] >= 0) continue;
        path[j] = a.index;
        queue[tail++] = j;
        const cost = distance(nodes[j], end);
        if (cost < d) {
          d = cost;
          best = nodes[j];
        }
      }
    }
    if (best === start) return to;
    while (path[best.index] !== start.index) best = nodes[path[best.index]];
    return best;
  };
}

export function think(a, targets, nav, phase, drops) {
  const b = a.body,
    now = a.now;
  if (now < a.thinkAt) return;
  a.thinkAt = now + 0.125;
  const scout = !!a.kit;
  const available = targets.map((t) => ({ t, d: distance(b, t.body) })).sort((x, y) => x.d - y.d);
  const seen = available.find(({ t }) => clearLine(eye(b), eye(t.body)));
  const atk = seen || available[0];
  const i = (a.input = { yaw: b.yaw, pitch: 0, skill: phase === 'finale' && scout });
  if (!atk) return;
  const { d, t } = atk;
  const guard = a.spec.base === 'guardian';
  const close = d < (guard ? 2.72 : 2.06);
  const box = scout && d > 6 && drops.find((x) => distance(x, b) < 4);
  const seeking = box || t.body;
  const via = nav && (!seen || box || (!scout && Math.abs(t.body.y - b.y) > 1.2)) ? nav(b, seeking) : seeking;
  const dx = via.x - b.x,
    dz = via.z - b.z;
  const sway = Math.sin(now * 2.8 + Number(a.id) * 5);
  i.yaw = Math.atan2(-dx, -dz) + (scout && seen && !box ? 0.047 * sway : 0);
  i.pitch = Math.atan2(eye(t.body).y - eye(b).y - 0.45, Math.max(0.1, Math.hypot(dx, dz)));
  i.jump = b.grounded && (via.y > b.y + 0.45 || (!close && Math.hypot(b.vx, b.vz) < 0.6 && now > a.nextHop));
  if (i.jump) a.nextHop = now + 1.3;
  if (box) {
    i.use = distance(b, box) < 1.65;
    i.forward = i.use ? 0 : 1;
    return;
  }
  i.forward = !seen || d > (scout ? 15 : 1.3) ? 1 : scout && d < 6 ? -1 : 0;
  if (scout) {
    const ammo = a.kit.slots;
    i.slot = ammo[0].ammo + ammo[0].reserve ? 0 : ammo[1].ammo + ammo[1].reserve ? 1 : 2;
    i.fire = !!seen && d < 32 && ((now + Number(a.id)) % 2.4 < 1.55 || close);
    i.right = seen && d < 13 ? sway * 0.55 : 0;
  } else {
    i.skill = a.spec.skill === 'shield' && !!seen && d < 13;
    i.fire = !!seen && close;
    if (guard && seen) {
      // Lead a heavy swing against a closing pack and keep the blade's range advantage.
      i.alt = i.fire && t.state.hp > a.spec.blade[0];
      i.forward = d < 1.95 ? -1 : d < 2.45 ? 0 : 1;
    }
  }
}

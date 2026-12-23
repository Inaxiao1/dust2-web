function sphereHit(origin, dir, center, radius) {
  const ox = origin.x - center.x, oy = origin.y - center.y, oz = origin.z - center.z;
  const b = ox * dir.x + oy * dir.y + oz * dir.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const discriminant = b * b - c;
  if (discriminant < 0) return null;
  const d = -b - Math.sqrt(discriminant);
  return d >= 0 ? d : (-b + Math.sqrt(discriminant) >= 0 ? 0 : null);
}

function boxHit(origin, dir, lo, hi) {
  let near = 0, far = Infinity;
  for (const axis of ['x', 'y', 'z']) {
    if (Math.abs(dir[axis]) < 1e-8) { if (origin[axis] < lo[axis] || origin[axis] > hi[axis]) return null; continue; }
    let a = (lo[axis] - origin[axis]) / dir[axis], b = (hi[axis] - origin[axis]) / dir[axis];
    if (a > b) [a, b] = [b, a];
    near = Math.max(near, a); far = Math.min(far, b);
    if (near > far) return null;
  }
  return far >= 0 ? near : null;
}

export function rayHitPlayer(origin, direction, player, maxDistance = Infinity) {
  const height = player.crouch ? 1.1 : 1.8;
  const head = sphereHit(origin, direction, { x: player.x, y: player.y + height - 0.18, z: player.z }, 0.22);
  const body = boxHit(origin, direction, { x: player.x - 0.28, y: player.y + 0.08, z: player.z - 0.28 }, { x: player.x + 0.28, y: player.y + height - 0.39, z: player.z + 0.28 });
  if (head !== null && head <= maxDistance && (body === null || head <= body)) return { distance: head, headshot: true };
  return body !== null && body <= maxDistance ? { distance: body, headshot: false } : null;
}

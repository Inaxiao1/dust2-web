import { accuracyForShot, eyePosition, sampleShotDirection } from '../shared/aim.js';
import { raycastWorld, raycastWorldHit } from '../shared/physics.js';
import { rayHitPlayer } from './player-hit.js';
import { bulletDamage } from './firearm.js';
import { traceBullet as penetrationTrace } from './bullet-penetration.js';

function directTrace(origin, dir, weapon, shooter, players, now) {
  const wall = raycastWorld(origin, dir, weapon.range);
  let nearest = wall === null ? weapon.range : Math.min(weapon.range, wall),
    victim,
    headshot = false;
  for (const other of players) {
    if (!other.alive || other.id === shooter.id || other.team === shooter.team || now < other.protectionUntil)
      continue;
    const hit = rayHitPlayer(origin, dir, other, nearest);
    if (hit && hit.distance < nearest) {
      nearest = hit.distance;
      victim = other;
      headshot = hit.headshot;
    }
  }
  return {
    end: { x: origin.x + dir.x * nearest, y: origin.y + dir.y * nearest, z: origin.z + dir.z * nearest },
    hitWorld: !victim && wall !== null && wall <= weapon.range,
    hits: victim ? [{ playerId: victim.id, distance: nearest, headshot, damageScale: 1 }] : [],
  };
}

// Sample and validate once per pellet. The mode accumulates damage without
// killing or mutating a target until every pellet has been traced.
export function resolveGunfire({
  shooter,
  pose = shooter,
  aim = pose,
  weapon,
  players,
  now,
  zoomLevel = 0,
  burstMode,
  fireMode,
  random,
  traceBullet = penetrationTrace,
  findVictim,
  onBreakable,
  headMultiplier,
  onHit,
}) {
  const accuracy = accuracyForShot(weapon, pose, zoomLevel, burstMode, fireMode);
  const origin = eyePosition(pose),
    pellets = [];
  for (let i = 0; i < (weapon.pellets || 1); i++) {
    const direction = sampleShotDirection(aim.yaw, aim.pitch, accuracy, random);
    const wall = onBreakable && raycastWorldHit(origin, direction, weapon.range);
    let trace;
    if (traceBullet && weapon.id !== 'knife')
      trace = traceBullet({ origin, direction, weapon, shooter, players, now, rayHitPlayer, raycastWorld });
    if (!trace) trace = directTrace(origin, direction, weapon, shooter, players, now);
    if (wall && !(trace.hits || []).some((hit) => hit.distance < wall.distance - 0.002)) onBreakable(wall);
    const accepted = [],
      seen = new Set();
    let penetrations = trace.penetrations || 0,
      wallbang = trace.wallbang === true;
    for (const result of trace.hits || []) {
      const victim = findVictim ? findVictim(result.playerId) : players.find((p) => p.id === result.playerId);
      const { distance } = result;
      if (
        !victim?.alive ||
        victim.team === shooter.team ||
        victim.id === shooter.id ||
        now < victim.protectionUntil ||
        seen.has(victim.id) ||
        !Number.isFinite(distance) ||
        distance < 0 ||
        distance > weapon.range
      )
        continue;
      seen.add(victim.id);
      const hit = {
        playerId: victim.id,
        headshot: result.headshot === true,
        wallbang: result.wallbang === true,
        penetrations: Math.max(
          0,
          Math.min(4, Number.isInteger(result.penetrations) ? result.penetrations : 0)
        ),
      };
      const scale = Number.isFinite(result.damageScale) ? Math.max(0, Math.min(1, result.damageScale)) : 1;
      onHit(victim, bulletDamage(weapon, distance, hit.headshot, scale, headMultiplier), hit);
      wallbang ||= hit.wallbang;
      penetrations = Math.max(penetrations, hit.penetrations);
      accepted.push(hit);
    }
    const first = accepted[0];
    pellets.push({
      end: trace.end,
      hitId: first?.playerId || null,
      hitWorld: trace.hitWorld === true,
      headshot: first?.headshot || false,
      wallbang,
      penetrations,
      segments: trace.segments || [],
      ...(accepted.length > 1 ? { hits: accepted } : {}),
    });
  }
  return { origin, accuracy, pellets };
}

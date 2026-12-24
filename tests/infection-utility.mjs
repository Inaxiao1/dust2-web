import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from 'three';
import { infectionUtility } from '../server/infection/combat.js';
import { GrenadeSimulation } from '../server/grenades.js';
import { loadMap } from '../server/infection/maps.js';
import { createPlayerState, raycastWorldContact, raycastGrenadeWorld } from '../shared/physics.js';
import { infectionFrame, infectionUtilityEvent } from '../client/infection/presentation.js';
import { ProjectileEffects } from '../client/projectile-effects.js';
import { markSkinFailed } from '../client/skin-assets.js';
import { utilitySound } from '../client/utility-audio.js';

const pose = {
  id: 1,
  lifeId: 3,
  team: 'human',
  x: 10,
  y: 0.02,
  z: 4,
  yaw: 0,
  pitch: -0.43,
  vx: 2,
  vy: 1,
  vz: 0,
};
const launcher = (sim) => sim.throwGrenade(pose, 'hegrenade', pose);

test('a quick HE throw matches the team projectile through contact and bounces', async () => {
  await loadMap('depot', '.');
  let clock = 0;
  const events = [];
  const utility = infectionUtility(
    () => clock,
    (kind, id, data) => events.push({ kind, id, ...data })
  );
  const standard = new GrenadeSimulation({
    clock: () => clock,
    raycastWorld: raycastGrenadeWorld,
    raycastContact: raycastWorldContact,
  });
  assert.ok(launcher(utility.simulation) && launcher(standard));
  for (let step = 1; step <= 45; step++) {
    clock = Math.round((step * 1000) / 30);
    utility.step(1 / 30, new Map(), () => assert.fail('no players'));
    standard.tick(1 / 30);
    assert.deepEqual(utility.simulation.snapshot().grenades, standard.snapshot().grenades);
  }
  assert.equal(events[0].kind, 'throw');
  assert.ok(events.some((e) => e.kind === 'bounce'));
  assert.equal(events.filter((e) => e.kind === 'blast').length, 1);
  const sounds = events.map((e) => utilitySound(infectionUtilityEvent(e), pose, pose.id)?.bank);
  assert.ok(sounds.includes('heThrow') && sounds.includes('grenadeBounce') && sounds.includes('heExplosion'));
});

test('a released HE cannot transfer its damage to a new life or to a converted owner', async () => {
  await loadMap('depot', '.');
  for (const situation of ['alive', 'converted', 'new-life', 'out']) {
    let clock = 0;
    const events = [],
      hits = [];
    const utility = infectionUtility(
      () => clock,
      (kind) => events.push(kind)
    );
    const actor = (id, team, z) => ({
      id,
      spec: { team },
      state: { life: 3, status: 'alive' },
      body: createPlayerState({ x: 10, y: 0.02, z }),
    });
    const shooter = actor(1, 'human', 3);
    shooter.kit = {};
    const ally = actor(2, 'human', 4),
      target = actor(3, 'infected', 2),
      far = actor(4, 'infected', -5);
    const actors = new Map([shooter, ally, target, far].map((a) => [a.id, a]));
    launcher(utility.simulation);
    const g = utility.simulation.projectiles[0];
    Object.assign(g, { x: 10, y: 1, z: 3, resting: true });
    if (situation === 'converted') {
      shooter.kit = null;
      shooter.spec.team = 'infected';
    }
    if (situation === 'new-life') shooter.state.life++;
    if (situation === 'out') shooter.state.status = 'out';
    clock = 1500;
    for (let i = 0; i < 2; i++)
      utility.step(1 / 30, actors, (a, t, type, extra) => hits.push({ a, t, type, extra }));
    assert.equal(events.filter((e) => e === 'blast').length, 1);
    assert.equal(hits.length, situation === 'alive' ? 1 : 0);
    if (hits.length) {
      assert.equal(hits[0].t, target);
      assert.equal(hits[0].extra.impulse, 2);
      assert.ok(hits[0].extra.damage > 0);
    }
  }
});

test('multiple HE ids survive reordering and share bounded explosion geometry, including legacy frames', () => {
  markSkinFailed('hegrenade');
  const scene = new Scene(),
    fx = new ProjectileEffects(scene);
  const sync = (grenades) =>
    fx.sync(infectionFrame({ state: { time: 0, players: [], grenades }, me: {}, teamOf: () => '' }).snapshot);
  const first = [1, 2, 3, 'g1', 2, 3, 4],
    second = [10, 2, 2, 'g2', 0, 3, -4];
  sync([first, second]);
  const entry = fx.projectiles.get('g2');
  fx.update(0.01);
  assert.ok(entry.mesh.position.z < 2);
  sync([second, first]);
  assert.equal(fx.projectiles.get('g2'), entry);
  sync([second]);
  assert.equal(fx.projectiles.size, 1);
  assert.equal(fx.projectiles.get('g2'), entry);
  sync([[3, 4, 5]]);
  assert.equal(fx.projectiles.size, 1);
  assert.ok(fx.projectiles.has('legacy-0'));
  sync([]);
  assert.equal(scene.children.length, 0);
  let freed = 0,
    geometry = 0;
  fx.blastGeometry.addEventListener('dispose', () => geometry++);
  for (let i = 0; i < 20; i++) {
    fx.event(infectionUtilityEvent({ kind: 'blast', at: [i, 1, 2], id: i }));
    fx.bursts.at(-1).mesh.material.addEventListener('dispose', () => freed++);
  }
  assert.equal(fx.bursts.length, 12);
  assert.equal(freed, 8);
  assert.equal(geometry, 0);
  fx.update(0.5);
  assert.equal(scene.children.length, 0);
  fx.clear();
  fx.dispose();
  assert.equal(freed, 20);
  assert.equal(geometry, 1);
});

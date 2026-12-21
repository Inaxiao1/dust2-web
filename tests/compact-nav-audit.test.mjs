import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PERFORMANCE_MAPS } from '../shared/performance-map-pool.js';
import { applyCompactNavAudit } from '../shared/compact-nav-audit.js';
import { edgeGoals } from '../scripts/maps/navigation-movement.mjs';
import { GameRoom } from '../server/game.js';
import { loadPrivateMapRuntime } from '../server/private-map-runtime.js';
import { MapTacticalGraph } from '../server/map-tactical-graph.js';
import { PrivateMapBots } from '../server/private-map-bots.js';
import { MIRAGE_JUMP_IDENTITY, MIRAGE_JUMP_LINKS } from '../shared/private-map-jump-links.js';

const MAPS_ROOT = path.resolve('artifacts/performance-maps/maps-v1');

test('compact nav-audit.json matches navigation-audit.json across all 9 maps', () => {
  for (const entry of PERFORMANCE_MAPS) {
    const id = entry.id;
    const dir = path.join(MAPS_ROOT, id);
    const nav = JSON.parse(fs.readFileSync(path.join(dir, 'compiled/nav.json'), 'utf8'));
    const audit = JSON.parse(fs.readFileSync(path.join(dir, 'navigation-audit.json'), 'utf8'));
    const compact = JSON.parse(fs.readFileSync(path.join(dir, 'compiled/nav-audit.json'), 'utf8'));

    assert.equal(compact.v, 1, `${id}: unexpected compact nav-audit version`);
    const rt = applyCompactNavAudit(nav, compact);
    const origStands = new Map(audit.standPoints.map((sp) => [sp.id, sp]));
    const origAccepted = new Set(audit.acceptedEdges || []);

    assert.equal(rt.stands.size, origStands.size, `${id}: stand count mismatch`);
    assert.equal(rt.accepted.size, origAccepted.size, `${id}: accepted edge count mismatch`);
    for (const key of origAccepted) {
      assert.ok(rt.accepted.has(key), `${id}: missing accepted edge ${key}`);
    }

    const rtById = new Map(rt.nodes.map((n) => [n.id, n]));
    let maxErr = 0;
    for (const [nodeId, sp] of origStands) {
      const got = rtById.get(nodeId);
      assert.ok(got, `${id}: missing stand node ${nodeId}`);
      assert.equal(Boolean(got.crouch), Boolean(sp.crouch), `${id}: crouch mismatch at ${nodeId}`);
      const err = Math.hypot((got.x || 0) - (sp.x || 0), (got.y || 0) - (sp.y || 0), (got.z || 0) - (sp.z || 0));
      if (err > maxErr) maxErr = err;
    }
    assert.ok(maxErr <= 0.0002, `${id}: max stand coord error ${maxErr} > 0.0002m`);

    for (const plan of audit.edgePlans || []) {
      const mode = rt.edgeModes.get(`${plan.from}>${plan.to}`) || 'walk';
      assert.equal(mode, plan.mode, `${id}: mode mismatch on ${plan.key}`);
      const goals = edgeGoals(rtById.get(plan.from), rtById.get(plan.to), mode);
      assert.equal(goals.length, plan.goals.length, `${id}: edgeGoals length mismatch on ${plan.key}`);
      for (let i = 0; i < goals.length; i++) {
        const gErr = Math.hypot(
          goals[i].x - plan.goals[i].x,
          goals[i].y - plan.goals[i].y,
          goals[i].z - plan.goals[i].z,
        );
        assert.ok(gErr <= 0.0003, `${id}: edgeGoal err ${gErr} on ${plan.key}`);
      }
    }
  }
});

test('de_mirage offline compact nav-audit eliminates raw-nav route failures', () => {
  const mapId = 'de_mirage';
  const dir = path.join(MAPS_ROOT, mapId);
  const onlineRt = loadPrivateMapRuntime(dir, { id: mapId });
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'compiled/map.json'), 'utf8'));
  const nav = JSON.parse(fs.readFileSync(path.join(dir, 'compiled/nav.json'), 'utf8'));
  const compact = JSON.parse(fs.readFileSync(path.join(dir, 'compiled/nav-audit.json'), 'utf8'));
  const jumpLinks = onlineRt.config.sourceSha256 === MIRAGE_JUMP_IDENTITY.sourceSha256
    && onlineRt.config.physicsSha256 === MIRAGE_JUMP_IDENTITY.physicsSha256
    ? MIRAGE_JUMP_LINKS
    : [];
  const jumpEdgeSet = new Set(jumpLinks.map((l) => `${l.navFrom}>${l.navTo}`));

  const runSim = (graph, plans, ticks = 2700) => {
    let now = 1000;
    const runtime = {
      ...onlineRt,
      graph,
      plans,
      createBots: (r) => new PrivateMapBots(r, { graph, plans, world: onlineRt.world }),
    };
    const room = new GameRoom('TEST', {
      mode: 'defuse',
      bots: 9,
      botDifficulty: 'normal',
      privateMap: runtime,
      clock: () => now,
    });
    const dummy = { readyState: 1, bufferedAmount: 0, send() {}, close() {} };
    room.addHuman(dummy, { name: 'P', room: 'TEST', mode: 'defuse', team: 'T', bots: 9, botDifficulty: 'normal' });
    let stalledTicks = 0;
    for (let i = 0; i < ticks; i++) {
      now += 1000 / 30;
      room.tick(1 / 30);
      if (room.round.phase === 'live') {
        for (const p of room.players.values()) {
          if (!p.bot || !p.alive) continue;
          const s = room.privateBots?.states.get(p.id);
          if (s?.controller?.stalled >= 15) stalledTicks++;
        }
      }
    }
    return { stalledTicks, routeFailures: room.privateBots?.stats?.routeFailures ?? 0 };
  };

  // Raw nav baseline
  const rawNodes = nav.map((n) => ({ ...n, neighbors: [...(n.neighbors || [])] }));
  const rawById = new Map(rawNodes.map((n) => [n.id, n]));
  for (const l of jumpLinks) {
    const f = rawById.get(l.navFrom);
    if (f && !f.neighbors.includes(l.navTo)) f.neighbors.push(l.navTo);
  }
  const rawGraph = new MapTacticalGraph(meta, rawNodes, {
    standAllowed: () => true,
    edgeAllowed: (a, b) => jumpEdgeSet.has(`${a.id}>${b.id}`) || Math.abs((b.y || 0) - (a.y || 0)) < 1.65,
  });
  const rawCache = new Map(jumpLinks.map((l) => [`${l.navFrom}>${l.navTo}`, { mode: 'scripted-jump', link: l }]));
  const rawPlans = {
    get(k) {
      if (rawCache.has(k)) return rawCache.get(k);
      const [aId, bId] = k.split('>').map(Number);
      const a = rawGraph.nodes.get(aId);
      const b = rawGraph.nodes.get(bId);
      if (!a || !b) return null;
      const mode = (b.y || 0) - (a.y || 0) > 0.32 ? 'jump' : (a.crouch || b.crouch ? 'crouch' : 'walk');
      const p = { mode, goals: edgeGoals(a, b, mode) };
      rawCache.set(k, p);
      return p;
    },
  };
  const rawRes = runSim(rawGraph, rawPlans);

  // Compact nav-audit offline runtime
  const applied = applyCompactNavAudit(nav, compact);
  const cById = new Map(applied.nodes.map((n) => [n.id, n]));
  for (const l of jumpLinks) {
    if (!applied.stands.has(l.navFrom) || !applied.stands.has(l.navTo)) continue;
    const f = cById.get(l.navFrom);
    if (f && !f.neighbors.includes(l.navTo)) f.neighbors.push(l.navTo);
  }
  const cGraph = new MapTacticalGraph(meta, applied.nodes, {
    standAllowed: (n) => applied.stands.has(n.id),
    edgeAllowed: (a, b) => applied.accepted.has(`${a.id}>${b.id}`) || jumpEdgeSet.has(`${a.id}>${b.id}`),
  });
  const cCache = new Map(jumpLinks.map((l) => [`${l.navFrom}>${l.navTo}`, { mode: 'scripted-jump', link: l }]));
  const cPlans = {
    get(k) {
      if (cCache.has(k)) return cCache.get(k);
      const [aId, bId] = k.split('>').map(Number);
      const a = cGraph.nodes.get(aId);
      const b = cGraph.nodes.get(bId);
      if (!a || !b) return null;
      const mode = applied.edgeModes.get(k) || 'walk';
      const p = { mode, goals: edgeGoals(a, b, mode) };
      cCache.set(k, p);
      return p;
    },
  };
  const cRes = runSim(cGraph, cPlans);

  console.log('de_mirage nav-audit A/B:', { raw: rawRes, compactAudit: cRes });
  assert.ok(cRes.routeFailures <= 2, `Expected compact nav-audit routeFailures <= 2, got ${cRes.routeFailures} (raw=${rawRes.routeFailures})`);
  assert.ok(cRes.routeFailures < rawRes.routeFailures || rawRes.routeFailures <= 2);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { infectionTouchActions } from '../client/infection/presentation.js';
import { routeSockets } from '../client/private-game-config.js';
import { arsenals } from '../shared/infection.js';
import { WEAPONS } from '../shared/weapons.js';
import { loadout } from '../server/infection/combat.js';
import { pyramidMap } from '../server/local-mode-maps.js';
import { createNodeQueue, sanctionAvailability } from '../ops/moderation/queue.js';
import http from 'node:http';
import { once } from 'node:events';

test('Pyramid advertises only primary slots and rejects pistols in the starting slot', () => {
  assert.deepEqual(pyramidMap.primaryWeapons, Object.keys(arsenals).filter(id => WEAPONS[id].slot === 1));
  for (const id of [...Object.keys(arsenals), 'invalid']) {
    const [main, side] = loadout(id, id).slots;
    assert.equal(main.id, WEAPONS[id]?.slot === 1 ? id : 'ak47');
    assert.equal(side.id, WEAPONS[id]?.slot === 2 ? id : 'deagle');
  }
});

test('infection shows alternate fire for scoped weapons, knife and observer cycling', () => {
  const hidden = (weapon, alive = true, canCycle = false) =>
    infectionTouchActions({ weapon, alive, canCycle }).altFire.hidden;
  for (const id of ['awp', 'ssg08', 'scar20', 'sg553', 'aug', 'g3sg1', 'knife']) assert.equal(hidden(id), false, id);
  assert.equal(hidden('ak47'), true);
  assert.equal(hidden('knife', false), true);
  assert.equal(hidden('ak47', false, true), false);
});

test('mode routing preserves the requested map and filters insecure or duplicate origins', () => {
  const socket = new URL('wss://one.test/perf/play/de_pyramid/ws');
  const origins = ['https://two.test', 'https://two.test', 'http://three.test', 'https://one.test'];
  assert.deepEqual(routeSockets(origins, socket, new URL('https://one.test')), ['wss://two.test/perf/play/de_pyramid/ws']);
});

test('offline moderation queue without a ban has no actionable sanction, and setBan skips offline or read-only leading nodes', async (t) => {
  for (const connection of [[], [{ id: 'a', online: false }], [{ id: 'a', label: 'A', online: true, writable: false }]]) {
    const result = sanctionAvailability({ uid: '123', ban: null }, { connection });
    assert.equal(result.action, 'ban');
    assert.equal(result.available, false);
  }
  const bannedOn = [];
  const mkServer = (nodeId, writable, online = true) => http.createServer(async (req, res) => {
    if (!online) { res.writeHead(503).end(); return; }
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/perf/internal/bans') {
      if (!writable) { res.writeHead(403).end('{}'); return; }
      bannedOn.push(nodeId);
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      res.end(JSON.stringify({ ok: true, uidRecord: { node: nodeId, issuedAt: 1700, reason: body.reason } }));
      return;
    }
    res.end(JSON.stringify({ ok: true, nodeId, writable, reports: [], bans: {}, evidence: { available: true, events: [] } }));
  });
  const srvOffline = mkServer('n-off', true, false).listen(0, '127.0.0.1');
  const srvReadonly = mkServer('n-ro', false, true).listen(0, '127.0.0.1');
  const srvWritable = mkServer('n-rw', true, true).listen(0, '127.0.0.1');
  await Promise.all([once(srvOffline, 'listening'), once(srvReadonly, 'listening'), once(srvWritable, 'listening')]);
  t.after(() => Promise.all([srvOffline, srvReadonly, srvWritable].map((s) => new Promise((r) => s.close(r)))));

  const queue = createNodeQueue([
    { id: 'n-off', label: 'Offline', origin: `http://127.0.0.1:${srvOffline.address().port}` },
    { id: 'n-ro', label: 'ReadOnly', origin: `http://127.0.0.1:${srvReadonly.address().port}` },
    { id: 'n-rw', label: 'Writable', origin: `http://127.0.0.1:${srvWritable.address().port}` },
  ]);
  const feed = await queue.load({ fresh: true });
  const target = { uid: 'toid_ban_target_1', name: 'Target', ban: null };
  assert.deepEqual(sanctionAvailability(target, feed), { action: 'ban', available: true });
  await queue.setBan(target, 'ban', 7, feed);
  assert.deepEqual(bannedOn, ['n-rw']);
});

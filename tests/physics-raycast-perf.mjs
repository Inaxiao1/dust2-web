import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { BufferGeometry, BufferAttribute, DoubleSide, Ray, Vector3 } from 'three';
import { MeshBVH, CENTER } from 'three-mesh-bvh';
import { loadPrivateMapRuntime } from '../server/private-map-runtime.js';
import { sightBlocked, raycastWorld, raycastWorldContact } from '../shared/physics.js';
import { loadPrivatePhysicsShared } from '../scripts/maps/load-private-physics.mjs';
import { createMailStore } from '../server/mail-store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('fast channel-filtered sightBlocked and raycastWorld match reference MeshBVH.raycast on de_dust2', () => {
  const mapDir = path.join(ROOT, 'artifacts/performance-maps/maps-v1/de_dust2');
  if (!fs.existsSync(path.join(mapDir, 'compiled', 'map.json'))) return;

  const rt = loadPrivateMapRuntime(mapDir, { id: 'de_dust2' });
  const shared = loadPrivatePhysicsShared(mapDir);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(shared.positions, 3));
  const refBvh = new MeshBVH(geo, { strategy: CENTER, targetLeafSize: 16, maxDepth: 32 });
  const mask = shared.channelMask;
  const navPts = [...rt.graph.nodes.values()];

  let seed = 4242;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const NEVER = () => false;

  let sightChecked = 0;
  for (let i = 0; i < 200; i++) {
    const a = navPts[Math.floor(rand() * navPts.length)];
    const b = navPts[Math.floor(rand() * navPts.length)];
    const orig = { x: a.x, y: a.y + 1.6, z: a.z };
    const dx = b.x - a.x + (rand() - 0.5) * 0.4;
    const dy = (b.y + 1.4) - (a.y + 1.6);
    const dz = b.z - a.z + (rand() - 0.5) * 0.4;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.25) continue;
    const dir = { x: dx / dist, y: dy / dist, z: dz / dist };

    const fastBlocked = sightBlocked(orig, dir, dist, NEVER);
    const r = new Ray(new Vector3(orig.x, orig.y, orig.z), new Vector3(dir.x, dir.y, dir.z));
    const refBlocked = refBvh.raycast(r, DoubleSide, 0, dist).some((h) => (mask[Math.floor(h.face.a / 3)] & 2) !== 0);
    assert.equal(fastBlocked, refBlocked, `sightBlocked mismatch on ray #${i}`);
    sightChecked++;

    if (i < 50) {
      const fastDist = raycastWorld(orig, dir, 150);
      const refHits = refBvh.raycast(r, DoubleSide, 0, 150).filter((h) => (mask[Math.floor(h.face.a / 3)] & 2) !== 0).sort((x, y) => x.distance - y.distance);
      const refDist = refHits[0] ? refHits[0].distance : null;
      if (refDist === null) {
        assert.equal(fastDist, null);
      } else {
        assert.ok(fastDist !== null && Math.abs(fastDist - refDist) < 1e-4, `raycastWorld diff: ${fastDist} vs ${refDist}`);
      }
      const contact = raycastWorldContact(orig, dir, 150);
      if (contact) {
        assert.ok(Number.isFinite(contact.distance) && contact.distance >= 0 && contact.distance <= 150);
        const nLen = Math.hypot(contact.normal.x, contact.normal.y, contact.normal.z);
        assert.ok(Math.abs(nLen - 1) < 1e-3);
      }
    }
  }
  assert.ok(sightChecked >= 150);
});

test('mailStore.hasTargetedUid tracks targeted recipients across load, upsert, and remove', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs2-mail-target-'));
  const filePath = path.join(dir, 'mails.json');
  fs.writeFileSync(filePath, JSON.stringify({
    version: 1,
    mails: [
      { id: 'all-1', title: 'Global', body: 'hi', target: 'all' },
      { id: 'vip-1', title: 'VIP', body: 'gift', target: 'users', targetUids: ['uid_alpha'] },
    ],
  }));
  const store = createMailStore({ filePath, pollMs: 0 });
  try {
    assert.equal(store.hasTargetedUid(''), false);
    assert.equal(store.hasTargetedUid('uid_normal'), false);
    assert.equal(store.hasTargetedUid('uid_alpha'), true);
    store.upsert({ id: 'vip-2', title: 'VIP2', body: 'gift2', target: 'users', targetUids: ['uid_beta'] });
    assert.equal(store.hasTargetedUid('uid_beta'), true);
    store.remove('vip-1');
    assert.equal(store.hasTargetedUid('uid_alpha'), false);
    assert.equal(store.hasTargetedUid('uid_beta'), true);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { parsePerf8Bundle } from '../client/perf8-map-bundle.js';
import { installPerf8CellBatches } from '../client/map-repairs.js';
import { installMapTrim } from '../client/map-trim.js';
import { receiverShader } from '../client/light-receivers.js';
import { ShadowBatch } from '../client/actor-shadows.js';
import { batchStaticTiles } from '../client/static-map-batches.js';
import { getStaticRuntime, resolveStaticMapFile } from '../shared/static-runtime.js';
import { privateConfig } from '../client/private-game-config.js';
import { PRIVATE_MOVEMENT_MODEL } from '../shared/ladder-movement.js';

import { privateEntities } from '../shared/private-map-entities.js';

const ALL_PERF8_MAPS = [
  'de_dust2',
  'de_mirage',
  'de_nuke',
  'de_vertigo',
  'de_anubis',
  'de_ancient',
  'de_inferno',
  'de_train',
  'de_cache',
];
const H = 'a'.repeat(64);

test('P8B1 bundle parser validates header, slices, precision scale, and breakables across all 9 maps', () => {
  assert.throws(() => parsePerf8Bundle(new Uint8Array(16)), /P8B1/);
  let verified = 0;
  for (const mapId of ALL_PERF8_MAPS) {
    const filePath = path.resolve(`artifacts/performance-maps/maps-v1/${mapId}/render/map.p8b`);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath);
    const parsed = parsePerf8Bundle(raw);
    assert.equal(parsed.header.id, mapId);
    assert.equal(parsed.header.version, 1);
    assert.ok(parsed.baseGlb?.byteLength > 200_000, `${mapId} baseGlb missing/too small`);
    assert.ok(parsed.cellsGlb?.byteLength > 500_000, `${mapId} cellsGlb missing/too small`);
    assert.ok(parsed.tileWebp?.byteLength > 40_000, `${mapId} tileWebp missing/too small`);
    assert.ok(parsed.sunRaw?.byteLength === 2 * parsed.header.atelier.resolution ** 2, `${mapId} sunRaw size mismatch`);
    assert.ok(parsed.ambientRaw?.byteLength > 500_000, `${mapId} ambientRaw missing/too small`);
    assert.ok(parsed.groundingRaw?.byteLength > 1000, `${mapId} groundingRaw missing/too small`);
    assert.ok(parsed.reflWebp?.byteLength > 5000, `${mapId} reflWebp missing/too small`);
    assert.ok(parsed.sheetsWebp?.byteLength > 20_000, `${mapId} sheetsWebp missing/too small`);
    assert.ok(parsed.header.cellsMeta.length > 0, `${mapId} cellsMeta empty`);

    // Ensure baseGlb mesh/parent nodes have no large scales (>2m) that would amplify gltfpack quantization error.
    const dv = new DataView(parsed.baseGlb.buffer, parsed.baseGlb.byteOffset, parsed.baseGlb.byteLength);
    const baseDoc = JSON.parse(new TextDecoder().decode(parsed.baseGlb.subarray(20, 20 + dv.getUint32(12, true))));
    const maxNodeScale = Math.max(
      1,
      ...(baseDoc.nodes || [])
        .filter((n) => n.mesh !== undefined || (n.children && n.children.length > 0))
        .flatMap((n) => (Array.isArray(n.scale) ? n.scale.map(Math.abs) : [])),
    );
    assert.ok(maxNodeScale <= 2, `${mapId} baseGlb node scale ${maxNodeScale} exceeds 2m (risk of shadow quantization drift)`);

    // Ensure drumProfile maps retain _ATPROFILE after gltfpack.
    if ((baseDoc.materials || []).some((m) => m.extras?.drumProfile)) {
      const hasAtProfile = (baseDoc.meshes || []).some((m) =>
        (m.primitives || []).some((pr) => pr.attributes?._ATPROFILE !== undefined),
      );
      assert.equal(hasAtProfile, true, `${mapId} missing _ATPROFILE attribute for drumProfile`);
    }

    // Ensure breakable node names survive gltfpack -kn.
    const ent = privateEntities(mapId);
    const nodeNames = new Set((baseDoc.nodes || []).map((n) => n.name));
    for (const obj of ent?.objects || []) {
      if (obj.pane) continue;
      assert.equal(nodeNames.has(obj.id), true, `${mapId} missing breakable node ${obj.id}`);
      if (obj.openNodeName) {
        assert.equal(nodeNames.has(obj.openNodeName), true, `${mapId} missing breakable open node ${obj.openNodeName}`);
      }
    }
    verified++;
  }
  assert.ok(verified >= 1, 'Expected at least 1 map.p8b bundle to validate');
});

test('static-runtime and privateConfig resolve bundledPerf8Maps seamlessly for unmodified servers', () => {
  const prev = globalThis.__CS2_STATIC_RUNTIME__;
  try {
    globalThis.__CS2_STATIC_RUNTIME__ = {
      gameServerOrigin: 'https://game.example.com',
      mapBaseURL: 'https://cdn.example.com/maps/',
      bundledMaps: ['de_dust2'],
      bundledPerf8Maps: ['de_dust2'],
      bundledPerf8Meta: { de_dust2: [17_516_000, H] },
      bundledMapsZst: true,
    };
    const rt = getStaticRuntime();
    assert.equal(rt.bundledPerf8MapSet.has('de_dust2'), true);
    const resolved = resolveStaticMapFile('de_dust2', 'render/map.p8b', 'https://www.bilibili.com/toy/anytime-cs/play.html');
    assert.equal(resolved.source, 'toy');
    assert.equal(resolved.zst, true);
    assert.match(resolved.url.href, /\/maps\/de_dust2\/render\/map\.p8b\.zst\.glb$/);
    const fallbackMgp = resolveStaticMapFile('de_dust2', 'render/map.mgp', 'https://www.bilibili.com/toy/anytime-cs/play.html');
    assert.equal(fallbackMgp.source, 'cdn');
    assert.equal(fallbackMgp.url.href, 'https://cdn.example.com/maps/de_dust2/render/map.mgp');

    const cfg = privateConfig({
      private: true,
      flatOnly: true,
      id: 'de_dust2',
      mapId: 'de_dust2',
      mapSignature: H,
      sourceSha256: H,
      physicsSha256: H,
      maskSha256: H,
      policySha256: H,
      navigationSha256: H,
      metadataSha256: H,
      jumpLinksSha256: H,
      laddersSha256: H,
      movementModel: PRIVATE_MOVEMENT_MODEL,
      metadataUrl: '/perf/maps/de_dust2/map.json',
      navUrl: '/perf/maps/de_dust2/nav.json',
      physicsUrl: '/perf/maps/de_dust2/physics.f32',
      maskUrl: '/perf/maps/de_dust2/physics-mask.u8',
      groupsUrl: '/perf/maps/de_dust2/physics-groups.json',
      policyUrl: '/perf/maps/de_dust2/entity-collision-policy.json',
      renderUrl: '/perf/maps/de_dust2/render/map.gltf',
      socketPath: 'ws',
    }, 'https://www.bilibili.com/toy/anytime-cs/play.html?map=de_dust2', { apiOrigin: 'https://game.example.com' });
    assert.equal(cfg.perf8Render.sha256, H);
    assert.equal(cfg.perf8Render.bytes, 17_516_000);
    assert.equal(cfg.perf8Render.url, `https://game.example.com/perf/maps/de_dust2/render/map.p8b?v=${H}`);
  } finally {
    if (prev === undefined) delete globalThis.__CS2_STATIC_RUNTIME__;
    else globalThis.__CS2_STATIC_RUNTIME__ = prev;
  }
});

test('competitive and cinematic daylight share filtered receiver-plane shadow tests', () => {
  const lit = receiverShader.match(/float atLit\b[\s\S]*?\n    \}/)?.[0];
  assert.ok(lit);
  // A separate lite lookup used to mistake an unobstructed wall for its own shadow.
  assert.doesNotMatch(lit, /\batEnhanced\b/);
  assert.match(lit, /dot\(normal\.xz,\s*atSlope\)/);
  assert.equal(lit.match(/texelFetch\(atShadow,/g)?.length, 4);
});

test('Dust II sockets stay between the existing brackets and shades after rotation and style switches', () => {
  const root = new THREE.Group();
  root.rotation.y = Math.PI / 2;
  const tile = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  tile.name = 'tile_review_base_0_-2';
  root.add(tile);
  root.updateMatrixWorld(true);
  assert.equal(installMapTrim(root, 'de_dust2', 'unknown'), null);
  const trim = installMapTrim(root, 'de_dust2', '7d2d041f4192f19c3939179faf941f7d0c5c54c917f2c752ee8ddcf6c20e3449');
  assert.ok(trim);
  assert.equal(trim.tile.material, tile.material);
  for (const enhanced of [false, true, false]) {
    trim.set(enhanced);
    assert.equal(trim.tile.visible, true);
  }
  // Probe the space halfway up each measured gap, before a renderer can update matrices.
  const gaps = [
    [-14.22, 6.85, 17.10], [-4.07, 3.78, -28.07], [1.58, 3.70, -11.34],
    [32.28, 3.90, -48.23], [19.25, 3.57, -39.60], [51.51, 3.19, -36.75], [50.01, 3.52, -24.41],
  ];
  for (const [x, y, z] of gaps) {
    const ray = new THREE.Raycaster(new THREE.Vector3(x, y, z + .1), new THREE.Vector3(0, 0, -1), 0, .2);
    assert.ok(ray.intersectObject(trim.tile).length, `missing lantern support at ${x},${y},${z}`);
  }
  trim.tile.geometry.dispose();
  tile.geometry.dispose();
  tile.material.dispose();
});

test('installPerf8CellBatches resolves tile_review_base_ material on parent of GLTFLoader-named child mesh', () => {
  const root = new THREE.Group();
  const parent = new THREE.Group();
  parent.name = 'tile_review_base_1_0';
  const child = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({ vertexColors: true }),
  );
  child.name = 'mesh_9';
  parent.add(child);
  root.add(parent);

  const handle = installPerf8CellBatches(root, {
    cells: [
      {
        kind: 0,
        slot: 0,
        box: [0, 0, 0, 1, 1, 1],
        pos: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        rgba: new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255]),
        index: new Uint16Array([0, 1, 2]),
        uv3: null,
      },
    ],
    zones: null,
    zoneStep: 2,
  });

  assert.ok(handle);
  assert.ok(handle.stats.batches >= 1);
  assert.equal(handle.stats.cells, 1);
  child.geometry.dispose();
  child.material.dispose();
});

test('ShadowBatch.fill skips occluded enemies while preserving visible/off-camera actors', () => {
  const batch = new ShadowBatch();
  const scene = new THREE.Scene();
  const makeActor = (x, occluded) => {
    const group = new THREE.Group();
    group.position.set(x, 0, 0);
    scene.add(group);
    const model = new THREE.Group();
    group.add(model);
    return { disposed: false, occluded, dead: false, crouched: false, group, model };
  };
  const actors = new Map([
    ['hidden', makeActor(1, true)],
    ['visible', makeActor(2, false)],
  ]);
  batch.fill(actors, null, { x: 0, y: 1.6, z: 0 }, 20);
  const visibleCount = batch.count;
  assert.ok(visibleCount > 0, 'Expected visible actor to emit shadow primitives');

  const onlyHidden = new Map([['hidden', makeActor(1, true)]]);
  batch.fill(onlyHidden, null, { x: 0, y: 1.6, z: 0 }, 20);
  assert.equal(batch.count, 0, 'Expected occluded actor to emit zero shadow primitives');
});

test('batchStaticTiles merges medium prop meshes up to 16000 vertices and guards small camera turns', () => {
  const root = new THREE.Group();
  const sharedTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  sharedTex.needsUpdate = true;
  const makeMediumTile = (name, xOffset) => {
    const verts = 4500;
    const pos = new Float32Array(verts * 3);
    const uv = new Float32Array(verts * 2);
    const color = new Uint8Array(verts * 4).fill(255);
    for (let i = 0; i < verts; i++) {
      pos[i * 3] = xOffset + (i % 50) * 0.05;
      pos[i * 3 + 1] = Math.floor(i / 50) * 0.05;
      pos[i * 3 + 2] = 0;
    }
    const idx = new Uint16Array([0, 1, 2, 1, 2, 3]);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geom.setAttribute('color', new THREE.BufferAttribute(color, 4, true));
    geom.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.MeshBasicMaterial({ map: sharedTex, vertexColors: true });
    mat.userData.batchSurface = 'prop';
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = name;
    return mesh;
  };
  const a = makeMediumTile('tile_review_prop_a', 0);
  const b = makeMediumTile('tile_review_prop_b', 20);
  root.add(a, b);
  const batches = batchStaticTiles(root);
  assert.ok(batches, 'Expected medium >4200-vert tiles to batch');
  assert.equal(batches.sources, 2);
  assert.equal(batches.count, 1);
  assert.equal(a.visible, false);
  assert.equal(b.visible, false);

  const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200);
  cam.position.set(0, 1, 10);
  cam.lookAt(0, 1, 0);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
  batches.update(cam);
  const merged = root.children.find((o) => o.name === 'Static tile batch');
  const idxAttr = merged.geometry.index;
  const vAfterFirst = idxAttr.version;

  // Tiny camera nudge within guard slack must not trigger an index re-upload
  cam.position.x += 0.05;
  cam.updateMatrixWorld(true);
  batches.update(cam);
  assert.equal(idxAttr.version, vAfterFirst);
});

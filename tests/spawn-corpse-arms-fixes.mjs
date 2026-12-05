import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { normalizePrivateSpawnYaw, normalizePrivateSpawns, refinePrivateSpawnsWithPhysics } from '../shared/private-map-context.js';
import { initPhysics, createPlayerState, stepCorpse, resolveCorpseFallSupport, floorHeight, raycastWorld } from '../shared/physics.js';
import { loadPrivatePhysicsShared, readFileOrCompressed } from '../scripts/maps/load-private-physics.mjs';
import { AGENT_ARM_ASSETS } from '../shared/agent-arm-assets.js';
import { SKINS } from '../shared/skins.js';
import { cs2FovToVertical } from '../shared/cs2-settings.js';
import { fixAgentArmSleeveClipping, buildSlopedArmAxes } from '../client/arm-clipping-fix.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';

function parseGlbToThreeScene(filePath) {
  const buf = fs.readFileSync(filePath);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const bin = buf.subarray(20 + jsonLen + 8);
  function readAccessor(idx) {
    const acc = json.accessors[idx], bv = json.bufferViews[acc.bufferView];
    const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[acc.type];
    const ct = acc.componentType;
    const Typed = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[ct];
    const stride = bv.byteStride || Typed.BYTES_PER_ELEMENT * comps;
    let raw;
    if (stride === Typed.BYTES_PER_ELEMENT * comps) raw = new Typed(bin.buffer, bin.byteOffset + off, acc.count * comps);
    else {
      raw = new Typed(acc.count * comps);
      for (let i = 0; i < acc.count; i++) raw.set(new Typed(bin.buffer, bin.byteOffset + off + i * stride, comps), i * comps);
    }
    return { data: raw, count: acc.count, comps };
  }
  const group = new THREE.Group();
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives) {
      const geo = new THREE.BufferGeometry();
      const pos = readAccessor(prim.attributes.POSITION);
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos.data), 3));
      if (prim.attributes.NORMAL !== undefined) {
        const norm = readAccessor(prim.attributes.NORMAL);
        const fNorm = new Float32Array(norm.data.length);
        for (let i = 0; i < norm.data.length; i += 3) {
          const x = norm.data[i], y = norm.data[i + 1], z = norm.data[i + 2];
          const len = Math.hypot(x, y, z) || 1;
          fNorm[i] = x / len; fNorm[i + 1] = y / len; fNorm[i + 2] = z / len;
        }
        geo.setAttribute('normal', new THREE.BufferAttribute(fNorm, 3));
      }
      if (prim.indices !== undefined) {
        const idx = readAccessor(prim.indices);
        geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx.data), 1));
      }
      const matName = json.materials?.[prim.material]?.name || '';
      const mat = new THREE.MeshStandardMaterial({ name: matName });
      group.add(new THREE.Mesh(geo, mat));
    }
  }
  return group;
}

// 1. Spawn yaw normalization math & all 9 compiled maps
test('normalizePrivateSpawnYaw recovers exact Source->Three forward for all compass directions', () => {
  const cases = [
    { sourceDeg: 0, expectDir: [1, 0] },
    { sourceDeg: 90, expectDir: [0, -1] },
    { sourceDeg: 180, expectDir: [-1, 0] },
    { sourceDeg: -90, expectDir: [0, 1] },
    { sourceDeg: 45, expectDir: [Math.SQRT1_2, -Math.SQRT1_2] },
    { sourceDeg: -135, expectDir: [-Math.SQRT1_2, Math.SQRT1_2] },
  ];
  for (const c of cases) {
    const legacyStored = -(c.sourceDeg * Math.PI / 180) - Math.PI / 2;
    const fixed = normalizePrivateSpawnYaw(legacyStored);
    const dx = -Math.sin(fixed), dz = -Math.cos(fixed);
    assert.ok(Math.abs(dx - c.expectDir[0]) < 1e-6, `deg=${c.sourceDeg} dx=${dx}`);
    assert.ok(Math.abs(dz - c.expectDir[1]) < 1e-6, `deg=${c.sourceDeg} dz=${dz}`);
    // Idempotent when convention === 'three'
    const alreadyThree = normalizePrivateSpawnYaw(fixed, 'three');
    assert.ok(Math.abs(alreadyThree - fixed) < 1e-6);
  }
});

test('all 9 compiled performance maps have zero wall-facing (<3m) spawns after yaw normalization', () => {
  const root = path.resolve('artifacts/performance-maps/maps-v1');
  if (!fs.existsSync(root)) return;
  const maps = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, 'compiled'))).sort();
  assert.ok(maps.length >= 9, `expected 9 maps, got ${maps.length}`);
  for (const id of maps) {
    const dir = path.join(root, id);
    const meta = JSON.parse(readFileOrCompressed(path.join(dir, 'compiled', 'map.json')));
    const nav = JSON.parse(readFileOrCompressed(path.join(dir, 'compiled', 'nav.json')));
    const shared = loadPrivatePhysicsShared(dir);
    initPhysics(shared.positions, null, { map: meta, mapPatches: false, sharedChannelMask: shared.channelMask, copyPositions: false });
    const normalized = normalizePrivateSpawns(meta.spawns, meta.spawnYawConvention);
    const mapObj = {
      private: true,
      id: meta.id,
      spawns: normalized,
      nav: nav.filter((n) => n.hull === 0 || n.hull === undefined),
      sites: meta.sites,
    };
    refinePrivateSpawnsWithPhysics(mapObj, { raycast: raycastWorld, floor: floorHeight });
    for (const team of ['CT', 'T']) {
      for (const s of mapObj.spawns[team]) {
        const fy = floorHeight(s.x, s.z, s.y + 1.5, 5);
        const eye = { x: s.x, y: (fy ?? s.y) + 1.55, z: s.z };
        const dirVec = { x: -Math.sin(s.yaw), y: 0, z: -Math.cos(s.yaw) };
        const hit = raycastWorld(eye, dirVec, 40) ?? 40;
        assert.ok(hit >= 3.0, `${id} ${team} spawn (${s.x.toFixed(1)},${s.z.toFixed(1)}) yaw=${s.yaw.toFixed(2)} faces wall at ${hit.toFixed(2)}m`);
      }
    }
  }
});

// 2. Floating corpse gravity settle & ledge support
test('stepCorpse settles mid-air and elevated dead players cleanly onto real floor', () => {
  // Build flat floor at y = 0 plus a 1.5m tall raised box at x in [-1, 1], z in [-1, 1]
  const tris = [
    // Large floor at y = 0
    -20, 0, -20,  -20, 0, 20,  20, 0, 20,
    -20, 0, -20,   20, 0, 20,  20, 0, -20,
    // Raised box top at y = 1.5 (x in [-0.6, 0.6], z in [-0.6, 0.6])
    -0.6, 1.5, -0.6,  -0.6, 1.5, 0.6,  0.6, 1.5, 0.6,
    -0.6, 1.5, -0.6,   0.6, 1.5, 0.6,  0.6, 1.5, -0.6,
  ];
  initPhysics(new Float32Array(tris), null, { mapPatches: false });

  // Case A: killed mid-jump 2.2m above ground
  const jumper = { ...createPlayerState({ x: 5, y: 2.2, z: 5, yaw: 0 }), alive: false, grounded: false, vy: 1.2, vx: 1.5, vz: 0, corpseSettled: false };
  for (let i = 0; i < 90; i++) stepCorpse(jumper, 1 / 30);
  assert.equal(jumper.corpseSettled, true);
  assert.equal(jumper.grounded, true);
  assert.ok(Math.abs(jumper.y) < 0.02, `mid-air corpse should settle to y=0, got y=${jumper.y}`);

  // Case B: killed perched on tiny narrow raised crate where all 4 directions overhang a 1.5m drop
  const perched = { ...createPlayerState({ x: 0, y: 1.5, z: 0, yaw: 0 }), alive: false, grounded: true, corpseSettled: false };
  const support = resolveCorpseFallSupport(perched);
  assert.equal(support.action, 'slide', `expected narrow perch to slide off, got ${support.action}`);
  perched.vx = support.dx * 2.8;
  perched.vz = support.dz * 2.8;
  perched.corpseSliding = true;
  perched.grounded = false;
  for (let i = 0; i < 120; i++) stepCorpse(perched, 1 / 30);
  assert.equal(perched.corpseSettled, true);
  assert.equal(perched.grounded, true);
  assert.ok(Math.abs(perched.y) < 0.02, `perched corpse should fall onto floor y=0, got y=${perched.y}`);

  // Case C: killed on edge of wide platform facing onto platform -> should rotate fall direction onto platform
  const platformTris = [
    -20, 0, -20,  -20, 0, 20,  20, 0, 20,
    -20, 0, -20,   20, 0, 20,  20, 0, -20,
    // Wide elevated platform at y = 1.5 for z <= 0 (drop-off at z > 0)
    -5, 1.5, -5,  -5, 1.5, 0,  5, 1.5, 0,
    -5, 1.5, -5,   5, 1.5, 0,  5, 1.5, -5,
  ];
  initPhysics(new Float32Array(platformTris), null, { mapPatches: false });
  // Standing at z = -0.1, yaw = 0 (back = +Z -> overhangs cliff at z = +0.95!)
  const ledge = { ...createPlayerState({ x: 0, y: 1.5, z: -0.1, yaw: 0 }), alive: false, grounded: true };
  const ledgeRes = resolveCorpseFallSupport(ledge);
  assert.equal(ledgeRes.action, 'rotate', `expected ledge corpse to rotate onto platform, got ${ledgeRes.action}`);
  assert.ok(Math.cos(ledgeRes.yaw) <= 0.1, `rotated corpse back (+cos yaw) should point onto platform (z<=0), got cos=${Math.cos(ledgeRes.yaw)}`);
});

// 3. First-person arm sleeve clipping fix across all 10 agents
test('fixAgentArmSleeveClipping eliminates bare-arm sleeve clipping on all 10 agents without harming sleeveless agents', () => {
  for (const [id, entry] of Object.entries(AGENT_ARM_ASSETS)) {
    const scene = parseGlbToThreeScene(path.join('public', entry.model));
    const report = fixAgentArmSleeveClipping(scene);
    const bareMeshes = [];
    const sleeveMeshes = [];
    scene.traverse((o) => {
      if (!o.isMesh) return;
      const name = o.material?.name || '';
      if (/bare_arm/i.test(name)) bareMeshes.push(o);
      else if (!/glove|hedge\s*maze|watch/i.test(name)) sleeveMeshes.push(o);
    });

    if (!sleeveMeshes.length) {
      // Sleeveless agents (ct-ricksaw, t-miami, t-silent-darryl): bare-arm geometry stays
      // 100% native (no shoulder extrusion that swings past the shoulder pivot during knife slashes).
      assert.equal(report.mode, 'none', `${id} should keep mode none`);
      assert.equal(report.culledTriangles, 0, `${id} must not cull triangles`);
      assert.equal(report.recessedVertices, 0, `${id} must not compress bare arm vertices`);
      assert.equal(report.extendedShoulderLoops, 0, `${id} must not extrude proximal shoulder loops`);
      assert.ok(bareMeshes.every((m) => m.visible), `${id} bare arm must stay visible`);
      continue;
    }

    if (['ct-sas', 'ct-ava', 'ct-syfers', 'ct-operator', 't-number-k'].includes(id)) {
      assert.equal(report.mode, 'full-sleeve-hide', `${id} should hide covered bare arm`);
      assert.equal(report.culledTriangles, 0, `${id} must not cull triangles`);
      assert.equal(report.recessedVertices, 0, `${id} must not compress vertices`);
      assert.equal(report.extendedShoulderLoops, 0, `${id} must not extrude sleeve shoulder loops`);
      assert.ok(bareMeshes.every((m) => !m.visible), `${id} bare arm must be hidden under full sleeve`);
      assert.ok(sleeveMeshes.every((m) => m.visible), `${id} sleeve must remain visible`);
    } else {
      // Short-sleeve agents (t-phoenix, t-enforcer): keep 100% of main bare-arm vertices &
      // triangles untouched (zero hollow gaps AND zero elbow/muscle compression), expand ONLY
      // the rolled sleeve radially outward, and never extrude shoulder stumps past the shoulder pivot.
      assert.equal(report.mode, 'short-sleeve-fit', `${id} should radially fit short sleeve`);
      assert.equal(report.culledTriangles, 0, `${id} must not delete main bare-arm triangles`);
      assert.equal(report.recessedVertices, 0, `${id} must not recess/compress bare-arm muscles`);
      assert.equal(report.extendedShoulderLoops, 0, `${id} must not extrude bare-arm shoulder loops`);
      const visibleBare = bareMeshes.filter((m) => m.visible);
      assert.equal(visibleBare.length, 1, `${id} should keep exactly 1 visible continuous bare arm mesh`);
      // Verify zero remaining bare_arm vertices poke outside the outer sleeve cloth
      // (excluding axial cuff-opening rim normals parallel to the arm axis).
      const sPos = sleeveMeshes[0].geometry.attributes.position;
      const sNorm = sleeveMeshes[0].geometry.attributes.normal;
      const bGeo = visibleBare[0].geometry;
      const bPos = bGeo.attributes.position;
      const used = new Set(bGeo.index.array);
      const project = buildSlopedArmAxes(visibleBare[0]);
      const outerSleeve = [];
      for (let j = 0; j < sPos.count; j++) {
        const sx = sPos.getX(j), sy = sPos.getY(j), sz = sPos.getZ(j);
        const snx = sNorm.getX(j), sny = sNorm.getY(j), snz = sNorm.getZ(j);
        const p = project(sx, sy, sz);
        const axialDot = Math.abs(snx * p.d[0] + sny * p.d[1] + snz * p.d[2]);
        const radialDot = snx * p.rx + sny * p.ry + snz * p.rz;
        if (axialDot <= 0.72 && radialDot >= 0.15) outerSleeve.push(j);
      }
      let pokes = 0;
      for (const v of used) {
        const bx = bPos.getX(v), by = bPos.getY(v), bz = bPos.getZ(v);
        let bestD2 = Infinity, bestJ = -1;
        for (const j of outerSleeve) {
          if ((sPos.getX(j) < 0) !== (bx < 0)) continue;
          const dx = sPos.getX(j) - bx, dy = sPos.getY(j) - by, dz = sPos.getZ(j) - bz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestD2) { bestD2 = d2; bestJ = j; }
        }
        if (bestJ >= 0 && Math.sqrt(bestD2) < 0.025) {
          const out = (bx - sPos.getX(bestJ)) * sNorm.getX(bestJ)
            + (by - sPos.getY(bestJ)) * sNorm.getY(bestJ)
            + (bz - sPos.getZ(bestJ)) * sNorm.getZ(bestJ);
          if (out > 0.0005) pokes++;
        }
      }
      assert.equal(pokes, 0, `${id} still has ${pokes} bare-arm vertices poking outside outer sleeve`);
    }
  }
});

// 4. Viewmodel vertical FOV uses CS2 4:3->vertical conversion (prevents exposing cut-off shoulder stumps)
test('viewmodel camera uses cs2FovToVertical(68) instead of raw 68 deg vertical FOV', () => {
  const vmSrc = fs.readFileSync(path.resolve('client/viewmodel.js'), 'utf8');
  assert.match(vmSrc, /cs2FovToVertical\(68\)/, 'client/viewmodel.js must convert CS2 viewmodel_fov 68 via cs2FovToVertical');
  assert.doesNotMatch(vmSrc, /camera\.fov\s*=\s*68\b/, 'client/viewmodel.js must not assign raw vertical fov 68');
  assert.doesNotMatch(vmSrc, /lerp\(\s*68\b/, 'client/viewmodel.js must not lerp from raw vertical fov 68');
});

// 5. Default CT/T knife light slashes must NEVER swing a shoulder stump across the camera
test('default CT/T knife light slashes keep proximal arm ends out of the camera frustum', async () => {
  const prevSelf = globalThis.self;
  const prevDoc = globalThis.document;
  const prevCib = globalThis.createImageBitmap;
  globalThis.self = globalThis;
  globalThis.document = { createElementNS: () => ({ getContext: () => null }) };
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  try {
    const loader = new GLTFLoader();
    const loadGlb = async (rel) => {
      const buf = fs.readFileSync(path.resolve('public', rel));
      return loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
    };
    const cases = [
      ['ct-sas', 'default-ct-vanilla', 'default_ct'],
      ['t-phoenix', 'default-t-vanilla', 'default_t'],
    ];
    for (const [agentId, skinId, family] of cases) {
      const armSrc = await loadGlb(AGENT_ARM_ASSETS[agentId].model);
      fixAgentArmSleeveClipping(armSrc.scene);
      const animSrc = await loadGlb(SKINS.find((s) => s.id === skinId).animation.model);
      const cam = new THREE.PerspectiveCamera(cs2FovToVertical(68), 16 / 9, 0.01, 50);
      const group = new THREE.Group();
      cam.add(group);
      const rig = new THREE.Group();
      rig.rotation.y = Math.PI;
      group.add(rig);
      const root = new THREE.Group();
      const arms = cloneSkeleton(armSrc.scene);
      root.add(arms);
      rig.add(root);
      const names = new Set();
      root.traverse((o) => names.add(o.name));
      const meshes = [];
      arms.traverse((o) => {
        if (o.isSkinnedMesh && o.visible && !/glove|watch/i.test(o.material?.name || '')) meshes.push(o);
      });
      const mixer = new THREE.AnimationMixer(root);
      const v = new THREE.Vector3();
      const p = new THREE.Vector3();

      for (const actKey of ['shoot', 'shoot2']) {
        const orig = animSrc.animations.find((a) => a.name === `${family}/${actKey}`);
        assert.ok(orig, `missing clip ${family}/${actKey}`);
        const clip = orig.clone();
        clip.tracks = clip.tracks.filter((t) => names.has(THREE.PropertyBinding.parseTrackName(t.name).nodeName));
        mixer.stopAllAction();
        const act = mixer.clipAction(clip);
        act.reset().setLoop(THREE.LoopOnce, 1);
        act.play();
        for (let step = 0; step <= 24; step++) {
          act.time = (clip.duration * step) / 24;
          mixer.update(0);
          cam.updateMatrixWorld(true);
          for (const m of meshes) {
            m.skeleton.update();
            const pos = m.geometry.attributes.position;
            for (let i = 0; i < pos.count; i++) {
              v.fromBufferAttribute(pos, i);
              if (Math.abs(v.x) > 0.25) continue;
              m.applyBoneTransform(i, v);
              v.applyMatrix4(m.matrixWorld);
              p.copy(v).project(cam);
              const inView = v.z < -0.005 && Math.abs(p.x) <= 0.95 && Math.abs(p.y) <= 0.90;
              assert.equal(
                inView,
                false,
                `${agentId} ${family}/${actKey} t=${act.time.toFixed(2)}s exposed proximal shoulder vertex (bindX=${pos.getX(i).toFixed(2)}, camZ=${v.z.toFixed(3)}, ndc=${p.x.toFixed(2)},${p.y.toFixed(2)})`
              );
            }
          }
        }
      }
    }
  } finally {
    globalThis.self = prevSelf;
    globalThis.document = prevDoc;
    globalThis.createImageBitmap = prevCib;
  }
});

// 5. Room / team modal stacks above pause & settings overlays and lockPointer closes sub-modals
test('room-menu z-index sits above pause/settings overlays and lockPointer closes roomMenu', () => {
  const roomCss = fs.readFileSync(path.resolve('client/room-menu.css'), 'utf8');
  const ifaceCss = fs.readFileSync(path.resolve('client/interface.css'), 'utf8');
  const mainJs = fs.readFileSync(path.resolve('client/main.js'), 'utf8');
  const roomZ = Number(roomCss.match(/#room-menu\s*\{[^}]*z-index\s*:\s*(\d+)/)?.[1]);
  const overlayZ = Number(ifaceCss.match(/\.overlay\s*\{[^}]*z-index\s*:\s*(\d+)/)?.[1]);
  const settingsZ = Number(ifaceCss.match(/\.settings-overlay\s*\{[^}]*z-index\s*:\s*(\d+)/)?.[1]);
  assert.ok(roomZ > overlayZ, `#room-menu z-index (${roomZ}) must exceed .overlay (${overlayZ})`);
  assert.ok(roomZ > settingsZ, `#room-menu z-index (${roomZ}) must exceed .settings-overlay (${settingsZ})`);
  assert.match(mainJs, /function closeBattleOverlays\(\)[\s\S]*?roomMenu\.element\.hidden\s*=\s*true/, 'closeBattleOverlays must close roomMenu so pointerGuard cannot deadlock returning to game');
  assert.match(mainJs, /async function lockPointer\([^)]*\)[\s\S]*?closeBattleOverlays\(\)/, 'lockPointer must close sub-modals via closeBattleOverlays before capturing input');
});

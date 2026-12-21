import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { BufferAttribute, BufferGeometry, MeshStandardMaterial, Scene, SkinnedMesh, Vector2, Vector3, Vector4 } from 'three';
import { loadGlove, prepareGloveGeometry } from '../client/glove-assets.js';
import {
  DEFAULT_GLOVE_ID,
  GLOVES,
  GLOVE_MODELS,
  getGlove,
  normalizeGloveId,
  listGloveBundleAssets,
} from '../shared/gloves.js';
import {
  encodeToyCloudSnapshot,
  decodeToyCloudSnapshot,
  readLocalSettingsSnapshot,
  applySettingsSnapshotToStorage,
} from '../shared/toy-cloud-codec.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC = path.join(ROOT, 'public');

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binOff = 20 + jsonLen;
  const binLen = binOff < buf.length ? buf.readUInt32LE(binOff) : 0;
  const bin = binLen ? buf.subarray(binOff + 8, binOff + 8 + binLen) : Buffer.alloc(0);
  return { gltf, bin };
}

function readGlbJson(filePath) {
  return readGlb(filePath).gltf;
}

function readMat4Accessor(gltf, bin, accIdx) {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out = [];
  for (let i = 0; i < acc.count; i++) {
    const m = new Array(16);
    for (let k = 0; k < 16; k++) m[k] = bin.readFloatLE(off + (i * 16 + k) * 4);
    out.push(m);
  }
  return out;
}

function mat4Mul(A, B) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += A[k * 4 + r] * B[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

function mat4Inv(M) {
  const a = Array.from({ length: 4 }, (_, r) => [
    M[r], M[4 + r], M[8 + r], M[12 + r],
    r === 0 ? 1 : 0, r === 1 ? 1 : 0, r === 2 ? 1 : 0, r === 3 ? 1 : 0,
  ]);
  for (let i = 0; i < 4; i++) {
    let piv = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[piv][i])) piv = r;
    [a[i], a[piv]] = [a[piv], a[i]];
    const d = a[i][i];
    for (let j = 0; j < 8; j++) a[i][j] /= d;
    for (let r = 0; r < 4; r++) {
      if (r === i) continue;
      const f = a[r][i];
      for (let j = 0; j < 8; j++) a[r][j] -= f * a[i][j];
    }
  }
  const out = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r][4 + c];
  return out;
}

test('all CS2 glove models, PBR textures, and previews exist on disk with exact SHA-256 and byte sizes', () => {
  assert.equal(normalizeGloveId('unknown-glove'), DEFAULT_GLOVE_ID);
  assert.ok(getGlove(DEFAULT_GLOVE_ID)?.builtin);
  assert.ok(GLOVES.length >= 8);

  const checkFile = (rel, expectedBytes, expectedSha) => {
    const full = path.join(PUBLIC, rel);
    assert.ok(fs.existsSync(full), `Missing glove asset: ${rel}`);
    const data = fs.readFileSync(full);
    if (expectedBytes) assert.equal(data.length, expectedBytes, `Byte mismatch for ${rel}`);
    if (expectedSha) {
      const sha = crypto.createHash('sha256').update(data).digest('hex');
      assert.equal(sha, expectedSha, `SHA-256 mismatch for ${rel}`);
    }
  };

  for (const model of Object.values(GLOVE_MODELS)) {
    if (model.builtin) continue;
    checkFile(model.model, model.bytes, model.sha256);
  }
  for (const glove of GLOVES) {
    assert.ok(GLOVE_MODELS[glove.modelType], `Unknown modelType ${glove.modelType}`);
    checkFile(glove.preview);
    if (!glove.builtin) {
      checkFile(glove.colorMap, glove.bytes, glove.sha256);
      if (glove.ormMap) checkFile(glove.ormMap, glove.ormBytes, glove.ormSha256);
      if (glove.normalMap) checkFile(glove.normalMap, glove.normalBytes, glove.normalSha256);
    }
  }

  const bundle = listGloveBundleAssets();
  assert.equal(bundle.models.length, 3);
  assert.equal(bundle.previews.length, GLOVES.length);
  assert.ok(bundle.textures.length >= 18);
});

test('standalone 3D glove GLBs match ct-sas weapon_arms bone names 1:1 and are meter-scaled', () => {
  const ctSas = readGlbJson(path.join(PUBLIC, 'assets/characters-cs2/arms/ct-sas.glb'));
  const armBones = new Set(ctSas.nodes.map((n) => n.name).filter(Boolean));

  for (const model of Object.values(GLOVE_MODELS)) {
    if (model.builtin) continue;
    const gltf = readGlbJson(path.join(PUBLIC, model.model));
    const skin = gltf.skins?.[0];
    assert.ok(skin && skin.joints.length >= 30, `${model.id} missing skin joints`);
    for (const ji of skin.joints) {
      const name = gltf.nodes[ji]?.name;
      assert.ok(armBones.has(name), `${model.id} joint "${name}" missing from ct-sas skeleton`);
    }
    const posAcc = gltf.accessors[gltf.meshes[0].primitives[0].attributes.POSITION];
    const maxCoord = Math.max(...posAcc.max.map(Math.abs), ...posAcc.min.map(Math.abs));
    assert.ok(maxCoord < 1.5, `${model.id} positions look unscaled (maxCoord=${maxCoord})`);
  }
});

test('standalone 3D glove GLBs align forearm twist IBMs cleanly to hand IBMs on both hands and textures use RepeatWrapping', () => {
  const ctSas = readGlb(path.join(PUBLIC, 'assets/characters-cs2/arms/ct-sas.glb'));
  const armIbms = readMat4Accessor(ctSas.gltf, ctSas.bin, ctSas.gltf.skins[0].inverseBindMatrices);
  const armBind = new Map();
  ctSas.gltf.skins[0].joints.forEach((ni, k) => {
    armBind.set(ctSas.gltf.nodes[ni].name.toLowerCase(), mat4Inv(armIbms[k]));
  });

  for (const model of Object.values(GLOVE_MODELS)) {
    if (model.builtin) continue;
    const { gltf, bin } = readGlb(path.join(PUBLIC, model.model));
    const skin = gltf.skins[0];
    const ibms = readMat4Accessor(gltf, bin, skin.inverseBindMatrices);
    const byName = new Map();
    skin.joints.forEach((ni, k) => byName.set(gltf.nodes[ni].name.toLowerCase(), ibms[k]));

    // Verify bind-pose wrist seam between hand_s and arm_lower_s_twist is < 1mm on BOTH left & right
    for (const side of ['l', 'r']) {
      const mh = mat4Mul(armBind.get(`hand_${side}`), byName.get(`hand_${side}`));
      const mt = mat4Mul(armBind.get(`arm_lower_${side}_twist`), byName.get(`arm_lower_${side}_twist`));
      let maxDiff = 0;
      for (let i = 0; i < 16; i++) maxDiff = Math.max(maxDiff, Math.abs(mh[i] - mt[i]));
      assert.ok(maxDiff < 1e-3, `${model.id} ${side} wrist seam mismatch (${maxDiff})`);
    }
  }

  // Right-hand Valve glove UVs live in [-1, 0], so glove texture loader must keep RepeatWrapping
  const loaderSrc = fs.readFileSync(path.join(ROOT, 'client/glove-assets.js'), 'utf8');
  assert.match(loaderSrc, /tex\.wrapS\s*=\s*THREE\.RepeatWrapping/);
  assert.match(loaderSrc, /tex\.wrapT\s*=\s*THREE\.RepeatWrapping/);
});

test('loaded glove lighting follows the surface and mirrored UVs on both hands', async (t) => {
  const { document, self, createImageBitmap, fetch } = globalThis;
  t.after(() => Object.assign(globalThis, { document, self, createImageBitmap, fetch }));
  globalThis.document = { baseURI: 'http://localhost/' };
  globalThis.self = globalThis;
  globalThis.createImageBitmap = async () => ({ width: 512, height: 512 });
  globalThis.fetch = async (url, options) => {
    const { protocol, pathname } = new URL(url);
    if (protocol === 'blob:') return fetch(url, options);
    if (pathname === '/download-config.json') return new Response(null, { status: 404 });
    return new Response(fs.readFileSync(path.join(PUBLIC, pathname)));
  };

  const models = new Map();
  for (const glove of GLOVES) {
    if (GLOVE_MODELS[glove.modelType].builtin) continue;
    const { model } = await loadGlove(glove.id);
    if (models.has(glove.modelType)) {
      assert.equal(model, models.get(glove.modelType), 'switching finish should reuse the fitted model');
      continue;
    }
    models.set(glove.modelType, model);
    let parts = 0;
    model.scene.traverse(({ isSkinnedMesh, geometry, material }) => {
      if (!isSkinnedMesh) return;
      parts++;
      const { position, normal, tangent, uv, skinWeight } = geometry.attributes;
      const weights = new Vector4();
      for (const vertex of new Set(geometry.index.array)) {
        weights.fromBufferAttribute(skinWeight, vertex);
        const { x, y, z, w } = weights;
        assert.ok(Math.min(x, y, z, w) >= 0 && Math.abs(x + y + z + w - 1) < 1e-5,
          material.name + ' invalid skin weights at vertex ' + vertex);
      }
      const point = i => new Vector3().fromBufferAttribute(position, i);
      const tex = i => new Vector2().fromBufferAttribute(uv, i);
      // Weight by surface area, so tiny seam triangles don't dominate the score.
      let area = 0, facing = 0, alongU = 0, handedness = 0;
      for (let i = 0; i < geometry.index.count; i += 3) {
        const tri = geometry.index.array.subarray(i, i + 3);
        const [a, b, c] = tri;
        const ab = point(b).sub(point(a)), ac = point(c).sub(point(a));
        const face = ab.clone().cross(ac), weight = face.length();
        const duv1 = tex(b).sub(tex(a)), duv2 = tex(c).sub(tex(a));
        const sign = Math.sign(duv1.cross(duv2));
        if (!sign) continue;
        const u = ab.multiplyScalar(duv2.y).addScaledVector(ac, -duv1.y).normalize().multiplyScalar(sign);
        for (const vertex of tri) {
          area += weight;
          facing += new Vector3().fromBufferAttribute(normal, vertex).dot(face);
          alongU += new Vector3().fromBufferAttribute(tangent, vertex).dot(u) * weight;
          handedness += tangent.getW(vertex) * sign * weight;
        }
      }
      const label = glove.id + ' ' + material.name;
      assert.ok(facing / area > 0.9, label + ' incorrect surface normals');
      assert.ok(alongU / area > 0.9, label + ' incorrect tangent direction');
      assert.ok(handedness / area > 0.9, label + ' incorrect UV handedness');
    });
    assert.ok(parts >= 2, glove.id + ' missing a hand');
  }
});

test('equipped glove persists cleanly through Toy Cloud codec round-trip', () => {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    readJSON: (k, fb = {}) => {
      try { return map.has(k) ? JSON.parse(map.get(k)) : fb; } catch { return fb; }
    },
  };
  storage.setItem('dust2.gloves.v1', JSON.stringify({ equipped: 'specialist-fade' }));
  const snap = readLocalSettingsSnapshot(storage, 500);
  assert.equal(snap.gloveId, 'specialist-fade');

  const encoded = encodeToyCloudSnapshot({
    progress: { uid: 'glove-test-u1', updatedAt: 100 },
    settings: snap,
  });
  const decoded = decodeToyCloudSnapshot(encoded, 'glove-test-u1');
  assert.equal(decoded.settings.gloveId, 'specialist-fade');

  const map2 = new Map();
  const storage2 = {
    getItem: (k) => (map2.has(k) ? map2.get(k) : null),
    setItem: (k, v) => map2.set(k, String(v)),
  };
  applySettingsSnapshotToStorage(storage2, decoded.settings);
  assert.deepEqual(JSON.parse(storage2.getItem('dust2.gloves.v1')), { equipped: 'specialist-fade' });
});

test('prepareGloveGeometry handles UV-less geometry without injecting undefined tangent attributes', () => {
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
  ]), 3));
  geom.setIndex([0, 1, 2]);
  const mesh = new SkinnedMesh(geom, new MeshStandardMaterial());
  const scene = new Scene();
  scene.add(mesh);

  prepareGloveGeometry(scene, 'slick');
  assert.ok(mesh.geometry.attributes.normal, 'normal attribute should be computed');
  assert.equal('tangent' in mesh.geometry.attributes, false, 'must not leave undefined tangent attribute');
  assert.equal(Object.values(mesh.geometry.attributes).every(Boolean), true, 'every geometry attribute must be defined');
});

test('build-toy-and-cdn skips gltfpack for glove models and guards against UV stripping', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts/build-toy-and-cdn.mjs'), 'utf8');
  assert.match(src, /if\s*\(\/\^assets\\\/gloves\\\/models\\\/\/\.test\(relPath\)\)\s*return\s*'skip';/);
  assert.match(src, /function\s+countGlbUvPrimitives\(/);
  assert.match(src, /candUvs\s*<\s*rawUvs/);
});

test('rebuilt Toy package glove GLBs preserve TEXCOORD_0 on every mesh primitive', (t) => {
  const toyGloveDir = path.join(ROOT, 'artifacts/deploy/toy-package/assets/gloves/models');
  if (!fs.existsSync(toyGloveDir)) {
    t.skip('toy-package not built on disk');
    return;
  }
  for (const name of ['specialist', 'slick', 'handwrap']) {
    const zstPath = path.join(toyGloveDir, `${name}.glb.zst.glb`);
    const rawPath = path.join(toyGloveDir, `${name}.glb`);
    const target = fs.existsSync(zstPath) ? zstPath : rawPath;
    assert.ok(fs.existsSync(target), `Missing bundled glove GLB: ${name}`);
    const fileBuf = fs.readFileSync(target);
    const glbBuf = target.endsWith('.zst.glb') ? zlib.zstdDecompressSync(fileBuf) : fileBuf;
    const jsonLen = glbBuf.readUInt32LE(12);
    const gltf = JSON.parse(glbBuf.subarray(20, 20 + jsonLen).toString('utf8'));
    assert.ok(Array.isArray(gltf.meshes) && gltf.meshes.length > 0, `${name} has no meshes`);
    for (const mesh of gltf.meshes) {
      for (const prim of mesh.primitives || []) {
        assert.notEqual(prim.attributes?.TEXCOORD_0, undefined, `${name} mesh "${mesh.name}" lost TEXCOORD_0`);
      }
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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

/**
 * Offline compiler: turns an upstream `v1.4.0-perf.8` map directory + `dist` companions
 * into a single self-contained `P8B1` binary (`render/map.p8b`) ready for Zstd-19 packing
 * inside the Bilibili Toy package (0 CDN).
 *
 * Usage:
 *   node scripts/maps/pack-perf8-map.mjs \
 *     --src=/path/to/perf8/maps-v1/de_dust2 \
 *     --companions=/path/to/perf8/dist-companions \
 *     --out=artifacts/performance-maps/maps-v1/de_dust2 \
 *     --map=de_dust2 \
 *     [--webp-q=75]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { flattenMapDocument } from '../../client/flat-map-materials.js';

function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const mapId = getArg('map', 'de_dust2');
const srcDir = path.resolve(getArg('src', ''));
const companionsDir = path.resolve(getArg('companions', ''));
const outDir = path.resolve(getArg('out', `artifacts/performance-maps/maps-v1/${mapId}`));
const webpQ = Math.max(40, Math.min(95, Number(getArg('webp-q', '75')) || 75));
const gltfpackBin = (() => {
  const explicit = getArg('gltfpack', '') || process.env.GLTFPACK || '';
  if (explicit) return explicit;
  try {
    const out = execFileSync('which', ['gltfpack'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out && fs.existsSync(out)) return out;
  } catch {}
  const out = execFileSync('npx', ['--yes', '-p', 'gltfpack', '-c', 'which gltfpack'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (out && fs.existsSync(out)) return out;
  throw new Error('Could not locate gltfpack binary. Pass --gltfpack=<path> or install gltfpack.');
})();

if (!fs.existsSync(path.join(srcDir, 'render/map.gltf'))) {
  throw new Error(`Missing render/map.gltf under ${srcDir}`);
}
const gltfpackLibPath = path.resolve(path.dirname(fs.realpathSync(gltfpackBin)), 'library.js');
const { pack: gltfpackPack } = await import(gltfpackLibPath);
async function runGltfpack(args, label) {
  const t0 = Date.now();
  const log = await gltfpackPack(args, {
    read: (p) => fs.readFileSync(p),
    write: (p, d) => fs.writeFileSync(p, d),
  });
  console.log(`[pack-perf8] gltfpack(${label}) done in ${Date.now() - t0}ms${log ? ' :: ' + log.trim().replace(/\n+/g, ' | ') : ''}`);
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const align4 = (n) => (n + 3) & ~3;
const mb = (n) => (n / 1e6).toFixed(3);

// Minimal valid 1x1 white PNG (used as dummy texture for gltfpack so TEXCOORD_0 & KHR_texture_transform stay intact).
const DUMMY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const work = fs.mkdtempSync(path.join(os.tmpdir(), `pack-perf8-${mapId}-`));
const dummyPngPath = path.join(work, 'dummy.png');
fs.writeFileSync(dummyPngPath, DUMMY_PNG);

function reencodeWebps(tasks, quality) {
  const manifestPath = path.join(work, 'webp-jobs.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ quality, tasks }));
  const py = `
import json, os
from pathlib import Path
from PIL import Image
cfg = json.loads(Path(${JSON.stringify(manifestPath)}).read_text())
q = cfg["quality"]
for job in cfg["tasks"]:
    src, dst = Path(job["src"]), Path(job["dst"])
    im = Image.open(src)
    mode = "RGBA" if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info) else "RGB"
    im = im.convert(mode)
    im.save(dst, "WEBP", quality=q, method=6)
    if dst.stat().st_size >= src.stat().st_size:
        dst.write_bytes(src.read_bytes())
`;
  execFileSync('python3', ['-c', py], { stdio: 'inherit' });
}

function readAccessorArray(doc, bin, accIdx) {
  const acc = doc.accessors[accIdx];
  const bv = doc.bufferViews[acc.bufferView];
  const nComp = acc.type === 'VEC4' ? 4 : acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : 1;
  const count = acc.count * nComp;
  const byteOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || 0;
  const Ctor = {
    5120: Int8Array,
    5121: Uint8Array,
    5122: Int16Array,
    5123: Uint16Array,
    5125: Uint32Array,
    5126: Float32Array,
  }[acc.componentType];
  if (!stride || stride === nComp * Ctor.BYTES_PER_ELEMENT) {
    return new Ctor(bin.buffer.slice(bin.byteOffset + byteOffset, bin.byteOffset + byteOffset + count * Ctor.BYTES_PER_ELEMENT));
  }
  const out = new Ctor(count);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < acc.count; i++) {
    const base = byteOffset + i * stride;
    for (let c = 0; c < nComp; c++) {
      const off = base + c * Ctor.BYTES_PER_ELEMENT;
      if (Ctor === Float32Array) out[i * nComp + c] = dv.getFloat32(off, true);
      else if (Ctor === Uint32Array) out[i * nComp + c] = dv.getUint32(off, true);
      else if (Ctor === Uint16Array) out[i * nComp + c] = dv.getUint16(off, true);
      else if (Ctor === Int16Array) out[i * nComp + c] = dv.getInt16(off, true);
      else if (Ctor === Uint8Array) out[i * nComp + c] = dv.getUint8(off);
      else if (Ctor === Int8Array) out[i * nComp + c] = dv.getInt8(off);
    }
  }
  return out;
}

function readNodeWorldMatrices(doc) {
  const parents = new Array(doc.nodes.length).fill(-1);
  for (let i = 0; i < doc.nodes.length; i++) {
    for (const ch of doc.nodes[i].children || []) parents[ch] = i;
  }
  const locals = doc.nodes.map((node) => {
    const m = new THREE.Matrix4();
    if (node.matrix) {
      m.fromArray(node.matrix);
    } else {
      const t = node.translation ? new THREE.Vector3(...node.translation) : new THREE.Vector3();
      const q = node.rotation ? new THREE.Quaternion(...node.rotation) : new THREE.Quaternion();
      const s = node.scale ? new THREE.Vector3(...node.scale) : new THREE.Vector3(1, 1, 1);
      m.compose(t, q, s);
    }
    return m;
  });
  const cache = new Array(doc.nodes.length).fill(null);
  const rootRot = new THREE.Matrix4().makeRotationY(Math.PI / 2);
  const resolve = (i) => {
    if (cache[i]) return cache[i];
    const p = parents[i];
    const parentMat = p >= 0 ? resolve(p) : rootRot;
    const wm = parentMat.clone().multiply(locals[i]);
    cache[i] = wm;
    return wm;
  };
  return doc.nodes.map((_, i) => resolve(i));
}

async function collectReservedAlphaBytes(doc, bin) {
  await MeshoptDecoder.ready;
  const decodedViews = new Map();
  const getViewBytes = (bvIdx) => {
    if (decodedViews.has(bvIdx)) return decodedViews.get(bvIdx);
    const bv = doc.bufferViews[bvIdx];
    const ext = bv.extensions?.EXT_meshopt_compression;
    if (!ext) {
      const slice = bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
      decodedViews.set(bvIdx, slice);
      return slice;
    }
    const target = new Uint8Array(ext.count * ext.byteStride);
    const source = bin.subarray(ext.byteOffset || 0, (ext.byteOffset || 0) + ext.byteLength);
    MeshoptDecoder.decodeGltfBuffer(
      target,
      ext.count,
      ext.byteStride,
      source,
      ext.mode,
      ext.filter || 'NONE',
    );
    decodedViews.set(bvIdx, target);
    return target;
  };
  const set = new Set();
  for (const m of doc.meshes || []) {
    for (const p of m.primitives || []) {
      if (p.attributes?.COLOR_0 === undefined) continue;
      const acc = doc.accessors[p.attributes.COLOR_0];
      if (acc.type !== 'VEC4' || acc.componentType !== 5121) continue;
      const bv = doc.bufferViews[acc.bufferView];
      const viewBytes = getViewBytes(acc.bufferView);
      const stride = bv.byteStride || 4;
      const start = acc.byteOffset || 0;
      if (p.indices !== undefined) {
        const iAcc = doc.accessors[p.indices];
        const iBv = doc.bufferViews[iAcc.bufferView];
        const iBytes = getViewBytes(iAcc.bufferView);
        const iStart = iAcc.byteOffset || 0;
        const iStep = iAcc.componentType === 5125 ? 4 : iAcc.componentType === 5123 ? 2 : 1;
        const dv = new DataView(iBytes.buffer, iBytes.byteOffset + iStart, iAcc.count * iStep);
        const iStride = iBv.byteStride || iStep;
        for (let k = 0; k < iAcc.count; k++) {
          const vi = iStep === 4 ? dv.getUint32(k * iStride, true) : iStep === 2 ? dv.getUint16(k * iStride, true) : dv.getUint8(k * iStride);
          const a = viewBytes[start + vi * stride + 3];
          if ((a >= 90 && a <= 137) || (a >= 251 && a <= 254)) set.add(a);
        }
      } else {
        for (let i = 0; i < acc.count; i++) {
          const a = viewBytes[start + i * stride + 3];
          if ((a >= 90 && a <= 137) || (a >= 251 && a <= 254)) set.add(a);
        }
      }
    }
  }
  return set;
}

function parseGlb(buf) {
  const jsonLen = buf.readUInt32LE(12);
  const doc = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binOff = 20 + jsonLen + 8;
  const binLen = buf.readUInt32LE(20 + jsonLen);
  const bin = buf.subarray(binOff, binOff + binLen);
  return { doc, bin };
}

function buildGlb(doc, bin) {
  let jsonBuf = Buffer.from(JSON.stringify(doc), 'utf8');
  const jPad = align4(jsonBuf.length) - jsonBuf.length;
  if (jPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jPad, 0x20)]);
  const bPad = align4(bin.length) - bin.length;
  const binPadded = bPad ? Buffer.concat([bin, Buffer.alloc(bPad)]) : bin;
  const total = 12 + 8 + jsonBuf.length + 8 + binPadded.length;
  const hdr = Buffer.alloc(12);
  hdr.writeUInt32LE(0x46546c67, 0);
  hdr.writeUInt32LE(2, 4);
  hdr.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jsonBuf.length, 0);
  jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(binPadded.length, 0);
  bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([hdr, jh, jsonBuf, bh, binPadded]);
}

function addMinMax3(arr) {
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < arr.length; i += 3) {
    if (arr[i] < mn[0]) mn[0] = arr[i];
    if (arr[i] > mx[0]) mx[0] = arr[i];
    if (arr[i + 1] < mn[1]) mn[1] = arr[i + 1];
    if (arr[i + 1] > mx[1]) mx[1] = arr[i + 1];
    if (arr[i + 2] < mn[2]) mn[2] = arr[i + 2];
    if (arr[i + 2] > mx[2]) mx[2] = arr[i + 2];
  }
  return { min: mn, max: mx };
}

try {
  // 1. Read upstream render/map.gltf & render/map.bin
  const gltfPath = path.join(srcDir, 'render/map.gltf');
  const binPath = path.join(srcDir, 'render/map.bin');
  const origDoc = JSON.parse(fs.readFileSync(gltfPath, 'utf8'));
  const origBin = fs.readFileSync(binPath);
  const atelier = origDoc.extras?.atelier;
  if (!atelier || atelier.id !== mapId) throw new Error(`Missing extras.atelier for ${mapId}`);
  const layout = origDoc.extras.reviewedSource;

  // Extract trailing atelier payloads
  const tv = origDoc.bufferViews[atelier.tileView];
  const sv = origDoc.bufferViews[atelier.sunView];
  const av = origDoc.bufferViews[atelier.ambientView];
  const tileOrigPath = path.join(work, 'tile_orig.webp');
  const tileOptPath = path.join(work, 'tile_opt.webp');
  fs.writeFileSync(tileOrigPath, origBin.subarray(tv.byteOffset, tv.byteOffset + tv.byteLength));
  const sunRaw = zlib.gunzipSync(origBin.subarray(sv.byteOffset, sv.byteOffset + sv.byteLength));
  const ambientRaw = zlib.gunzipSync(origBin.subarray(av.byteOffset, av.byteOffset + av.byteLength));

  // Flatten document identically to runtime (authoredColors: true) BEFORE stripping trailing views
  const flatDoc = structuredClone(origDoc);
  flattenMapDocument(flatDoc, { authoredColors: true });

  // Strip trailing 3 atelier bufferViews & compute max mesh binary offset
  const baseBinEnd = Math.max(
    ...flatDoc.bufferViews
      .slice(0, flatDoc.bufferViews.length - 3)
      .map((v) => (v.byteOffset || 0) + v.byteLength),
  );
  flatDoc.bufferViews = flatDoc.bufferViews.slice(0, flatDoc.bufferViews.length - 3);
  const baseBinChunks = [Buffer.from(origBin.subarray(0, baseBinEnd))];
  let baseBinLen = baseBinEnd;
  function appendBase(typedArr) {
    const b = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const pad = align4(baseBinLen) - baseBinLen;
    if (pad) {
      baseBinChunks.push(Buffer.alloc(pad));
      baseBinLen += pad;
    }
    const bvIdx = flatDoc.bufferViews.length;
    flatDoc.bufferViews.push({ buffer: 0, byteOffset: baseBinLen, byteLength: b.length });
    baseBinChunks.push(b);
    baseBinLen += b.length;
    return bvIdx;
  }

  // 2. Read MRF1 companion binary + grounding + reflections
  const compFiles = fs.readdirSync(companionsDir).filter((f) => f.startsWith(`${mapId}-`));
  const isMrf1File = (name) => {
    const p = path.join(companionsDir, name);
    const fd = fs.openSync(p, 'r');
    try {
      const head = Buffer.alloc(4);
      fs.readSync(fd, head, 0, 4, 0);
      return head.toString('ascii') === 'MRF1';
    } finally {
      fs.closeSync(fd);
    }
  };
  const repairFile = compFiles.find((f) => f.endsWith('.bin') && isMrf1File(f));
  const groundingFile = compFiles.find((f) => f.endsWith('.bin') && f !== repairFile);
  const reflCandidates = compFiles.filter((f) => f.endsWith('.webp') && fs.statSync(path.join(companionsDir, f)).size < 45_000);
  // Find the 768x256 reflection strip specifically via Python Pillow check
  const reflFile = (() => {
    const py = `
import json
from pathlib import Path
from PIL import Image
d = Path(${JSON.stringify(companionsDir)})
for name in ${JSON.stringify(reflCandidates)}:
    im = Image.open(d / name)
    if im.size == (768, 256):
        print(name)
        break
`;
    const out = execFileSync('python3', ['-c', py], { encoding: 'utf8' }).trim();
    return out || null;
  })();
  if (!repairFile) throw new Error(`Missing MRF1 repair .bin for ${mapId} in ${companionsDir}`);
  const repairRawBuf = fs.readFileSync(path.join(companionsDir, repairFile));
  const raw = zlib.gunzipSync(repairRawBuf.subarray(8));
  const nHdr = raw.readUInt32LE(0);
  const hdr = JSON.parse(raw.subarray(4, 4 + nHdr).toString('utf8'));
  let at = 4 + align4(nHdr);
  function take(Type, len) {
    const bytes = Type.BYTES_PER_ELEMENT * len;
    const out = new Type(raw.buffer.slice(raw.byteOffset + at, raw.byteOffset + at + bytes));
    at += bytes;
    return out;
  }

  // 3. Bake MRF1 `edits` + `surfaces` directly into flatDoc!
  const worldMats = readNodeWorldMatrices(flatDoc);
  const edits = hdr.edits || [];
  let totalRemoved = 0;
  for (const [nodeIdx, nv, nf, deleted, paint] of edits) {
    const node = flatDoc.nodes[nodeIdx];
    const prim = flatDoc.meshes[node.mesh].primitives[0];
    const drop = take(Uint16Array, deleted);
    const paintBytes = paint ? take(Uint8Array, 4 * nv) : null;
    if (deleted > 0) {
      const origIdx = readAccessorArray(flatDoc, baseBinChunks[0], prim.indices);
      if (origIdx.length !== nf * 3) throw new Error(`Edit index count mismatch on ${node.name}`);
      const kept = new Uint32Array(origIdx.length - deleted * 3);
      let dst = 0, src = 0;
      for (const face of drop) {
        const stop = face * 3;
        kept.set(origIdx.subarray(src, stop), dst);
        dst += stop - src;
        src = stop + 3;
      }
      kept.set(origIdx.subarray(src), dst);
      const use16 = origIdx instanceof Uint16Array;
      const outIdx = use16 ? Uint16Array.from(kept) : kept;
      const bv = appendBase(outIdx);
      prim.indices = flatDoc.accessors.length;
      flatDoc.accessors.push({ bufferView: bv, componentType: use16 ? 5123 : 5125, count: outIdx.length, type: 'SCALAR' });
      totalRemoved += deleted;
    }
    if (paintBytes) {
      const bv = appendBase(paintBytes);
      prim.attributes.COLOR_0 = flatDoc.accessors.length;
      flatDoc.accessors.push({ bufferView: bv, componentType: 5121, count: nv, type: 'VEC4', normalized: true });
    }
  }

  const paintSurfaces = hdr.paint || [];
  const tempV = new THREE.Vector3();
  for (const [nodeIdx, nv, nf, cnt, faces] of paintSurfaces) {
    const node = flatDoc.nodes[nodeIdx];
    const prim = flatDoc.meshes[node.mesh].primitives[0];
    const posI32 = take(Int32Array, cnt * 3);
    const uvF32 = take(Float32Array, cnt * 2);
    const colU8 = take(Uint8Array, cnt * 4);
    const idxU16 = take(Uint16Array, faces * 3);
    const inv = worldMats[nodeIdx].clone().invert();
    const posF32 = new Float32Array(cnt * 3);
    for (let i = 0; i < cnt * 3; i += 3) {
      tempV.set(posI32[i], posI32[i + 1], posI32[i + 2]).multiplyScalar(0.001).applyMatrix4(inv);
      posF32[i] = tempV.x;
      posF32[i + 1] = tempV.y;
      posF32[i + 2] = tempV.z;
    }
    const mm = addMinMax3(posF32);
    const pBv = appendBase(posF32);
    prim.attributes.POSITION = flatDoc.accessors.length;
    flatDoc.accessors.push({ bufferView: pBv, componentType: 5126, count: cnt, type: 'VEC3', min: mm.min, max: mm.max });
    const uBv = appendBase(uvF32);
    prim.attributes.TEXCOORD_0 = flatDoc.accessors.length;
    flatDoc.accessors.push({ bufferView: uBv, componentType: 5126, count: cnt, type: 'VEC2' });
    const cBv = appendBase(colU8);
    prim.attributes.COLOR_0 = flatDoc.accessors.length;
    flatDoc.accessors.push({ bufferView: cBv, componentType: 5121, count: cnt, type: 'VEC4', normalized: true });
    const iBv = appendBase(idxU16);
    prim.indices = flatDoc.accessors.length;
    flatDoc.accessors.push({ bufferView: iBv, componentType: 5123, count: faces * 3, type: 'SCALAR' });
    totalRemoved += nf;
    void nv;
  }

  // Bake each non-shared leaf mesh node's local transform into uniform metre-space Float32 POSITIONs.
  // Without this, gltfpack's global position quantization grid gets multiplied by upstream tile node scales
  // (up to 85.6 m!), blowing up vertex error to 23-80 cm and breaking atLit()'s 4.8 cm shadow tolerance.
  const meshRefCounts = new Map();
  for (const n of flatDoc.nodes || []) {
    if (n.mesh !== undefined) meshRefCounts.set(n.mesh, (meshRefCounts.get(n.mesh) || 0) + 1);
  }
  const preBakeBin = Buffer.concat(baseBinChunks);
  const normDivisor = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
  const bakeV = new THREE.Vector3();
  const bakeN = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();
  let bakedNodeCount = 0;
  for (const node of flatDoc.nodes || []) {
    if (node.mesh === undefined || node.children?.length) continue;
    if ((meshRefCounts.get(node.mesh) || 0) !== 1) continue;
    if (!node.matrix && !node.translation && !node.rotation && !node.scale) continue;
    const mat = new THREE.Matrix4();
    if (node.matrix) {
      mat.fromArray(node.matrix);
    } else {
      const t = node.translation ? new THREE.Vector3(...node.translation) : new THREE.Vector3();
      const q = node.rotation ? new THREE.Quaternion(...node.rotation) : new THREE.Quaternion();
      const s = node.scale ? new THREE.Vector3(...node.scale) : new THREE.Vector3(1, 1, 1);
      mat.compose(t, q, s);
    }
    const mesh = flatDoc.meshes[node.mesh];
    for (const prim of mesh.primitives || []) {
      if (prim.attributes?.POSITION !== undefined) {
        const pAcc = flatDoc.accessors[prim.attributes.POSITION];
        const rawPos = readAccessorArray(flatDoc, preBakeBin, prim.attributes.POSITION);
        const div = pAcc.normalized ? (normDivisor[pAcc.componentType] || 1) : 1;
        const outPos = new Float32Array(pAcc.count * 3);
        for (let i = 0; i < outPos.length; i += 3) {
          bakeV.set(rawPos[i] / div, rawPos[i + 1] / div, rawPos[i + 2] / div).applyMatrix4(mat);
          outPos[i] = bakeV.x;
          outPos[i + 1] = bakeV.y;
          outPos[i + 2] = bakeV.z;
        }
        const mm = addMinMax3(outPos);
        const bv = appendBase(outPos);
        prim.attributes.POSITION = flatDoc.accessors.length;
        flatDoc.accessors.push({ bufferView: bv, componentType: 5126, count: pAcc.count, type: 'VEC3', min: mm.min, max: mm.max });
      }
      if (prim.attributes?.NORMAL !== undefined) {
        const nAcc = flatDoc.accessors[prim.attributes.NORMAL];
        const rawNor = readAccessorArray(flatDoc, preBakeBin, prim.attributes.NORMAL);
        const div = nAcc.normalized ? (normDivisor[nAcc.componentType] || 1) : 1;
        normalMat.getNormalMatrix(mat);
        const outNor = new Float32Array(nAcc.count * 3);
        for (let i = 0; i < outNor.length; i += 3) {
          bakeN.set(rawNor[i] / div, rawNor[i + 1] / div, rawNor[i + 2] / div).applyMatrix3(normalMat).normalize();
          outNor[i] = bakeN.x;
          outNor[i + 1] = bakeN.y;
          outNor[i + 2] = bakeN.z;
        }
        const bv = appendBase(outNor);
        prim.attributes.NORMAL = flatDoc.accessors.length;
        flatDoc.accessors.push({ bufferView: bv, componentType: 5126, count: nAcc.count, type: 'VEC3' });
      }
    }
    delete node.matrix;
    delete node.translation;
    delete node.rotation;
    delete node.scale;
    bakedNodeCount++;
  }
  console.log(`[pack-perf8] baked ${bakedNodeCount} leaf node transforms into metre space`);

  const baseFullBin = Buffer.concat(baseBinChunks);
  flatDoc.buffers = [{ uri: 'base_raw.bin', byteLength: baseBinLen }];
  const origAlphas = await collectReservedAlphaBytes(flatDoc, baseFullBin);

  // Save original material/image/texture metadata keyed by deterministic unique material name `mat_${i}`
  const savedMaterials = new Map();
  const origImages = structuredClone(flatDoc.images || []);
  const origTextures = structuredClone(flatDoc.textures || []);
  const origSamplers = structuredClone(flatDoc.samplers || []);
  const origExtUsed = structuredClone(flatDoc.extensionsUsed || []);

  // Replace materials with clean gltfpack-friendly entries pointing to 1x1 dummy.png (keeps TEXCOORD_0 + KHR_texture_transform!)
  // Also alias custom `_ATPROFILE` -> `COLOR_1` before writing base_raw.gltf so gltfpack `-kv` keeps it intact.
  let aliasedAtProfile = false;
  for (const m of flatDoc.meshes || []) {
    for (const p of m.primitives || []) {
      if (p.attributes?._ATPROFILE !== undefined && p.attributes.COLOR_1 === undefined) {
        p.attributes.COLOR_1 = p.attributes._ATPROFILE;
        delete p.attributes._ATPROFILE;
        aliasedAtProfile = true;
      }
    }
  }
  flatDoc.images = [{ uri: 'dummy.png' }];
  flatDoc.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
  flatDoc.textures = [{ source: 0, sampler: 0 }];
  for (let i = 0; i < (flatDoc.materials || []).length; i++) {
    const m = flatDoc.materials[i];
    const name = `mat_${i}`;
    savedMaterials.set(name, structuredClone({ ...m, name }));
    const keepTex = m.pbrMetallicRoughness?.baseColorTexture;
    m.name = name;
    if (keepTex) {
      m.pbrMetallicRoughness.baseColorTexture = {
        index: 0,
        ...(keepTex.texCoord !== undefined ? { texCoord: keepTex.texCoord } : {}),
        ...(keepTex.extensions ? { extensions: structuredClone(keepTex.extensions) } : {}),
      };
    }
    delete m.extras;
  }
  const baseWorkDir = path.join(work, 'base');
  fs.mkdirSync(baseWorkDir, { recursive: true });
  fs.copyFileSync(dummyPngPath, path.join(baseWorkDir, 'dummy.png'));
  fs.writeFileSync(path.join(baseWorkDir, 'base_raw.bin'), baseFullBin);
  fs.writeFileSync(path.join(baseWorkDir, 'base_raw.gltf'), JSON.stringify(flatDoc));

  const baseCcPath = path.join(baseWorkDir, 'base_cc.glb');
  await runGltfpack(['-i', path.join(baseWorkDir, 'base_raw.gltf'), '-o', baseCcPath, '-cc', '-vp', '16', '-km', '-kn', '-kv'], `${mapId}:base`);

  // Restore exact material extras, extensions, textures, images & samplers into base_cc.glb JSON chunk
  const parsedBase = parseGlb(fs.readFileSync(baseCcPath));
  const outDoc = parsedBase.doc;
  if (aliasedAtProfile) {
    for (const m of outDoc.meshes || []) {
      for (const p of m.primitives || []) {
        if (p.attributes?.COLOR_1 !== undefined && p.attributes._ATPROFILE === undefined) {
          p.attributes._ATPROFILE = p.attributes.COLOR_1;
          delete p.attributes.COLOR_1;
        }
      }
    }
  }
  outDoc.images = origImages;
  outDoc.textures = origTextures;
  if (origSamplers.length) outDoc.samplers = origSamplers;
  const extSet = new Set([...(outDoc.extensionsUsed || []), ...origExtUsed]);
  outDoc.extensionsUsed = [...extSet];
  for (const m of outDoc.materials || []) {
    const orig = savedMaterials.get(m.name);
    if (!orig) continue;
    // Preserve any KHR_texture_transform scale/offset that gltfpack added when quantizing TEXCOORD_0!
    const qTexExt = m.pbrMetallicRoughness?.baseColorTexture?.extensions?.KHR_texture_transform;
    const origTex = orig.pbrMetallicRoughness?.baseColorTexture;
    if (orig.extras) m.extras = orig.extras;
    if (orig.extensions) m.extensions = orig.extensions;
    if (orig.alphaMode) m.alphaMode = orig.alphaMode;
    if (orig.alphaCutoff !== undefined) m.alphaCutoff = orig.alphaCutoff;
    if (orig.doubleSided !== undefined) m.doubleSided = orig.doubleSided;
    if (orig.pbrMetallicRoughness?.baseColorFactor) {
      m.pbrMetallicRoughness = { ...(m.pbrMetallicRoughness || {}), baseColorFactor: orig.pbrMetallicRoughness.baseColorFactor };
    }
    if (origTex) {
      const merged = structuredClone(origTex);
      if (qTexExt) {
        merged.extensions = { ...(merged.extensions || {}), KHR_texture_transform: qTexExt };
        if (!outDoc.extensionsUsed.includes('KHR_texture_transform')) outDoc.extensionsUsed.push('KHR_texture_transform');
      }
      m.pbrMetallicRoughness = { ...(m.pbrMetallicRoughness || {}), baseColorTexture: merged };
    }
  }

  // Verify COLOR_0 reserved alpha bytes survived gltfpack -cc intact!
  const outAlphas = await collectReservedAlphaBytes(outDoc, parsedBase.bin);
  const missingAlphas = [...origAlphas].filter((v) => !outAlphas.has(v));
  if (missingAlphas.length) {
    throw new Error(`gltfpack altered reserved COLOR_0 alpha tags: missing ${missingAlphas.join(',')}`);
  }
  const baseGlbBuf = buildGlb(outDoc, parsedBase.bin);
  console.log(`[pack-perf8] baseGlb: ${mb(baseGlbBuf.length)} MB (verified ${origAlphas.size} reserved alpha tags intact)`);

  // 4. Export MRF1 `cells` into cells_raw.gltf -> gltfpack -cc -km -kn
  const rootInv = new THREE.Matrix4().makeRotationY(Math.PI / 2).invert();
  const cellBinChunks = [];
  let cellBinLen = 0;
  const cellBvs = [];
  const cellAccs = [];
  const cellMeshes = [];
  const cellNodes = [];
  const cellsMeta = [];
  let totalCellVerts = 0;
  let totalCellTris = 0;

  function appendCell(typedArr) {
    const b = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const pad = align4(cellBinLen) - cellBinLen;
    if (pad) {
      cellBinChunks.push(Buffer.alloc(pad));
      cellBinLen += pad;
    }
    const bvIdx = cellBvs.length;
    cellBvs.push({ buffer: 0, byteOffset: cellBinLen, byteLength: b.length });
    cellBinChunks.push(b);
    cellBinLen += b.length;
    return bvIdx;
  }

  function pushCellPart({ kind, slot, sheetLayer, posF32, rgbaU8, uvF32, idxU16, box }) {
    const order = cellsMeta.length;
    const meshName = `c_${order}`;
    const mm = addMinMax3(posF32);
    const pBv = appendCell(posF32);
    const pAcc = cellAccs.length;
    cellAccs.push({ bufferView: pBv, componentType: 5126, count: posF32.length / 3, type: 'VEC3', min: mm.min, max: mm.max });
    const cBv = appendCell(rgbaU8);
    const cAcc = cellAccs.length;
    cellAccs.push({ bufferView: cBv, componentType: 5121, count: rgbaU8.length / 4, type: 'VEC4', normalized: true });
    const attrs = { POSITION: pAcc, COLOR_0: cAcc };
    let matIdx = 0;
    if (uvF32) {
      const uBv = appendCell(uvF32);
      const uAcc = cellAccs.length;
      cellAccs.push({ bufferView: uBv, componentType: 5126, count: uvF32.length / 2, type: 'VEC2' });
      attrs.TEXCOORD_0 = uAcc;
      matIdx = 1;
    }
    const iBv = appendCell(idxU16);
    const iAcc = cellAccs.length;
    cellAccs.push({ bufferView: iBv, componentType: 5123, count: idxU16.length, type: 'SCALAR' });
    const mIdx = cellMeshes.length;
    cellMeshes.push({ name: meshName, primitives: [{ attributes: attrs, indices: iAcc, material: matIdx }] });
    cellNodes.push({ name: meshName, mesh: mIdx });
    cellsMeta.push({ order, meshName, kind, slot, sheetLayer, box });
  }

  const hdrCells = hdr.cells || [];
  for (let slot = 0; slot < hdrCells.length; slot++) {
    const [kind, x, y, z, step, nv, nf] = hdrCells[slot];
    const precise = kind === 1 && step === 0 && x === 0 && y === 0 && z === 0;
    const rawPos = precise ? take(Float32Array, nv * 3) : take(Uint16Array, nv * 3);
    const rgba = take(Uint8Array, nv * 4);
    const idx = take(Uint16Array, nf * 3);
    const uv3 = kind >= 4 ? take(Uint16Array, nv * 3) : null;
    totalCellVerts += nv;
    totalCellTris += nf;

    const posF = new Float32Array(nv * 3);
    const box = new THREE.Box3();
    for (let j = 0; j < nv; j++) {
      const k = j * 3;
      if (precise) tempV.fromArray(rawPos, k);
      else tempV.set((x + step * rawPos[k]) * 0.001, (y + step * rawPos[k + 1]) * 0.001, (z + step * rawPos[k + 2]) * 0.001);
      box.expandByPoint(tempV);
      tempV.applyMatrix4(rootInv).toArray(posF, k);
    }
    box.expandByScalar(0.03);
    const boxArr = [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];

    if (!uv3) {
      pushCellPart({ kind, slot, sheetLayer: -1, posF32: posF, rgbaU8: rgba, uvF32: null, idxU16: idx, box: boxArr });
    } else {
      // Split cell triangles by sheetLayer (uv3[3*v+2]) so each sub-mesh has a single uniform sheetLayer!
      const byLayer = new Map();
      for (let t = 0; t < nf * 3; t += 3) {
        const layer = uv3[idx[t] * 3 + 2];
        let list = byLayer.get(layer);
        if (!list) { list = []; byLayer.set(layer, list); }
        list.push(idx[t], idx[t + 1], idx[t + 2]);
      }
      for (const [layer, triList] of byLayer.entries()) {
        const remap = new Map();
        const subPos = [];
        const subRgba = [];
        const subUv = [];
        const subIdx = new Uint16Array(triList.length);
        for (let k = 0; k < triList.length; k++) {
          const oldV = triList[k];
          let newV = remap.get(oldV);
          if (newV === undefined) {
            newV = remap.size;
            remap.set(oldV, newV);
            subPos.push(posF[oldV * 3], posF[oldV * 3 + 1], posF[oldV * 3 + 2]);
            subRgba.push(rgba[oldV * 4], rgba[oldV * 4 + 1], rgba[oldV * 4 + 2], rgba[oldV * 4 + 3]);
            subUv.push(uv3[oldV * 3] / 4096, uv3[oldV * 3 + 1] / 4096);
          }
          subIdx[k] = newV;
        }
        pushCellPart({
          kind,
          slot,
          sheetLayer: layer,
          posF32: new Float32Array(subPos),
          rgbaU8: new Uint8Array(subRgba),
          uvF32: new Float32Array(subUv),
          idxU16: subIdx,
          box: boxArr,
        });
      }
    }
  }

  let zonesKeysBuf = Buffer.alloc(0);
  let zonesBitsBuf = Buffer.alloc(0);
  let zonesCount = 0;
  let zoneStride = 0;
  if (hdr.zones) {
    zonesCount = hdr.zones.length;
    zoneStride = (hdrCells.length + 7) >> 3;
    const keys = new Int32Array(hdr.zones);
    zonesKeysBuf = Buffer.from(keys.buffer);
    zonesBitsBuf = Buffer.from(take(Uint8Array, zonesCount * zoneStride));
  }
  const [sheetSide = 0, sheetLayers = 0, sheetBytes = 0] = hdr.sheets || [];
  const sheetsOrigPath = path.join(work, 'sheets_orig.webp');
  const sheetsOptPath = path.join(work, 'sheets_opt.webp');
  if (sheetLayers) {
    fs.writeFileSync(sheetsOrigPath, take(Uint8Array, sheetBytes));
  }

  const cellsWorkDir = path.join(work, 'cells');
  fs.mkdirSync(cellsWorkDir, { recursive: true });
  fs.copyFileSync(dummyPngPath, path.join(cellsWorkDir, 'dummy.png'));
  const cellsGltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: cellNodes.map((_, i) => i) }],
    nodes: cellNodes,
    meshes: cellMeshes,
    images: [{ uri: 'dummy.png' }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
    textures: [{ source: 0, sampler: 0 }],
    materials: [
      { name: 'cell_solid', pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 1 } },
      { name: 'cell_uv', pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 1, baseColorTexture: { index: 0 } } },
    ],
    accessors: cellAccs,
    bufferViews: cellBvs,
    buffers: [{ uri: 'cells_raw.bin', byteLength: cellBinLen }],
  };
  fs.writeFileSync(path.join(cellsWorkDir, 'cells_raw.bin'), Buffer.concat(cellBinChunks));
  fs.writeFileSync(path.join(cellsWorkDir, 'cells_raw.gltf'), JSON.stringify(cellsGltf));
  const cellsGlbPath = path.join(cellsWorkDir, 'cells_cc.glb');
  await runGltfpack(['-i', path.join(cellsWorkDir, 'cells_raw.gltf'), '-o', cellsGlbPath, '-cc', '-vp', '16', '-km', '-kn'], `${mapId}:cells`);
  const cellsGlbBuf = fs.readFileSync(cellsGlbPath);
  console.log(`[pack-perf8] cellsGlb: ${mb(cellsGlbBuf.length)} MB (${cellsMeta.length} sub-parts from ${hdrCells.length} cells)`);

  // 5. Re-encode tileView, sheets, and all prop-*.webp textures via Pillow
  const propOptDir = path.join(work, 'props');
  fs.mkdirSync(propOptDir, { recursive: true });
  const propNames = fs.readdirSync(path.join(srcDir, 'render')).filter((f) => /^prop-[a-f0-9]+\.webp$/i.test(f)).sort();
  const webpJobs = [
    { src: tileOrigPath, dst: tileOptPath },
    ...(sheetLayers ? [{ src: sheetsOrigPath, dst: sheetsOptPath }] : []),
    ...propNames.map((fn) => ({ src: path.join(srcDir, 'render', fn), dst: path.join(propOptDir, fn) })),
  ];
  reencodeWebps(webpJobs, webpQ);
  const tileWebpBuf = fs.readFileSync(tileOptPath);
  const sheetsWebpBuf = sheetLayers ? fs.readFileSync(sheetsOptPath) : Buffer.alloc(0);

  const imageEntries = [];
  const imageChunks = [];
  let imgOff = 0;
  for (const fn of propNames) {
    const b = fs.readFileSync(path.join(propOptDir, fn));
    imageEntries.push({ uri: fn, offset: imgOff, length: b.length });
    imageChunks.push(b);
    imgOff += b.length;
  }
  const imagesBlobBuf = Buffer.concat(imageChunks);
  const groundingBuf = groundingFile ? fs.readFileSync(path.join(companionsDir, groundingFile)) : Buffer.alloc(0);
  const reflBuf = reflFile ? fs.readFileSync(path.join(companionsDir, reflFile)) : Buffer.alloc(0);

  // 6. Assemble single P8B1 binary
  const bodyChunks = [];
  let bodyOff = 0;
  function putSlice(buf) {
    if (!buf || !buf.length) return [0, 0];
    const pad = align4(bodyOff) - bodyOff;
    if (pad) {
      bodyChunks.push(Buffer.alloc(pad));
      bodyOff += pad;
    }
    const pair = [bodyOff, buf.length];
    bodyChunks.push(buf);
    bodyOff += buf.length;
    return pair;
  }

  const slices = {
    baseGlb: putSlice(baseGlbBuf),
    cellsGlb: putSlice(cellsGlbBuf),
    tileWebp: putSlice(tileWebpBuf),
    sunRaw: putSlice(sunRaw),
    ambientRaw: putSlice(ambientRaw),
    groundingRaw: putSlice(groundingBuf),
    reflWebp: putSlice(reflBuf),
    sheetsWebp: putSlice(sheetsWebpBuf),
    zonesKeys: putSlice(zonesKeysBuf),
    zonesBits: putSlice(zonesBitsBuf),
    imagesBlob: putSlice(imagesBlobBuf),
  };

  const p8Header = {
    version: 1,
    id: mapId,
    layout,
    atelier,
    sheetsMeta: sheetLayers ? { side: sheetSide, layers: sheetLayers } : null,
    zoneStep: hdr.zoneStep || 2,
    zonesCount,
    zoneStride,
    stats: {
      vertices: totalCellVerts,
      triangles: totalCellTris,
      removed: totalRemoved,
      textured: paintSurfaces.length,
    },
    images: imageEntries,
    cellsMeta,
    slices,
  };
  let hBuf = Buffer.from(JSON.stringify(p8Header), 'utf8');
  const hPad = align4(hBuf.length) - hBuf.length;
  if (hPad) hBuf = Buffer.concat([hBuf, Buffer.alloc(hPad, 0x20)]);
  const magic = Buffer.alloc(8);
  magic.write('P8B1', 0, 'ascii');
  magic.writeUInt32LE(hBuf.length, 4);
  const p8bBuf = Buffer.concat([magic, hBuf, ...bodyChunks]);

  const renderOut = path.join(outDir, 'render');
  fs.mkdirSync(renderOut, { recursive: true });
  const p8bPath = path.join(renderOut, 'map.p8b');
  fs.writeFileSync(p8bPath, p8bBuf);
  const p8bDigest = sha256(p8bBuf);

  // Also test Zstd-19 compressed size (matches Toy packer)
  const zstBuf = typeof zlib.zstdCompressSync === 'function'
    ? zlib.zstdCompressSync(p8bBuf, {
        params: { [zlib.constants.ZSTD_c_compressionLevel]: 19, [zlib.constants.ZSTD_c_windowLog]: 22 },
      })
    : null;

  // Update compact-manifest.json preserving existing mesh & physics fields!
  const compactPath = path.join(outDir, 'compact-manifest.json');
  const compact = fs.existsSync(compactPath) ? JSON.parse(fs.readFileSync(compactPath, 'utf8')) : {};
  compact.perf8 = {
    path: 'render/map.p8b',
    bytes: p8bBuf.length,
    sha256: p8bDigest,
  };
  fs.writeFileSync(compactPath, JSON.stringify(compact, null, 2) + '\n');

  console.log('\n=== P8B1 OUTPUT SUMMARY ===');
  console.log({
    mapId,
    p8bRawMB: +mb(p8bBuf.length),
    p8bZst19MB: +mb(zstBuf.length),
    sha256: p8bDigest,
    webpQ,
    breakdownMB: {
      baseGlb: +mb(baseGlbBuf.length),
      cellsGlb: +mb(cellsGlbBuf.length),
      tileWebp: +mb(tileWebpBuf.length),
      sunRaw: +mb(sunRaw.length),
      ambientRaw: +mb(ambientRaw.length),
      grounding: +mb(groundingBuf.length),
      reflWebp: +mb(reflBuf.length),
      sheetsWebp: +mb(sheetsWebpBuf.length),
      zones: +mb(zonesKeysBuf.length + zonesBitsBuf.length),
      propWebps: +mb(imagesBlobBuf.length),
      propCount: propNames.length,
    },
  });
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

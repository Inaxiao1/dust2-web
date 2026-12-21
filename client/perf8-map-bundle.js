/**
 * Loader for single-file self-contained `P8B1` map bundles (`render/map.p8b`).
 *
 * A `P8B1` bundle contains:
 *  - `baseGlb`: Meshopt-compressed base mesh with MRF1 `edits` & `surfaces` pre-baked
 *               and full material `extras`, `extensions`, and `KHR_texture_transform` intact.
 *  - `cellsGlb`: Meshopt-compressed MRF1 `cells` grouped by `(kind, slot, sheetLayer)`
 *                so PVS `zones` culling, `behindFinish`, `glazing`, and `propAlbedo` stay exact.
 *  - `tileWebp`, `sunRaw`, `ambientRaw`, `groundingRaw`, `reflWebp`, `sheetsWebp`
 *  - `zonesKeys`, `zonesBits`, and embedded `prop-*.webp` textures.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { gameGLTFLoader } from './gltf-loader.js';
import { loadAtelierFromBundle } from './atelier-materials.js';

const IDENTITY_MATRIX = new THREE.Matrix4();

function disposeObjectTree(root) {
  if (!root) return;
  const dispTex = new Set(), dispMat = new Set(), dispGeo = new Set();
  root.traverse((o) => {
    if (o.geometry) dispGeo.add(o.geometry);
    for (const m of [].concat(o.material || [])) {
      dispMat.add(m);
      for (const v of Object.values(m)) if (v?.isTexture) dispTex.add(v);
    }
  });
  dispTex.forEach((t) => { t.dispose(); t.image?.close?.(); });
  dispMat.forEach((m) => m.dispose());
  dispGeo.forEach((g) => g.dispose());
}

function sliceOf(bytes, pair) {
  if (!pair || !Array.isArray(pair) || pair.length !== 2 || pair[1] <= 0) return null;
  return bytes.subarray(pair[0], pair[0] + pair[1]);
}

function toUint8Rgba(attr) {
  const n = attr.count;
  const arr = attr.array;
  if (arr instanceof Uint8Array && attr.normalized && arr.length === n * 4) {
    return arr.slice();
  }
  const out = new Uint8Array(n * 4);
  const itemSize = attr.itemSize || 3;
  for (let i = 0; i < n; i++) {
    const r = attr.getX(i);
    const g = attr.getY(i);
    const b = attr.getZ(i);
    const a = itemSize >= 4 ? attr.getW(i) : 1;
    out[i * 4] = Math.max(0, Math.min(255, Math.round(r * 255)));
    out[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
    out[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
    out[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
  }
  return out;
}

function toFloat32Pos(attr) {
  const n = attr.count;
  const arr = attr.array;
  if (arr instanceof Float32Array && !attr.normalized && arr.length === n * 3) {
    return arr.slice();
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    out[i * 3] = attr.getX(i);
    out[i * 3 + 1] = attr.getY(i);
    out[i * 3 + 2] = attr.getZ(i);
  }
  return out;
}

function toUint16Index(geom) {
  const idx = geom.index;
  if (idx) {
    if (idx.array instanceof Uint16Array) return idx.array.slice();
    const out = new Uint16Array(idx.count);
    for (let i = 0; i < idx.count; i++) out[i] = idx.getX(i);
    return out;
  }
  const count = geom.attributes.position.count;
  const out = new Uint16Array(count);
  for (let i = 0; i < count; i++) out[i] = i;
  return out;
}

function toUv3(mesh, geom, sheetLayer) {
  const uv = geom.attributes.uv;
  if (!uv) return null;
  const map = Array.isArray(mesh.material) ? mesh.material[0]?.map : mesh.material?.map;
  const rx = map ? map.repeat.x : 1;
  const ry = map ? map.repeat.y : 1;
  const ox = map ? map.offset.x : 0;
  const oy = map ? map.offset.y : 0;
  const n = uv.count;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    out[i * 3] = (uv.getX(i) * rx + ox) * 4096;
    out[i * 3 + 1] = (uv.getY(i) * ry + oy) * 4096;
    out[i * 3 + 2] = sheetLayer;
  }
  return out;
}

export function parsePerf8Bundle(raw) {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (
    bytes.byteLength < 12 ||
    bytes[0] !== 0x50 || bytes[1] !== 0x38 || bytes[2] !== 0x42 || bytes[3] !== 0x31
  ) {
    throw new Error('无效的 Perf.8 地图包格式 (P8B1)');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(4, true);
  if (!headerLen || 8 + headerLen > bytes.byteLength) {
    throw new Error('Perf.8 地图包头部损坏');
  }
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLen)));
  const bodyOffset = 8 + ((headerLen + 3) & ~3);
  if (bodyOffset > bytes.byteLength) throw new Error('Perf.8 地图包数据越界');
  const body = bytes.subarray(bodyOffset);
  const slices = header.slices || {};
  return {
    header,
    baseGlb: sliceOf(body, slices.baseGlb),
    cellsGlb: sliceOf(body, slices.cellsGlb),
    tileWebp: sliceOf(body, slices.tileWebp),
    sunRaw: sliceOf(body, slices.sunRaw),
    ambientRaw: sliceOf(body, slices.ambientRaw),
    groundingRaw: sliceOf(body, slices.groundingRaw),
    reflWebp: sliceOf(body, slices.reflWebp),
    sheetsWebp: sliceOf(body, slices.sheetsWebp),
    zonesKeys: sliceOf(body, slices.zonesKeys),
    zonesBits: sliceOf(body, slices.zonesBits),
    imagesBlob: sliceOf(body, slices.imagesBlob),
  };
}

function parseZones(header, keysBytes, bitsBytes) {
  if (!keysBytes || !bitsBytes || !header.zonesCount || !header.zoneStride) return null;
  const keys = new Int32Array(keysBytes.buffer.slice(keysBytes.byteOffset, keysBytes.byteOffset + keysBytes.byteLength));
  const map = new Map();
  const stride = header.zoneStride;
  for (let i = 0; i < keys.length; i++) {
    map.set(keys[i], bitsBytes.subarray(i * stride, (i + 1) * stride).slice());
  }
  return map;
}

function parseBufferAsync(loader, data, path = '') {
  const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  return new Promise((resolve, reject) => loader.parse(buf, path, resolve, reject));
}

export async function loadPerf8MapBundle(raw, id, { compact = false, signal } = {}) {
  signal?.throwIfAborted();
  const parsed = parsePerf8Bundle(raw);
  const { header } = parsed;
  if (header.id !== id) throw new Error(`Perf.8 地图包标识不匹配：期望 ${id}，实际 ${header.id}`);

  // Create temporary Blob URLs for embedded prop-*.webp textures referenced by baseGlb.
  const blobUrls = new Map();
  const allUrls = [];
  if (parsed.imagesBlob && Array.isArray(header.images)) {
    for (const img of header.images) {
      const data = parsed.imagesBlob.subarray(img.offset, img.offset + img.length);
      const url = URL.createObjectURL(new Blob([data], { type: 'image/webp' }));
      blobUrls.set(img.uri, url);
      allUrls.push(url);
    }
  }

  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    const clean = url.split('?')[0].split('/').pop();
    return blobUrls.get(clean) || blobUrls.get(url) || url;
  });

  const baseLoader = gameGLTFLoader(manager, { signal });
  const cellsLoader = new GLTFLoader();
  cellsLoader.setMeshoptDecoder(MeshoptDecoder);

  let atelier = null;
  let baseGltf = null;
  let cellsGltf = null;
  let committed = false;
  try {
    const tasks = [
      parseBufferAsync(baseLoader, parsed.baseGlb, ''),
      parsed.cellsGlb ? parseBufferAsync(cellsLoader, parsed.cellsGlb, '') : Promise.resolve(null),
    ];
    const [bRes, cRes] = await Promise.all(tasks);
    baseGltf = bRes;
    cellsGltf = cRes;
    signal?.throwIfAborted();

    // Extract decoded MRF1 cell parts grouped in exact batch order from cellsGlb.
    let perf8Cells = null;
    if (cellsGltf && Array.isArray(header.cellsMeta) && header.cellsMeta.length) {
      const metaByName = new Map(header.cellsMeta.map((m) => [m.meshName, m]));
      const cells = [];
      cellsGltf.scene.updateMatrixWorld(true);
      const tempPos = new THREE.Vector3();
      const applyObjMatrix = (mesh, posArr) => {
        if (mesh.matrixWorld.equals(IDENTITY_MATRIX)) return posArr;
        const m = mesh.matrixWorld;
        for (let i = 0; i < posArr.length; i += 3) {
          tempPos.set(posArr[i], posArr[i + 1], posArr[i + 2]).applyMatrix4(m);
          posArr[i] = tempPos.x;
          posArr[i + 1] = tempPos.y;
          posArr[i + 2] = tempPos.z;
        }
        return posArr;
      };
      cellsGltf.scene.traverse((obj) => {
        if (!obj.isMesh) return;
        const meta = metaByName.get(obj.name) || metaByName.get(obj.parent?.name);
        if (!meta) return;
        const g = obj.geometry;
        if (!g?.attributes?.position) return;
        const pos = applyObjMatrix(obj, toFloat32Pos(g.attributes.position));
        const rgba = g.attributes.color ? toUint8Rgba(g.attributes.color) : new Uint8Array(g.attributes.position.count * 4).fill(255);
        const index = toUint16Index(g);
        const uv3 = meta.kind >= 4 ? toUv3(obj, g, meta.sheetLayer) : null;
        cells.push({
          order: meta.order ?? 0,
          kind: meta.kind,
          slot: meta.slot,
          box: meta.box,
          pos,
          rgba,
          index,
          uv3,
        });
      });
      cells.sort((a, b) => a.order - b.order);
      // Dispose temporary cellsGlb geometries/materials/textures (only typed arrays kept).
      disposeObjectTree(cellsGltf.scene);
      cellsGltf = null;

      perf8Cells = {
        cells,
        zones: parseZones(header, parsed.zonesKeys, parsed.zonesBits),
        zoneStep: header.zoneStep || 2,
        bytes: parsed.cellsGlb.byteLength,
        vertices: header.stats?.vertices || 0,
        triangles: header.stats?.triangles || 0,
        removed: header.stats?.removed || 0,
        textured: header.stats?.textured || 0,
      };
    }

    atelier = await loadAtelierFromBundle(
      {
        atelier: header.atelier,
        layout: header.layout,
        tileWebp: parsed.tileWebp,
        sunRaw: parsed.sunRaw,
        ambientRaw: parsed.ambientRaw,
        groundingRaw: parsed.groundingRaw,
        reflWebp: parsed.reflWebp,
        sheetsRaw: parsed.sheetsWebp,
        sheetsMeta: header.sheetsMeta,
        perf8Cells,
      },
      id,
      { compact, signal },
    );

    committed = true;
    return {
      scene: baseGltf.scene,
      gltf: baseGltf,
      atelier,
      extras: {
        ...(baseGltf.parser?.json?.extras || {}),
        reviewedSource: header.layout,
        atelier: header.atelier,
      },
    };
  } finally {
    if (!committed) {
      atelier?.dispose?.();
      disposeObjectTree(cellsGltf?.scene);
      disposeObjectTree(baseGltf?.scene);
    }
    // Textures have already been decoded into ImageBitmaps/HTMLImageElements; revoke Blob URLs safely.
    for (const url of allUrls) URL.revokeObjectURL(url);
  }
}

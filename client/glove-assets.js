import * as THREE from 'three';
import { gameGLTFLoader } from './gltf-loader.js';
import { DEFAULT_GLOVE_ID, GLOVE_MODELS, getGlove, normalizeGloveId } from '../shared/gloves.js';
import { fetchCachedAsset } from './loading.js';

const BUILTIN_GLOVE_MAT_RE = /glove|hedge\s*maze/i;
const IDENTITY_MATRIX = new THREE.Matrix4();

const loadedModels = new Map();
const pendingModels = new Map();
const loadedTextures = new Map();
const pendingTextures = new Map();
const retryAt = new Map();

function decodeImageBlob(blob) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob);
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (err) => { URL.revokeObjectURL(url); reject(err || new Error('手套贴图解码失败')); };
    img.src = url;
  });
}

async function loadTextureAsset(relPath, { bytes = 0, sha256 = '', srgb = false, signal, timeoutMs = 12000 } = {}) {
  if (!relPath) return null;
  if (loadedTextures.has(relPath)) return loadedTextures.get(relPath);
  if (pendingTextures.has(relPath)) return pendingTextures.get(relPath);
  const task = (async () => {
    const url = new URL(relPath, document.baseURI);
    const response = await fetchCachedAsset(url.href, { bytes, sha256, signal, timeoutMs });
    if (!response.ok) throw new Error(`手套贴图加载失败 (${response.status})`);
    const blob = await response.blob();
    const source = await decodeImageBlob(blob);
    const tex = new THREE.Texture(source);
    // glTF 2.0 UV convention (top-left origin) + RepeatWrapping for Valve's mirrored right-glove UVs in [-1, 0]
    tex.flipY = false;
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    loadedTextures.set(relPath, tex);
    return tex;
  })();
  pendingTextures.set(relPath, task);
  try {
    return await task;
  } finally {
    pendingTextures.delete(relPath);
  }
}

// The Specialist cuff is narrower than the agent wrist and follows the palm
// even at its opening. Fit it in hand-local metres, tapering to the original
// shape and skinning before the knuckles. Left and right hand axes are mirrored.
function fitSpecialistCuffs({ geometry, skeleton }) {
  const { position, skinIndex, skinWeight } = geometry.attributes;
  const point = new THREE.Vector3();
  for (const side of ['L', 'R']) {
    const hand = skeleton.bones.findIndex(bone => bone.name === 'hand_' + side);
    const twist = skeleton.bones.findIndex(bone => bone.name === 'arm_lower_' + side + '_TWIST');
    if (hand < 0 || twist < 0) continue;
    const local = skeleton.boneInverses[hand], world = local.clone().invert();
    const sign = side === 'L' ? 1 : -1;
    for (let i = 0; i < position.count; i++) {
      let palmSlot = -1, armSlot = -1;
      for (let slot = 0; slot < 4; slot++) {
        const bone = skinIndex.getComponent(i, slot);
        if (bone === hand) palmSlot = slot;
        if (bone === twist) armSlot = slot;
      }
      if (palmSlot < 0 || armSlot < 0) continue;
      point.fromBufferAttribute(position, i).applyMatrix4(local);
      const distance = point.x * sign;
      const cuff = 1 - THREE.MathUtils.smoothstep(distance, -0.004, 0.041);
      if (!cuff) continue;
      point.y += cuff * (sign * 0.007 + point.y * 0.17);
      point.z *= 1 + cuff * 0.17;
      point.applyMatrix4(world);
      position.setXYZ(i, point.x, point.y, point.z);

      const palm = skinWeight.getComponent(i, palmSlot);
      const transfer = palm * 0.8 * (1 - THREE.MathUtils.smoothstep(distance, -0.030, 0.018));
      skinWeight.setComponent(i, palmSlot, palm - transfer);
      skinWeight.setComponent(i, armSlot, skinWeight.getComponent(i, armSlot) + transfer);
    }
  }
  position.needsUpdate = true;
  skinWeight.needsUpdate = true;
}

// The standalone glove exports have normals unrelated to their triangle faces.
// Both hands (and the exposed fingers on wraps) share one vertex buffer. Rebuild
// its lighting basis once over all indices: doing this per mesh clears the other
// hand's normals, and mirrored UVs need their own tangent handedness.
export function prepareGloveGeometry(scene, modelType) {
  const groups = new Map();
  scene.traverse(mesh => {
    if (!mesh.isSkinnedMesh || !mesh.geometry.index) return;
    const { geometry } = mesh;
    const { position } = geometry.attributes;
    if (!groups.has(position)) {
      if (modelType === 'specialist') fitSpecialistCuffs(mesh);
      groups.set(position, []);
    }
    if (modelType === 'specialist') {
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }
    groups.get(position).push(geometry);
  });
  for (const [position, parts] of groups) {
    const indices = new Uint32Array(parts.reduce((n, g) => n + g.index.count, 0));
    let offset = 0;
    for (const part of parts) {
      indices.set(part.index.array, offset);
      offset += part.index.count;
    }
    const surface = new THREE.BufferGeometry();
    surface.setIndex(new THREE.BufferAttribute(indices, 1));
    surface.setAttribute('position', position);
    const uv = parts[0]?.attributes?.uv;
    const sharedUv = Boolean(uv && parts.every((p) => p.attributes.uv === uv));
    surface.computeVertexNormals();
    if (sharedUv) {
      surface.setAttribute('uv', uv);
      surface.computeTangents();
    }
    for (const part of parts) {
      if (surface.attributes.normal) part.setAttribute('normal', surface.attributes.normal);
      if (surface.attributes.tangent) part.setAttribute('tangent', surface.attributes.tangent);
      else part.deleteAttribute('tangent');
    }
  }
}

async function loadGloveModel(modelType, { signal, timeoutMs = 12000 } = {}) {
  const def = GLOVE_MODELS[modelType];
  if (!def || def.builtin) return null;
  if (loadedModels.has(modelType)) return loadedModels.get(modelType);
  if (pendingModels.has(modelType)) return pendingModels.get(modelType);
  const task = (async () => {
    const url = new URL(def.model, document.baseURI);
    const response = await fetchCachedAsset(url.href, { bytes: def.bytes, sha256: def.sha256, signal, timeoutMs });
    if (!response.ok) throw new Error(`手套模型加载失败 (${response.status})`);
    const {scene} = await gameGLTFLoader(undefined, { signal }).parseAsync(await response.arrayBuffer(), new URL('.', url).href);
    prepareGloveGeometry(scene, modelType);
    const parsed = {scene};
    loadedModels.set(modelType, parsed);
    return parsed;
  })();
  pendingModels.set(modelType, task);
  try {
    return await task;
  } finally {
    pendingModels.delete(modelType);
  }
}

export function loadedGlove(id) {
  const glove = getGlove(normalizeGloveId(id));
  if (!glove || glove.builtin) return { glove: getGlove(DEFAULT_GLOVE_ID), builtin: true };
  const modelDef = GLOVE_MODELS[glove.modelType];
  if (!modelDef) return null;
  const colorMap = glove.colorMap ? loadedTextures.get(glove.colorMap) : null;
  const ormMap = glove.ormMap ? loadedTextures.get(glove.ormMap) : null;
  const normalMap = glove.normalMap ? loadedTextures.get(glove.normalMap) : null;
  if (glove.colorMap && !colorMap) return null;
  if (glove.ormMap && !ormMap) return null;
  if (glove.normalMap && !normalMap) return null;
  if (modelDef.builtin) {
    return { glove, builtin: false, model: null, colorMap, normalMap, ormMap };
  }
  const model = loadedModels.get(glove.modelType);
  if (!model) return null;
  return { glove, builtin: false, model, colorMap, normalMap, ormMap };
}

export async function loadGlove(id, { signal, timeoutMs = 12000 } = {}) {
  const cleanId = normalizeGloveId(id);
  const ready = loadedGlove(cleanId);
  if (ready) return ready;
  const glove = getGlove(cleanId);
  const modelDef = GLOVE_MODELS[glove.modelType];
  const jobs = [];
  if (glove.colorMap) {
    jobs.push(loadTextureAsset(glove.colorMap, { bytes: glove.bytes, sha256: glove.sha256, srgb: true, signal, timeoutMs }));
  }
  if (glove.ormMap) {
    jobs.push(loadTextureAsset(glove.ormMap, { bytes: glove.ormBytes, sha256: glove.ormSha256, srgb: false, signal, timeoutMs }));
  }
  if (glove.normalMap) {
    jobs.push(loadTextureAsset(glove.normalMap, { bytes: glove.normalBytes, sha256: glove.normalSha256, srgb: false, signal, timeoutMs }));
  }
  if (modelDef && !modelDef.builtin) {
    jobs.push(loadGloveModel(glove.modelType, { signal, timeoutMs }));
  }
  await Promise.all(jobs);
  return loadedGlove(cleanId);
}

export function requestGlove(id) {
  const cleanId = normalizeGloveId(id);
  if (loadedGlove(cleanId)) return;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if ((retryAt.get(cleanId) || 0) > now) return;
  retryAt.set(cleanId, now + 20000);
  loadGlove(cleanId, { timeoutMs: 10000 }).catch(() => {});
}

/**
 * Apply a loaded glove finish (and optional replacement 3D glove SkinnedMesh) onto a
 * cloned agent first-person `arms` hierarchy. Returns a cleanup disposer for cloned materials
 * and skeletons created for this viewmodel instance.
 */
export function applyGloveToArms(armsScene, gloveId) {
  const bundle = loadedGlove(gloveId);
  if (!bundle || bundle.builtin || !armsScene?.traverse) {
    return () => {};
  }
  const { glove, model, colorMap, normalMap, ormMap } = bundle;
  const ownedMaterials = [];
  const ownedSkeletons = [];
  const addedMeshes = [];

  // Case 1: Sport Gloves skin -> swap baseColor directly on the native Sport Gloves primitives.
  if (!model) {
    armsScene.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      let touched = false;
      const nextMats = mats.map((m) => {
        if (!m || !BUILTIN_GLOVE_MAT_RE.test(m.name || '')) return m;
        touched = true;
        const cloned = m.clone();
        cloned.name = `${glove.id} (${m.name})`;
        if (colorMap) cloned.map = colorMap;
        if (ormMap) {
          cloned.roughnessMap = ormMap;
          cloned.aoMap = ormMap;
          cloned.aoMapIntensity = 1;
        }
        if (typeof glove.metalness === 'number') cloned.metalness = glove.metalness;
        if (typeof glove.roughness === 'number') cloned.roughness = glove.roughness;
        cloned.needsUpdate = true;
        ownedMaterials.push(cloned);
        return cloned;
      });
      if (touched) {
        obj.material = Array.isArray(obj.material) ? nextMats : nextMats[0];
      }
    });
    return () => {
      for (const m of ownedMaterials) m.dispose();
    };
  }

  // Case 2: Replacement 3D glove model (Specialist / Driver / Hand Wraps):
  // Hide built-in Hedge Maze glove primitives and bind the replacement SkinnedMeshes live
  // onto the active agent's exact weapon_arms skeleton bones.
  const boneByName = new Map();
  const boneByLower = new Map();
  const builtinMeshes = [];
  armsScene.traverse((obj) => {
    if (obj.name) {
      if (!boneByName.has(obj.name)) boneByName.set(obj.name, obj);
      const low = obj.name.toLowerCase();
      if (!boneByLower.has(low)) boneByLower.set(low, obj);
    }
    if (obj.isMesh && obj.material) {
      const firstMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (firstMat && BUILTIN_GLOVE_MAT_RE.test(firstMat.name || '')) {
        builtinMeshes.push(obj);
      }
    }
  });

  const sharedGloveMat = new THREE.MeshStandardMaterial({
    name: glove.id,
    map: colorMap || null,
    normalMap: normalMap || null,
    roughnessMap: ormMap || null,
    metalnessMap: glove.metalness > 0 ? (ormMap || null) : null,
    aoMap: ormMap || null,
    aoMapIntensity: 1,
    metalness: typeof glove.metalness === 'number' ? glove.metalness : 0,
    roughness: typeof glove.roughness === 'number' ? glove.roughness : 1,
  });
  ownedMaterials.push(sharedGloveMat);

  model.scene.traverse((src) => {
    if (!src.isSkinnedMesh || !src.skeleton) return;
    const srcMat = Array.isArray(src.material) ? src.material[0] : src.material;
    const isBareHand = /bare_hand/i.test(srcMat?.name || '');
    let mat;
    if (isBareHand && srcMat) {
      mat = srcMat.clone();
      ownedMaterials.push(mat);
    } else {
      mat = sharedGloveMat;
    }
    const mesh = new THREE.SkinnedMesh(src.geometry, mat);
    mesh.name = `${glove.id}:${src.name || 'glove'}`;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;

    const bones = src.skeleton.bones.map((b) => (
      boneByName.get(b.name) || boneByLower.get(String(b.name || '').toLowerCase()) || b
    ));
    const inverses = src.skeleton.boneInverses.map((inv) => inv.clone());
    const skeleton = new THREE.Skeleton(bones, inverses);
    mesh.bind(skeleton, IDENTITY_MATRIX);
    ownedSkeletons.push(skeleton);
    addedMeshes.push(mesh);
    armsScene.add(mesh);
  });

  if (!addedMeshes.length) {
    for (const sk of ownedSkeletons) sk.dispose();
    for (const m of ownedMaterials) m.dispose();
    return () => {};
  }
  for (const obj of builtinMeshes) obj.visible = false;

  return () => {
    for (const obj of builtinMeshes) obj.visible = true;
    for (const mesh of addedMeshes) mesh.removeFromParent();
    for (const sk of ownedSkeletons) sk.dispose();
    for (const m of ownedMaterials) m.dispose();
  };
}

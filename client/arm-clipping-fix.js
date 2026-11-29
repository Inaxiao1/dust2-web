/**
 * Fix first-person viewmodel arm/sleeve visual artifacts without altering any
 * GLB file on disk (preserving asset SHA-256 locks):
 *
 * 1. Sleeve/bare-arm clipping:
 *    - Full-sleeve agents (`ct-sas`, `ct-ava`, `ct-syfers`, `ct-operator`,
 *      `t-number-k`): hide the completely enclosed inner `bare_arm` mesh and
 *      enable DoubleSide on the outer sleeve cloth.
 *    - Short/rolled-sleeve agents (`t-phoenix`, `t-enforcer`): NEVER delete
 *      triangles or compress/recess vertices of the main bare arm cylinder
 *      (`culledTriangles = 0`, `recessedVertices = 0`), preserving 100% native
 *      Valve elbow/bicep muscle anatomy. Instead hide the redundant inner
 *      bare-arm patch (`t-phoenix` prim[1]), enable DoubleSide on the sleeve,
 *      and expand ONLY the rolled sleeve cloth radially outward (+7 mm) around
 *      the sloped 3D arm axis so bare skin never pokes through.
 *    - Sleeveless agents (`ct-ricksaw`, `t-miami`, `t-silent-darryl`): leave
 *      bare-arm volume untouched.
 *
 * 2. Unmodeled open shoulder-end stumps during wide swings (e.g. knife heavy /
 *    karambit / butterfly / ultrawide / mobile viewports):
 *    Exported CS2 first-person arms & sleeves terminate in an open cut-off
 *    cylinder at the upper bicep (`|X| ~ 0.21-0.29`). For every visible arm or
 *    full-sleeve mesh, extrude ONLY its proximal open shoulder boundary loop
 *    smoothly back toward the shoulder (+18 cm along the upper-arm axis,
 *    preserving skin weights, normals, UVs, and tangents) with a closed back
 *    cap so an unmodeled hollow stump can never enter the camera frustum.
 */
import * as THREE from 'three';

const BARE_ARM_RE = /bare_arm/i;
const GLOVE_RE = /glove|hedge\s*maze/i;
const WATCH_RE = /watch/i;
const SHORT_SLEEVE_RADIAL_CLEARANCE = 0.007;
const SHOULDER_EXTENSION_RINGS = [0.09, 0.18];

function meshMaterialName(mesh) {
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  return String(mat?.name || '');
}

function setMaterialDoubleSide(mesh) {
  for (const mat of [].concat(mesh.material || [])) {
    if (mat && mat.side !== THREE.DoubleSide) {
      mat.side = THREE.DoubleSide;
      mat.needsUpdate = true;
    }
  }
}

function collectReferencedIndices(geometry) {
  const pos = geometry?.attributes?.position;
  if (!pos) return [];
  const index = geometry.index;
  if (!index) {
    const out = new Array(pos.count);
    for (let i = 0; i < pos.count; i++) out[i] = i;
    return out;
  }
  const seen = new Uint8Array(pos.count);
  const out = [];
  const arr = index.array;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (!seen[v]) {
      seen[v] = 1;
      out.push(v);
    }
  }
  return out;
}

function absXRange(meshes) {
  let min = Infinity;
  let max = -Infinity;
  for (const mesh of meshes) {
    const pos = mesh.geometry?.attributes?.position;
    if (!pos) continue;
    const verts = collectReferencedIndices(mesh.geometry);
    for (let i = 0; i < verts.length; i++) {
      const ax = Math.abs(pos.getX(verts[i]));
      if (ax < min) min = ax;
      if (ax > max) max = ax;
    }
  }
  return { min, max };
}

/**
 * Fit a 3D sloped arm axis `(origin, dir, upperDir)` per side (L/R) from the
 * bare-arm shoulder, mid-upper-arm, and wrist rings so radial directions are
 * truly perpendicular to the A-pose cylinder and shoulder extensions follow
 * the upper-arm bone direction.
 */
export function buildSlopedArmAxes(refMesh) {
  const pos = refMesh.geometry.attributes.position;
  const verts = collectReferencedIndices(refMesh.geometry);
  const buildSide = (isLeft) => {
    const pts = [];
    for (let i = 0; i < verts.length; i++) {
      const idx = verts[i];
      const x = pos.getX(idx);
      if ((x < 0) !== isLeft) continue;
      pts.push([x, pos.getY(idx), pos.getZ(idx), Math.abs(x)]);
    }
    if (!pts.length) {
      const d = [isLeft ? -1 : 1, 0, 0];
      return { o: [0, 1.35, -0.1], d, upperDir: d };
    }
    pts.sort((a, b) => a[3] - b[3]);
    const k = Math.max(6, Math.floor(pts.length * 0.12));
    const avg = (slice) => {
      let x = 0, y = 0, z = 0;
      for (const p of slice) { x += p[0]; y += p[1]; z += p[2]; }
      return [x / slice.length, y / slice.length, z / slice.length];
    };
    const shoulder = avg(pts.slice(0, k));
    const upperMidStart = Math.min(pts.length - k, Math.floor(pts.length * 0.30));
    const upperMid = avg(pts.slice(upperMidStart, upperMidStart + k));
    const wrist = avg(pts.slice(-k));
    const norm3 = (a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz) || 1;
      return [dx / len, dy / len, dz / len];
    };
    return {
      o: shoulder,
      d: norm3(shoulder, wrist),
      upperDir: norm3(shoulder, upperMid),
    };
  };
  const L = buildSide(true);
  const R = buildSide(false);

  return function project(x, y, z) {
    const ax = x < 0 ? L : R;
    const vx = x - ax.o[0], vy = y - ax.o[1], vz = z - ax.o[2];
    const s = vx * ax.d[0] + vy * ax.d[1] + vz * ax.d[2];
    const px = ax.o[0] + ax.d[0] * s;
    const py = ax.o[1] + ax.d[1] * s;
    const pz = ax.o[2] + ax.d[2] * s;
    const rx = x - px, ry = y - py, rz = z - pz;
    const r = Math.hypot(rx, ry, rz);
    const inv = r > 1e-6 ? 1 / r : 0;
    return { s, r, rx: rx * inv, ry: ry * inv, rz: rz * inv, d: ax.d, upperDir: ax.upperDir };
  };
}

function readAttrTuple(attr, index, out) {
  const size = attr.itemSize;
  out[0] = attr.getX(index);
  if (size > 1) out[1] = attr.getY(index);
  if (size > 2) out[2] = attr.getZ(index);
  if (size > 3) out[3] = attr.getW(index);
}

/**
 * Extrude open proximal shoulder-end boundary loops back along the upper-arm
 * axis toward the shoulder socket and cap the far end so wide melee swings
 * never expose an unmodeled hollow stump. Existing vertices are untouched.
 */
export function extendProximalShoulderEnds(mesh, project) {
  const oldGeo = mesh?.geometry;
  const posAttr = oldGeo?.attributes?.position;
  const indexAttr = oldGeo?.index;
  if (!posAttr || !indexAttr) return 0;

  const idxArr = indexAttr.array;
  const keyOf = (v) => `${Math.round(posAttr.getX(v) * 2000)},${Math.round(posAttr.getY(v) * 2000)},${Math.round(posAttr.getZ(v) * 2000)}`;
  const edgeCount = new Map();
  const directed = [];

  for (let t = 0; t < idxArr.length; t += 3) {
    const tri = [idxArr[t], idxArr[t + 1], idxArr[t + 2]];
    for (let e = 0; e < 3; e++) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const ka = keyOf(a), kb = keyOf(b);
      if (ka === kb) continue;
      const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      edgeCount.set(ek, (edgeCount.get(ek) || 0) + 1);
      directed.push([a, b, ek]);
    }
  }

  const boundaryEdges = directed.filter(([, , ek]) => edgeCount.get(ek) === 1);
  if (!boundaryEdges.length) return 0;

  // Group boundary edges into connected loops by welded 3D position
  const adj = new Map();
  for (let i = 0; i < boundaryEdges.length; i++) {
    const [a, b] = boundaryEdges[i];
    const ka = keyOf(a), kb = keyOf(b);
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka).push({ edgeIdx: i, next: kb });
    adj.get(kb).push({ edgeIdx: i, next: ka });
  }

  const visited = new Set();
  const shoulderLoops = [];
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    const queue = [start];
    visited.add(start);
    const edgeIndices = new Set();
    while (queue.length) {
      const cur = queue.shift();
      for (const entry of adj.get(cur)) {
        edgeIndices.add(entry.edgeIdx);
        if (!visited.has(entry.next)) {
          visited.add(entry.next);
          queue.push(entry.next);
        }
      }
    }
    const edges = [];
    let minAx = Infinity;
    let maxAx = -Infinity;
    for (const ei of edgeIndices) {
      const [a, b] = boundaryEdges[ei];
      edges.push([a, b]);
      const axA = Math.abs(posAttr.getX(a));
      const axB = Math.abs(posAttr.getX(b));
      if (axA < minAx) minAx = axA;
      if (axB < minAx) minAx = axB;
      if (axA > maxAx) maxAx = axA;
      if (axB > maxAx) maxAx = axB;
    }
    // Only extrude true proximal shoulder-end open rings (never wrist/glove cuffs at |X| >= 0.48)
    if (edges.length >= 6 && minAx < 0.35 && maxAx < 0.43) {
      shoulderLoops.push(edges);
    }
  }

  if (!shoulderLoops.length) return 0;

  const oldCount = posAttr.count;
  const ringCount = SHOULDER_EXTENSION_RINGS.length;

  // Build vertex cloning plan for each selected shoulder loop
  const extraVertSpecs = []; // { srcVertex, offset: [dx,dy,dz] | null, absPos: [x,y,z] | null, normal: [nx,ny,nz] | null }
  const extraIndices = [];

  for (const edges of shoulderLoops) {
    const uniqueVerts = [];
    const vertRingMap = new Map(); // origVert -> [ring1Idx, ring2Idx, ...]
    for (const [a, b] of edges) {
      for (const v of [a, b]) {
        if (!vertRingMap.has(v)) {
          uniqueVerts.push(v);
          const rings = [];
          const x = posAttr.getX(v), y = posAttr.getY(v), z = posAttr.getZ(v);
          const p = project(x, y, z);
          const dir = p.upperDir || p.d;
          for (let r = 0; r < ringCount; r++) {
            const dist = SHOULDER_EXTENSION_RINGS[r];
            const newIdx = oldCount + extraVertSpecs.length;
            extraVertSpecs.push({
              srcVertex: v,
              absPos: [x - dir[0] * dist, y - dir[1] * dist, z - dir[2] * dist],
              normal: null,
            });
            rings.push(newIdx);
          }
          vertRingMap.set(v, rings);
        }
      }
    }

    // Add far-ring centroid cap vertex (copies skin weights & UV from first loop vertex)
    let cx = 0, cy = 0, cz = 0;
    const sampleV = uniqueVerts[0];
    const sampleP = project(posAttr.getX(sampleV), posAttr.getY(sampleV), posAttr.getZ(sampleV));
    const backDir = sampleP.upperDir || sampleP.d;
    for (const v of uniqueVerts) {
      const lastRingIdx = vertRingMap.get(v)[ringCount - 1];
      const spec = extraVertSpecs[lastRingIdx - oldCount];
      cx += spec.absPos[0];
      cy += spec.absPos[1];
      cz += spec.absPos[2];
    }
    const invN = 1 / uniqueVerts.length;
    const capIdx = oldCount + extraVertSpecs.length;
    extraVertSpecs.push({
      srcVertex: sampleV,
      absPos: [cx * invN, cy * invN, cz * invN],
      normal: [-backDir[0], -backDir[1], -backDir[2]],
    });

    // Extrude outward-facing quads along each ring & cap the far end
    for (const [a, b] of edges) {
      const aRings = vertRingMap.get(a);
      const bRings = vertRingMap.get(b);
      let prevA = a;
      let prevB = b;
      for (let r = 0; r < ringCount; r++) {
        const nextA = aRings[r];
        const nextB = bRings[r];
        extraIndices.push(prevB, prevA, nextA, prevB, nextA, nextB);
        prevA = nextA;
        prevB = nextB;
      }
      extraIndices.push(prevB, prevA, capIdx);
    }
  }

  const newCount = oldCount + extraVertSpecs.length;
  const newGeo = new THREE.BufferGeometry();
  const tuple = [0, 0, 0, 0];

  for (const [name, srcAttr] of Object.entries(oldGeo.attributes)) {
    const itemSize = srcAttr.itemSize;
    const isIntIndex = name === 'skinIndex';
    const ArrayCtor = isIntIndex ? Uint16Array : Float32Array;
    const data = new ArrayCtor(newCount * itemSize);

    for (let i = 0; i < oldCount; i++) {
      readAttrTuple(srcAttr, i, tuple);
      const base = i * itemSize;
      for (let c = 0; c < itemSize; c++) data[base + c] = tuple[c];
    }

    for (let k = 0; k < extraVertSpecs.length; k++) {
      const spec = extraVertSpecs[k];
      const base = (oldCount + k) * itemSize;
      if (name === 'position') {
        data[base] = spec.absPos[0];
        data[base + 1] = spec.absPos[1];
        data[base + 2] = spec.absPos[2];
      } else if (name === 'normal' && spec.normal) {
        data[base] = spec.normal[0];
        data[base + 1] = spec.normal[1];
        data[base + 2] = spec.normal[2];
      } else {
        readAttrTuple(srcAttr, spec.srcVertex, tuple);
        for (let c = 0; c < itemSize; c++) data[base + c] = tuple[c];
      }
    }

    newGeo.setAttribute(name, new THREE.BufferAttribute(data, itemSize, false));
  }

  const totalIndices = idxArr.length + extraIndices.length;
  const IndexCtor = newCount > 65535 ? Uint32Array : Uint16Array;
  const newIndex = new IndexCtor(totalIndices);
  newIndex.set(idxArr, 0);
  for (let i = 0; i < extraIndices.length; i++) {
    newIndex[idxArr.length + i] = extraIndices[i];
  }
  newGeo.setIndex(new THREE.BufferAttribute(newIndex, 1));
  newGeo.computeBoundingBox();
  newGeo.computeBoundingSphere();

  mesh.geometry = newGeo;
  oldGeo.dispose();
  return shoulderLoops.length;
}

export function fixAgentArmSleeveClipping(scene) {
  const result = {
    mode: 'none',
    hiddenMeshes: 0,
    culledTriangles: 0,
    recessedVertices: 0,
    extendedShoulderLoops: 0,
  };
  if (!scene?.traverse) return result;

  const bareMeshes = [];
  const sleeveMeshes = [];
  const gloveMeshes = [];

  scene.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
    const matName = meshMaterialName(obj);
    if (!matName) return;
    if (GLOVE_RE.test(matName)) {
      gloveMeshes.push(obj);
    } else if (BARE_ARM_RE.test(matName)) {
      bareMeshes.push(obj);
    } else if (!WATCH_RE.test(matName)) {
      sleeveMeshes.push(obj);
    }
  });

  if (!bareMeshes.length) return result;

  const mainBare = bareMeshes.reduce((best, m) => {
    const r = absXRange([m]);
    const bestR = best ? absXRange([best]) : { max: -Infinity };
    return r.max > bestR.max ? m : best;
  }, null);
  const project = buildSlopedArmAxes(mainBare);

  // Sleeveless agents (ct-ricksaw, t-miami, t-silent-darryl):
  // Keep bare-arm volume 100% untouched; only extend proximal shoulder ends.
  if (!sleeveMeshes.length) {
    result.extendedShoulderLoops += extendProximalShoulderEnds(mainBare, project);
    return result;
  }

  const sleeveRange = absXRange(sleeveMeshes);
  const gloveRange = absXRange(gloveMeshes);
  if (!Number.isFinite(sleeveRange.max)) return result;

  const gloveCuffAbsX = Number.isFinite(gloveRange.min) ? gloveRange.min : 0.488;

  for (const sleeve of sleeveMeshes) {
    setMaterialDoubleSide(sleeve);
  }

  // Full-sleeve agents: sleeve runs past the glove cuff, completely covering the bare arm.
  if (sleeveRange.max >= gloveCuffAbsX + 0.02) {
    result.mode = 'full-sleeve-hide';
    for (const bare of bareMeshes) {
      bare.visible = false;
      result.hiddenMeshes++;
    }
    for (const sleeve of sleeveMeshes) {
      result.extendedShoulderLoops += extendProximalShoulderEnds(sleeve, project);
    }
    return result;
  }

  // Short/rolled-sleeve agents (t-phoenix, t-enforcer):
  // Keep 100% of main bare-arm vertices & triangles untouched (zero muscle/joint
  // pinch and zero hollow forearm gaps). Hide redundant inner bare-arm patch
  // (t-phoenix prim[1]), expand ONLY the rolled sleeve radially outward around
  // the sloped arm cylinder, and extend the main bare-arm proximal shoulder ends.
  result.mode = 'short-sleeve-fit';

  for (const bare of bareMeshes) {
    const bareRange = absXRange([bare]);
    if (bare !== mainBare && bareRange.max <= sleeveRange.max + 0.008) {
      bare.visible = false;
      result.hiddenMeshes++;
    }
  }

  for (const sleeve of sleeveMeshes) {
    const oldGeo = sleeve.geometry;
    const geo = oldGeo.clone();
    oldGeo.dispose();
    sleeve.geometry = geo;

    const pos = geo.attributes.position;
    const verts = collectReferencedIndices(geo);
    let sleeveModified = false;

    for (let i = 0; i < verts.length; i++) {
      const idx = verts[i];
      const sx = pos.getX(idx), sy = pos.getY(idx), sz = pos.getZ(idx);
      const p = project(sx, sy, sz);
      if (p.r < 1e-4) continue;
      pos.setXYZ(
        idx,
        sx + p.rx * SHORT_SLEEVE_RADIAL_CLEARANCE,
        sy + p.ry * SHORT_SLEEVE_RADIAL_CLEARANCE,
        sz + p.rz * SHORT_SLEEVE_RADIAL_CLEARANCE,
      );
      sleeveModified = true;
    }
    if (sleeveModified) {
      pos.needsUpdate = true;
      geo.computeBoundingSphere();
    }
  }

  result.extendedShoulderLoops += extendProximalShoulderEnds(mainBare, project);
  return result;
}

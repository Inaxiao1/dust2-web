/**
 * Prevent first-person viewmodel bare-arm skin from poking through outer agent
 * sleeves without altering any GLB file on disk (preserving asset SHA-256 locks).
 *
 * Background:
 * Exported CS2 agent first-person GLBs include both the full bare-arm bodygroup
 * (`bare_arm_*`, |X| in [0.219, 0.556]) and the agent's sleeve primitive.
 * - Full-sleeve agents (`ct-sas`, `ct-ava`, `ct-syfers`, `ct-operator`,
 *   `t-number-k`): the sleeve extends past |X|=0.56 directly into the glove cuff
 *   (|X|>=0.488), so the overlapping bare arm underneath is hidden completely.
 * - Short/rolled-sleeve agents (`t-phoenix`, `t-enforcer`): the rolled sleeve
 *   ends around |X|=0.409 leaving exposed forearm skin up to the glove cuff; we
 *   cull bare-arm triangles tucked deep inside the sleeve and radially recess
 *   cuff-overlap bare-arm vertices smoothly inside the outer sleeve cloth so
 *   skin never clips through fabric while keeping the cuff opening solid and
 *   the exposed forearm completely natural.
 * - Sleeveless agents (`ct-ricksaw`, `t-miami`, `t-silent-darryl`): untouched.
 */

const BARE_ARM_RE = /bare_arm/i;
const GLOVE_RE = /glove|hedge\s*maze/i;
const WATCH_RE = /watch/i;

function meshMaterialName(mesh) {
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  return String(mat?.name || '');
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

function unitNormal(normAttr, idx) {
  if (!normAttr) return [0, 1, 0];
  const nx = normAttr.getX(idx);
  const ny = normAttr.getY(idx);
  const nz = normAttr.getZ(idx);
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

export function fixAgentArmSleeveClipping(scene) {
  const result = {
    mode: 'none',
    hiddenMeshes: 0,
    culledTriangles: 0,
    recessedVertices: 0,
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

  if (!bareMeshes.length || !sleeveMeshes.length) return result;

  const sleeveRange = absXRange(sleeveMeshes);
  const gloveRange = absXRange(gloveMeshes);
  if (!Number.isFinite(sleeveRange.max)) return result;

  const gloveCuffAbsX = Number.isFinite(gloveRange.min) ? gloveRange.min : 0.488;

  // Full-sleeve agents: sleeve runs past the glove cuff, completely covering the bare arm.
  if (sleeveRange.max >= gloveCuffAbsX + 0.02) {
    result.mode = 'full-sleeve-hide';
    for (const bare of bareMeshes) {
      bare.visible = false;
      result.hiddenMeshes++;
    }
    return result;
  }

  // Short/rolled-sleeve agents: keep exposed forearm, remove/recess covered upper-arm skin.
  result.mode = 'short-sleeve-trim';

  // Estimate left/right arm axis centerline (Y, Z) in the cuff region from sleeve geometry.
  const axis = {
    L: { y: 0, z: 0, n: 0 },
    R: { y: 0, z: 0, n: 0 },
  };
  for (const sleeve of sleeveMeshes) {
    const pos = sleeve.geometry.attributes.position;
    const verts = collectReferencedIndices(sleeve.geometry);
    for (let i = 0; i < verts.length; i++) {
      const idx = verts[i];
      const side = pos.getX(idx) < 0 ? axis.L : axis.R;
      side.y += pos.getY(idx);
      side.z += pos.getZ(idx);
      side.n++;
    }
  }
  for (const side of [axis.L, axis.R]) {
    if (side.n > 0) { side.y /= side.n; side.z /= side.n; }
  }

  // Collect only outer-surface sleeve vertices (exclude inner folded cuff back-caps).
  const sleevePos = [];
  const sleeveNorm = [];
  for (const sleeve of sleeveMeshes) {
    const pos = sleeve.geometry.attributes.position;
    const norm = sleeve.geometry.attributes.normal;
    const verts = collectReferencedIndices(sleeve.geometry);
    for (let i = 0; i < verts.length; i++) {
      const idx = verts[i];
      const sx = pos.getX(idx), sy = pos.getY(idx), sz = pos.getZ(idx);
      const [snx, sny, snz] = unitNormal(norm, idx);
      const c = sx < 0 ? axis.L : axis.R;
      const ry = sy - c.y, rz = sz - c.z;
      const rLen = Math.hypot(ry, rz) || 1;
      const radialAlign = (ry * sny + rz * snz) / rLen;
      if (radialAlign < 0.15) continue;
      sleevePos.push(sx, sy, sz);
      sleeveNorm.push(snx, sny, snz);
    }
  }
  const sleeveVertCount = sleevePos.length / 3;
  const cuffInset = sleeveRange.max - 0.020;
  const fullInsideLimit = sleeveRange.max + 0.002;
  const blendOuter = sleeveRange.max + 0.020;
  const targetClearance = 0.006;

  for (const bare of bareMeshes) {
    const bareRange = absXRange([bare]);
    if (bareRange.max <= sleeveRange.max + 0.008) {
      bare.visible = false;
      result.hiddenMeshes++;
      continue;
    }

    const oldGeo = bare.geometry;
    const geo = oldGeo.clone();
    oldGeo.dispose();
    bare.geometry = geo;

    const pos = geo.attributes.position;

    // 1. Drop triangles fully covered deep inside the upper-arm sleeve.
    if (geo.index) {
      const src = geo.index.array;
      const kept = [];
      for (let i = 0; i < src.length; i += 3) {
        const a = src[i], b = src[i + 1], c = src[i + 2];
        const maxTriAbsX = Math.max(
          Math.abs(pos.getX(a)),
          Math.abs(pos.getX(b)),
          Math.abs(pos.getX(c)),
        );
        if (maxTriAbsX <= cuffInset) {
          result.culledTriangles++;
          continue;
        }
        kept.push(a, b, c);
      }
      if (kept.length !== src.length) {
        geo.setIndex(kept);
      }
    }

    // 2. Radially recess remaining bare-arm vertices inside the cuff overlap band
    //    toward the arm centerline so skin never pokes out of the rolled cuff.
    const remainingVerts = collectReferencedIndices(geo);
    let modified = false;
    for (let vi = 0; vi < remainingVerts.length; vi++) {
      const idx = remainingVerts[vi];
      const bx = pos.getX(idx);
      const ax = Math.abs(bx);
      if (ax > blendOuter) continue;
      const by = pos.getY(idx);
      const bz = pos.getZ(idx);

      let bestD2 = Infinity;
      let bestJ = -1;
      for (let j = 0; j < sleeveVertCount; j++) {
        const j3 = j * 3;
        if ((sleevePos[j3] < 0) !== (bx < 0)) continue;
        const dx = sleevePos[j3] - bx;
        const dy = sleevePos[j3 + 1] - by;
        const dz = sleevePos[j3 + 2] - bz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestJ = j;
        }
      }
      if (bestJ < 0 || bestD2 > 0.032 * 0.032) continue;

      const j3 = bestJ * 3;
      const out = (bx - sleevePos[j3]) * sleeveNorm[j3]
        + (by - sleevePos[j3 + 1]) * sleeveNorm[j3 + 1]
        + (bz - sleevePos[j3 + 2]) * sleeveNorm[j3 + 2];

      if (out > -targetClearance) {
        const t = ax <= fullInsideLimit
          ? 1
          : Math.max(0, Math.min(1, (blendOuter - ax) / (blendOuter - fullInsideLimit)));
        const c = bx < 0 ? axis.L : axis.R;
        const ry = by - c.y, rz = bz - c.z;
        const r = Math.hypot(ry, rz);
        if (r > 0.015) {
          const maxSafe = Math.max(0, r - 0.015);
          const push = Math.min(0.018, maxSafe, (out + targetClearance) * t);
          if (push > 1e-5) {
            pos.setXYZ(idx, bx, by - (ry / r) * push, bz - (rz / r) * push);
            modified = true;
            result.recessedVertices++;
          }
        }
      }
    }
    if (modified) {
      pos.needsUpdate = true;
      geo.computeBoundingSphere();
    }
  }

  return result;
}

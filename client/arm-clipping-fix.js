/**
 * Prevent first-person viewmodel bare-arm skin from poking through outer agent
 * sleeves without altering any GLB file on disk (preserving asset SHA-256 locks).
 *
 * Background:
 * Exported CS2 agent first-person GLBs include both the full bare-arm bodygroup
 * (`bare_arm_*`) and the agent's sleeve primitive.
 * - Full-sleeve agents (`ct-sas`, `ct-ava`, `ct-syfers`, `ct-operator`,
 *   `t-number-k`): the sleeve extends past the glove cuff, completely enclosing
 *   the forearm and wrist, so the overlapping inner `bare_arm` mesh is hidden
 *   and sleeve cloth uses DoubleSide so wide swings never expose backface holes.
 * - Short/rolled-sleeve agents (`t-phoenix`, `t-enforcer`): the rolled sleeve
 *   only wraps a short band on the upper arm while the forearm, elbow, and upper
 *   bicep can all appear during wide animations like knife heavy swings. We NEVER
 *   delete triangles from the main bare-arm cylinder (guaranteeing zero hollow
 *   arm gaps). Instead we hide redundant inner bare patches (t-phoenix prim[1]),
 *   enable DoubleSide + subtle outward cloth clearance (+4.5 mm) along true
 *   perpendicular arm-cylinder normals, and recess covered bare-arm vertices
 *   radially inward around the arm's true 3D sloped bone axis.
 * - Sleeveless agents (`ct-ricksaw`, `t-miami`, `t-silent-darryl`): untouched.
 */
import * as THREE from 'three';

const BARE_ARM_RE = /bare_arm/i;
const GLOVE_RE = /glove|hedge\s*maze/i;
const WATCH_RE = /watch/i;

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

function unitNormal(normAttr, idx) {
  if (!normAttr) return [0, 1, 0];
  const nx = normAttr.getX(idx);
  const ny = normAttr.getY(idx);
  const nz = normAttr.getZ(idx);
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

/**
 * Fit a 3D sloped arm axis `(origin, dir)` per side (L/R) from the bare-arm
 * shoulder and wrist rings so radial directions are truly perpendicular to the
 * A-pose cylinder and open cuff-cap normals (parallel to `dir`) are excluded.
 */
export function buildSlopedArmAxes(bareMesh) {
  const pos = bareMesh.geometry.attributes.position;
  const verts = collectReferencedIndices(bareMesh.geometry);
  const buildSide = (isLeft) => {
    const pts = [];
    for (let i = 0; i < verts.length; i++) {
      const idx = verts[i];
      const x = pos.getX(idx);
      if ((x < 0) !== isLeft) continue;
      pts.push([x, pos.getY(idx), pos.getZ(idx), Math.abs(x)]);
    }
    if (!pts.length) return { o: [0, 1.35, -0.1], d: [isLeft ? -1 : 1, 0, 0] };
    pts.sort((a, b) => a[3] - b[3]);
    const k = Math.max(6, Math.floor(pts.length * 0.12));
    const avg = (slice) => {
      let x = 0, y = 0, z = 0;
      for (const p of slice) { x += p[0]; y += p[1]; z += p[2]; }
      return [x / slice.length, y / slice.length, z / slice.length];
    };
    const shoulder = avg(pts.slice(0, k));
    const wrist = avg(pts.slice(-k));
    const dx = wrist[0] - shoulder[0], dy = wrist[1] - shoulder[1], dz = wrist[2] - shoulder[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    return { o: shoulder, d: [dx / len, dy / len, dz / len] };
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
    return { s, r, rx: rx * inv, ry: ry * inv, rz: rz * inv, d: ax.d };
  };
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
    return result;
  }

  // Short/rolled-sleeve agents (t-phoenix, t-enforcer):
  // Never cull main bare-arm triangles so wide swings (knife heavy) stay 100% solid.
  result.mode = 'short-sleeve-fit';

  const mainBare = bareMeshes.reduce((best, m) => {
    const r = absXRange([m]);
    const bestR = best ? absXRange([best]) : { max: -Infinity };
    return r.max > bestR.max ? m : best;
  }, null);
  const project = buildSlopedArmAxes(mainBare);

  // 1. Expand outer-cloth sleeve vertices (+5.5 mm) so coplanar bicep cloth
  //    wraps cleanly outside bare arm skin; exclude axial cuff-rim edges.
  const sleeveOutwardBias = 0.0055;
  const sleevePos = [];
  const sleeveNorm = [];
  let sleeveMinS = Infinity;
  let sleeveMaxS = -Infinity;

  for (const sleeve of sleeveMeshes) {
    const oldGeo = sleeve.geometry;
    const geo = oldGeo.clone();
    oldGeo.dispose();
    sleeve.geometry = geo;

    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    const verts = collectReferencedIndices(geo);
    let sleeveModified = false;

    for (let i = 0; i < verts.length; i++) {
      const idx = verts[i];
      let sx = pos.getX(idx), sy = pos.getY(idx), sz = pos.getZ(idx);
      const [snx, sny, snz] = unitNormal(norm, idx);
      const p = project(sx, sy, sz);
      const axialDot = Math.abs(snx * p.d[0] + sny * p.d[1] + snz * p.d[2]);
      const radialDot = snx * p.rx + sny * p.ry + snz * p.rz;
      if (axialDot > 0.72 || radialDot < 0.15) continue;
      if (p.s < sleeveMinS) sleeveMinS = p.s;
      if (p.s > sleeveMaxS) sleeveMaxS = p.s;
      sx += snx * sleeveOutwardBias;
      sy += sny * sleeveOutwardBias;
      sz += snz * sleeveOutwardBias;
      pos.setXYZ(idx, sx, sy, sz);
      sleeveModified = true;
      sleevePos.push(sx, sy, sz);
      sleeveNorm.push(snx, sny, snz);
    }
    if (sleeveModified) {
      pos.needsUpdate = true;
      geo.computeBoundingSphere();
    }
  }

  const sleeveVertCount = sleevePos.length / 3;
  const targetClearance = 0.011;

  // 2. Recess bare-arm vertices covered by the short sleeve band radially inward
  //    around the true sloped 3D arm axis (preserving forearm & shoulder volume).
  for (const bare of bareMeshes) {
    const bareRange = absXRange([bare]);
    if (bare !== mainBare && bareRange.max <= sleeveRange.max + 0.008) {
      bare.visible = false;
      result.hiddenMeshes++;
      continue;
    }

    const oldGeo = bare.geometry;
    const geo = oldGeo.clone();
    oldGeo.dispose();
    bare.geometry = geo;

    const pos = geo.attributes.position;
    const verts = collectReferencedIndices(geo);
    let modified = false;

    for (let vi = 0; vi < verts.length; vi++) {
      const idx = verts[vi];
      const bx = pos.getX(idx), by = pos.getY(idx), bz = pos.getZ(idx);
      const p = project(bx, by, bz);
      if (p.s < sleeveMinS - 0.025 || p.s > sleeveMaxS + 0.016) continue;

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
      if (bestJ < 0 || bestD2 > 0.055 * 0.055) continue;

      const j3 = bestJ * 3;
      const out = (bx - sleevePos[j3]) * sleeveNorm[j3]
        + (by - sleevePos[j3 + 1]) * sleeveNorm[j3 + 1]
        + (bz - sleevePos[j3 + 2]) * sleeveNorm[j3 + 2];

      if (out > -targetClearance && p.r > 0.018) {
        const edgeFade = p.s <= sleeveMaxS
          ? 1
          : Math.max(0, Math.min(1, (sleeveMaxS + 0.016 - p.s) / 0.016));
        const maxSafe = Math.max(0, p.r - 0.018);
        const push = Math.min(0.024, maxSafe, (out + targetClearance) * edgeFade);
        if (push > 1e-5) {
          pos.setXYZ(idx, bx - p.rx * push, by - p.ry * push, bz - p.rz * push);
          modified = true;
          result.recessedVertices++;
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

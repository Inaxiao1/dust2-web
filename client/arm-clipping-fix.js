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
 * 2. Native shoulder geometry preservation:
 *    NEVER extrude proximal shoulder loops past the `arm_upper_L/R` joint pivot
 *    (`|X| ~ 0.182`). Extruding rigid rings back past the shoulder joint turns
 *    the upper arm into a seesaw lever during default knife light slashes
 *    (`default_ct/shoot`, `default_t/shoot`, `shoot2`), swinging the extruded
 *    stump cap directly in front of the camera (`camZ ~ -0.03 to -0.21`).
 *    Valve's native arm termination combined with CS2's true `viewmodel_fov 68`
 *    (`cs2FovToVertical(68) ≈ 53.7°`) keeps proximal shoulder ends cleanly
 *    outside the desktop camera frustum.
 */
import * as THREE from 'three';

const BARE_ARM_RE = /bare_arm/i;
const GLOVE_RE = /glove|hedge\s*maze/i;
const WATCH_RE = /watch/i;
const SHORT_SLEEVE_RADIAL_CLEARANCE = 0.007;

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
  // Keep native bare-arm geometry 100% untouched.
  if (!sleeveMeshes.length) {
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
    return result;
  }

  // Short/rolled-sleeve agents (t-phoenix, t-enforcer):
  // Keep 100% of main bare-arm vertices & triangles untouched (zero muscle/joint
  // pinch and zero hollow forearm gaps). Hide redundant inner bare-arm patch
  // (t-phoenix prim[1]) and expand ONLY the rolled sleeve radially outward around
  // the sloped arm cylinder.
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

  return result;
}

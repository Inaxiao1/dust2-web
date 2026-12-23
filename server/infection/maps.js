import { pyramidDefense } from './pyramid-defense.js';
import { pyramidWalls } from './pyramid-walls.js';
import { wallPositions } from '../../shared/infection-walls.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BoxGeometry, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { initPhysics, isHullClear, floorHeight, raycastWorld } from '../../shared/physics.js';

// One worker owns one physics world. Rooms on that worker share the immutable map.
export const maps = {
  pyramid: {
    name: '日轮石室',
    lighting: 'skylight',
    walls: pyramidWalls(),
    defense: pyramidDefense,
    file: 'LostCities/Pyramid2/preview/Pyramid.glb',
    points: 'LostCities/Pyramid2/preview/points.json',
    ao: 'LostCities/Pyramid2/ao.txt',
    exclude: ['Vault'],
    ladders: [-11, 5.5].map((x, i) => ({
      id: i + 1,
      bottom: [x, 0, 11.425],
      top: [x, 3.7, 11.425],
      width: 1.08,
      normal: [0, -1],
      exits: [[x, 3.7, 12.2]],
    })),
    center: [-3, 6],
  },
  depot: {
    name: '训练仓',
    center: [0, 0],
    boxes: [
      [0, -0.5, 0, 36, 1, 36],
      [-18, 2, 0, 1, 5, 36],
      [18, 2, 0, 1, 5, 36],
      [0, 2, 18, 36, 5, 1],
      [0, 2, -18, 36, 5, 1],
      [-5, 1, 0, 3, 2, 7],
      [5, 1, 0, 3, 2, 7],
      [-5, 0.5, 4.5, 3, 1, 2],
      [5, 0.5, -4.5, 3, 1, 2],
      [0, 0.55, -8, 5, 1.1, 2],
      [0, 0.55, 8, 5, 1.1, 2],
    ],
    points: Array.from({ length: 20 }, (_, i) => [
      14 * Math.cos((i * Math.PI) / 10),
      0,
      14 * Math.sin((i * Math.PI) / 10),
    ]),
  },
};

async function loadGeometry(buffer, exclude) {
  const view = new DataView(buffer);
  const len = view.getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, len)));
  // Only embedded, static triangles. Do not decode images or fetch external URIs in the server.
  if (doc.buffers.length !== 1 || doc.buffers[0].uri || doc.skins?.length)
    throw Error('Expected self-contained static GLB');
  delete doc.images;
  delete doc.textures;
  delete doc.materials;
  for (const mesh of doc.meshes) for (const p of mesh.primitives) delete p.material;
  const bytes = new Uint8Array(buffer);
  bytes.fill(32, 20, 20 + len);
  bytes.set(new TextEncoder().encode(JSON.stringify(doc)), 20);
  const { scene } = await new GLTFLoader().parseAsync(buffer, '');
  scene.updateMatrixWorld(true);
  const positions = [],
    v = new Vector3();
  scene.traverseVisible((o) => {
    if (!o.isMesh || exclude.includes(o.name)) return;
    const g = o.geometry,
      pos = g.attributes.position;
    for (let i = 0; i < (g.index?.count ?? pos.count); i++) {
      v.fromBufferAttribute(pos, g.index ? g.index.getX(i) : i).applyMatrix4(o.matrixWorld);
      positions.push(v.x, v.y, v.z);
    }
  });
  return positions;
}

export async function loadMap(key, root, registry = maps) {
  if (!Object.hasOwn(registry, key)) throw Error('Unknown map ' + key);
  const {
    name,
    center,
    boxes,
    file,
    points,
    ao,
    exclude = [],
    ladders = [],
    walls = [],
    lighting,
  } = registry[key];
  if (
    !Array.isArray(center) ||
    center.length !== 2 ||
    !center.every(Number.isFinite) ||
    !points ||
    !!boxes === !!file
  )
    throw Error('Invalid map definition ' + key);
  const asset = file && (await readFile(resolve(root, file)));
  const triangles = asset
    ? await loadGeometry(asset.buffer.slice(asset.byteOffset, asset.byteOffset + asset.byteLength), exclude)
    : boxes.flatMap(([x, y, z, w, h, d]) =>
        Array.from(new BoxGeometry(w, h, d).translate(x, y, z).toNonIndexed().attributes.position.array)
      );
  for (const wall of walls) triangles.push(...wallPositions(wall));
  if (!triangles.length || triangles.length % 9 || !triangles.every(Number.isFinite))
    throw Error('Invalid map geometry');
  initPhysics(triangles, null, {
    mapPatches: false,
    customLadders: ladders,
    airMovement: 'source',
    map: { id: 'infection_' + key, sourceSha256: 'local' },
  });
  const raw = typeof points === 'string' ? JSON.parse(await readFile(resolve(root, points), 'utf8')) : points;
  const spawns = [];
  for (const [x, h, z] of raw) {
    if (![x, h, z].every(Number.isFinite)) throw Error('Invalid spawn point');
    const floor = floorHeight(x, z, h + 0.6, 1.6);
    if (floor === null) continue;
    const p = { x, y: floor + 0.015, z, yaw: Math.atan2(x - center[0], z - center[1]) };
    const view = p.yaw;
    let best = -Infinity;
    for (let i = 0; i < 16; i++) {
      const yaw = view + (i * Math.PI) / 8;
      const clearance =
        raycastWorld({ ...p, y: p.y + 1.54 }, { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) }, 15) ?? 15;
      const score = clearance + Math.cos(view - yaw) * 4;
      if (score > best) {
        best = score;
        p.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      }
    }
    if (isHullClear(p) && !spawns.some((q) => Math.hypot(x - q.x, z - q.z) < 0.85)) spawns.push(p);
  }
  if (spawns.length < 16) throw Error('Need 16 safe spawns, found ' + spawns.length);
  const shading = ao ? await readFile(resolve(root, ao), 'utf8').catch(() => null) : null;
  return {
    key,
    name,
    boxes,
    center,
    ladders,
    walls,
    defense: registry[key].defense,
    exclude,
    lighting,
    spawns,
    asset,
    shading,
    triangles: triangles.length / 9,
  };
}
export function clearLine(a, b) {
  const dir = new Vector3().subVectors(b, a),
    distance = dir.length();
  return distance < 0.001 || raycastWorld(a, dir, distance - 0.01) === null;
}
export function spawnFor(spawns, others, team) {
  let best,
    rank = -Infinity;
  for (const point of spawns) {
    let near = 30,
      visible = 0;
    for (const q of others) {
      const d = Math.hypot(q.x - point.x, q.z - point.z, q.y - point.y);
      if (d < 1.4) {
        near = -100;
        break;
      }
      near = Math.min(near, d);
      if (q.team !== team && d < 23 && clearLine({ ...q, y: q.y + 1.45 }, { ...point, y: point.y + 1.45 }))
        visible++;
    }
    const score = near - visible * 7;
    if (score > rank) {
      best = point;
      rank = score;
    }
  }
  return best;
}

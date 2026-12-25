import fs from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { readModelGlb, writeModelGlb, sharedMaterialRig } from '../server/model-glb.js';
import { loadMap } from '../server/infection/maps.js';
import { navigation } from '../server/infection/bots.js';
import { infectionRoles } from '../shared/infection.js';
import { infectionModelPath } from '../shared/infection-models.js';

async function compactBody(buf) {
  const { doc, data } = readModelGlb(buf);
  const norm = doc.textures[doc.materials[0].normalTexture.index].source;
  let parts = [],
    size = 0;
  for (const [i, v] of doc.bufferViews.entries()) {
    const a = v.byteOffset || 0;
    let b = data.subarray(a, a + v.byteLength);
    const idx = doc.images.findIndex((x) => x.bufferView === i);
    if (idx >= 0) {
      const meta = await sharp(b).metadata();
      b = await sharp(b)
        .webp({ quality: idx === norm ? 95 : 90, alphaQuality: 100, effort: 5 })
        .toBuffer();
      const out = await sharp(b).metadata();
      assert.equal(meta.width, out.width);
      assert.equal(meta.height, out.height);
      doc.images[idx].mimeType = 'image/webp';
    }
    v.byteOffset = size;
    v.byteLength = b.length;
    let pad = Buffer.alloc((4 - (b.length % 4)) % 4);
    parts.push(b, pad);
    size += b.length + pad.length;
  }
  doc.extensionsRequired = doc.extensionsUsed = ['EXT_texture_webp'];
  for (const t of doc.textures) {
    t.extensions = { EXT_texture_webp: { source: t.source } };
    delete t.source;
  }
  doc.buffers[0].byteLength = size;
  const packed = writeModelGlb(doc, parts);
  const before = readModelGlb(buf),
    after = readModelGlb(packed);
  for (const key of ['skins', 'animations', 'meshes', 'accessors', 'nodes'])
    assert.deepEqual(before.doc[key], after.doc[key]);
  for (const { bufferView: i } of before.doc.accessors) {
    const part = ({ doc, data }) => {
      const v = doc.bufferViews[i],
        a = v.byteOffset || 0;
      return data.subarray(a, a + v.byteLength);
    };
    assert(part(before).equals(part(after)));
  }

  return packed;
}

export async function packPyramid(root, write) {
  const map = await loadMap('pyramid', root);
  const models = {};
  const save = (name, data) => {
    const path = 'assets/infection/' + name + '.glb';
    return write(path, data) || path;
  };
  const arenaPath = save('arena', map.asset);
  for (const role of new Set(
    Object.values(infectionRoles)
      .map((r) => r.model)
      .filter(Boolean),
  )) {
    const read = (view) =>
      fs.readFileSync(
        resolve(root, 'InfectionActors', view === 'first' ? 'Fitted' : '.', infectionModelPath(role, view)),
      );
    const body = read('third');
    const rig = sharedMaterialRig(body, read('first'));
    assert(rig, 'Missing shared first-person material for ' + role);
    const third = save(role + '-third', await compactBody(body));
    const first = save(role + '-rig', rig);
    models[role] = { third, rig: first, rigBytes: rig.length };
  }
  return {
    catalog: infectionRoles,
    models,
    map: {
      arenaPath,
      key: map.key,
      name: map.name,
      center: map.center,
      radar: navigation(map).radar,
      boxes: map.boxes,
      ladders: map.ladders,
      walls: map.walls,
      exclude: map.exclude,
      lighting: map.lighting,
      ao: map.shading,
    },
  };
}

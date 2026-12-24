import { createHash } from 'node:crypto';
import { sharedMaterialRig } from './model-glb.js';

// Keep the original views available even when a client cannot use the compact rig.
// The file table is an allowlist. A change to a view gets a new browser cache key.
export async function registerRoleModels(files, catalog, read) {
  const models = Object.create(null);
  for (const role of new Set(
    Object.values(catalog)
      .map((r) => r.model)
      .filter(Boolean)
  )) {
    if (!/^[a-zA-Z0-9_-]+$/.test(role)) throw Error('Invalid role model name');
    const descriptor = (models[role] = {});
    function add(view, bytes) {
      const path = '/' + role + '-' + view + '.glb';
      const version = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
      files.set(path, ['model/gltf-binary', bytes]);
      descriptor[view] = path + '?v=' + version;
    }
    const pair = {};
    for (const view of ['third', 'first']) {
      try {
        pair[view] = await read(role, view);
        add(view, pair[view]);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (pair.third && pair.first) {
      const rig = sharedMaterialRig(pair.third, pair.first);
      if (rig) {
        add('rig', rig);
        descriptor.rigBytes = rig.length;
      }
    }
  }
  return models;
}

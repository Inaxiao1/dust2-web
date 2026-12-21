import {AGENT_ASSETS} from '../shared/agent-assets.js';
import {AGENT_ARM_ASSETS} from '../shared/agent-arm-assets.js';
import {GLOVE_MODELS,getGlove} from '../shared/gloves.js';
import {getSkin} from '../shared/skins.js';
import {STARTER_SKINS} from '../shared/progression.js';

// Only wait for package files in a Toy join. Runtime actors request the
// equipped originals as they become visible. Never mutate the saved loadout.
export function roomLocalAssets(rt) {
  const local = path => !path || rt.bundledAssetSet.has(path) ||
    rt.bundledGzAssetSet.has(path) || rt.bundledZstAssetSet.has(path);
  const ready = skin => skin && local(skin.model) && local(skin.animation?.model);
  return {
    agent: id => !!AGENT_ASSETS[id] && local(AGENT_ASSETS[id].model),
    arms: id => !!AGENT_ARM_ASSETS[id] && local(AGENT_ARM_ASSETS[id].model),
    glove(id) {
      const g = getGlove(id);
      return g && [g.colorMap,g.ormMap,g.normalMap,GLOVE_MODELS[g.modelType]?.model].every(local);
    },
    hands(ids) {
      const result = new Set();
      for (const id of ids) {
        const skin = getSkin(id);
        if (!skin) continue;
        if (ready(skin)) result.add(skin.id);
        else {
          const starter = getSkin(STARTER_SKINS[skin.weapon]);
          if (ready(starter)) result.add(starter.id);
        }
      }
      return [...result];
    },
  };
}

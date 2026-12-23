import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { matchModes } from '../shared/match-modes.js';
import { arsenals } from '../shared/infection.js';

// Only trusted server code can register a process. Never serialize paths or worker env to the lobby.
const bindings = [
  {
    mode: 'infection',
    flag: 'PERF_INFECTION',
    entry: 'server/infection/host.js',
    env: { INFECTION_MAP: 'pyramid' },
    assets: ['Pyramid.glb', 'points.json'].map((file) => '../地图评估/LostCities/Pyramid2/preview/' + file),
    map: {
      id: 'de_pyramid',
      name: 'Pyramid',
      nameZh: '日轮石室',
      preview: 'de_pyramid-thumb.jpg',
      primaryWeapons: Object.keys(arsenals).filter((id) => id !== 'deagle'),
    },
  },
];

export function localModeMaps({
  enabled,
  repo,
  reserved,
  env = process.env,
  registry = matchModes,
  entries = bindings,
}) {
  const catalog = new Map(),
    workers = new Map();
  if (enabled)
    for (const { mode, flag, map, entry, env: workerEnv, assets } of entries) {
      if (env[flag] !== '1') continue;
      if (
        !registry.modes[mode] ||
        registry.modes[mode].standard ||
        !/^de_[a-z0-9_]+$/.test(map.id) ||
        reserved.has(map.id) ||
        workers.has(map.id) ||
        !entry
      )
        throw Error('Invalid mode binding ' + mode + '/' + map.id);
      if (!assets.every((file) => existsSync(resolve(repo, file)))) continue;
      catalog.set(map.id, { ...map, modes: [mode] });
      workers.set(map.id, { entry, env: workerEnv });
    }
  return { catalog, workers };
}

import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').trim();

export function releaseNotices() {
  const entries = [
    ['dust2-web · MIT', read('LICENSE.md')],
    ['第三方声明与素材来源', read('THIRD-PARTY-NOTICES.md')],
    ['Three.js · MIT', read('node_modules/three/LICENSE')],
    ['three-mesh-bvh · MIT', read('node_modules/three-mesh-bvh/LICENSE')],
    ['meshoptimizer · MIT', read('docs/licenses/meshoptimizer.txt')],
    ['fflate · MIT', read('docs/licenses/fflate.txt')],
    ['zstddec / Zstandard · MIT / BSD-3-Clause', read('docs/licenses/zstddec.txt')],
    ['Barlow Condensed · SIL OFL 1.1', read('scripts/maps/mode-ui/type/OFL.txt')],
    ['Kenney · CC0', read('docs/assets-sources/kenney-impact-sounds.txt')],
    ['Quaternius · CC0', read('docs/assets-sources/quaternius.txt')],
    ['ws · MIT', read('node_modules/ws/LICENSE')],
    ['Vite · MIT', read('node_modules/vite/LICENSE.md').split('# Licenses of bundled dependencies')[0].trim()],
  ];
  if (!entries[0][1].includes('Copyright (c) 2026 the dust2-web contributors')
      || entries.some(([title, body]) => !body || (title.includes('MIT') && !body.includes('Permission is hereby granted')))) {
    throw Error('Missing copyright or license in release notices');
  }
  return entries;
}

export function noticeText(entries) {
  return entries.map(([title, body]) => '=== ' + title + ' ===\n\n' + body).join('\n\n') + '\n';
}

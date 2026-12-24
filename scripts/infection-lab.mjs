// Bundle the same pure simulation into a standalone, offline review page.
import { readFileSync, writeFileSync } from 'node:fs';
import { infectionRoles, infectionRules } from '../shared/infection.js';
const [out] = process.argv.slice(2);
if (!out || !out.endsWith('.html')) throw Error('Specify an output .html path');
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
writeFileSync(
  out,
  read('infection-lab.html').replace('/* RULES */', () =>
    read('../server/infection-round.js')
      .replace(/^export \{\s*infectionRules\s*\};/m, '')
      .replace(
        /^import .*infection\.js';/m,
        () =>
          'const { infectionRoles, infectionRules } = ' +
          JSON.stringify({ infectionRoles, infectionRules }) +
          ';'
      )
  )
);

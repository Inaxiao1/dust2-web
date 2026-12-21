import {readFileSync,writeFileSync} from 'node:fs';
const file=name=>new URL(name,import.meta.url);
const read=name=>readFileSync(file(name),'utf8');
writeFileSync(file('preview.html'),read('template.html').replace('/* engine */',read('../../shared/hinged-panel.js').replaceAll('export function','function')));

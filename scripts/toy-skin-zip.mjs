import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'three/addons/libs/fflate.module.js';

export const ZIP_TARGET = 146_500_000;
const options = { level: 9, mtime: new Date(2020, 0, 1) };

// The skin files are already compressed. No second DEFLATE pass for Zstd.
function entry(name, bytes) {
  return name.endsWith('.zst.glb') ? [bytes, { level: 0 }] : bytes;
}

export function zipDirectory(root) {
  const files = {};
  for (const name of fs.readdirSync(root, {recursive:true}).sort()) {
    const file = path.join(root, name);
    if (fs.statSync(file).isFile()) {
      const rel = name.split(path.sep).join('/');
      files[rel] = entry(rel, fs.readFileSync(file));
    }
  }
  return zipSync(files, options);
}

// ZIP entries compress independently. Count the end-of-directory record only once.
export function entryBytes(name, bytes) {
  return zipSync({[name]: entry(name, bytes)}, options).length - 22;
}

export function selectSkins(candidates, budget, shellBytes) {
  // Each gun finish has a unique model. Shared animations are already in the base.
  const sorted = candidates.slice().sort((a,b) => a.cost - b.cost);
  const selected = [];
  let total = 0;
  for (const item of sorted) {
    if (total + item.cost + shellBytes([...selected, item]) > budget) break;
    total += item.cost;
    selected.push(item);
  }
  // Spend spare bytes on higher-priority finishes without reducing the count.
  const priority = new Map(candidates.map((item, rank) => [item, rank]));
  for (const candidate of candidates) {
    if (selected.includes(candidate)) continue;
    const index = selected.findLastIndex(item => priority.get(item) > priority.get(candidate));
    if (index < 0) continue;
    const next = selected.slice();
    next[index] = candidate;
    const cost = total + candidate.cost - selected[index].cost;
    if (cost + shellBytes(next) <= budget) {
      total = cost;
      selected[index] = candidate;
    }
  }
  return selected;
}

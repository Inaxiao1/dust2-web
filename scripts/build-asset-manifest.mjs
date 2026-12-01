import { readFile, writeFile, readdir, rename, stat, mkdir } from 'node:fs/promises';
import {splitViewmodelAnimations} from './split-viewmodel-animations.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip,brotliCompress,constants } from 'node:zlib';
import {AGENT_ASSETS} from '../shared/agent-assets.js';
import {AGENT_ARM_ASSETS} from '../shared/agent-arm-assets.js';
import {getSkin,DEFAULT_SKINS} from '../shared/skins.js';
import {STARTER_SKINS} from '../shared/progression.js';

const root = path.resolve('public');
const files = new Set();
const compress = promisify(gzip);
const brotli=promisify(brotliCompress);
async function compressEntry(relative){
  const source=path.join(root,relative);
  let content;
  try{content=await readFile(source);}catch(error){if(error.code==='ENOENT')return;throw error;}
  for(const [suffix,encode] of [['.gz',compress],['.br',data=>brotli(data,{params:{[constants.BROTLI_PARAM_QUALITY]:6}})]]){
    const packed=await encode(content);
    const temporary=source+suffix+'.'+process.pid+'.tmp';
    await writeFile(temporary,packed);
    await rename(temporary,source+suffix);
  }
}
async function add(relative, group) {
  if (files.has(relative)) return;
  files.add(relative);
  const content = await readFile(path.join(root, relative));
  entries.push({ path: relative.replaceAll('\\', '/'), bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'), group });
  if(relative==='assets/viewmodel/animations.glb'){
    const families={};
    const dir='assets/viewmodel/optional/clips';
    await mkdir(path.join(root,dir),{recursive:true});
    for(const [id,packed] of splitViewmodelAnimations(content)){
      const file=dir+'/'+id+'.glb',destination=path.join(root,file),tmp=destination+'.'+process.pid+'.tmp';
      await writeFile(tmp,packed);await rename(tmp,destination);await compressEntry(file);
      families[id]={bytes:packed.length,sha256:createHash('sha256').update(packed).digest('hex')};
    }
    entries.at(-1).families=families;
  }
  if (relative.endsWith('.gltf')) {
    const gltf = JSON.parse(content);
    for (const item of [...gltf.buffers || [], ...gltf.images || []]) if (item.uri && !item.uri.startsWith('data:')) {
      if (/^[a-z]+:/i.test(item.uri)) throw new Error('Runtime assets must be local: ' + item.uri);
      await add(path.posix.join(path.posix.dirname(relative), decodeURIComponent(item.uri)), group);
    }
  }
}
async function walk(dir, group) {
  for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
    const file = dir + '/' + entry.name;
    if(file==='assets/viewmodel/arms.glb'||file==='assets/characters-cs2/popular')continue;
    if (entry.isDirectory() && !['optional','arms'].includes(entry.name)) await walk(file, group);
    else if (/\.(glb|gltf|bin|webp|png|jpe?g|mp3|wav|ogg|svg)$/i.test(file)) await add(file, group);
  }
}
let entries = [];
const startupFiles=new Set(['assets/characters-cs2/animations.glb','assets/viewmodel/animations.glb']);
for(const id of ['ct-sas','t-phoenix']){startupFiles.add(AGENT_ASSETS[id].model);startupFiles.add(AGENT_ARM_ASSETS[id].model);}
for(const loadout of [STARTER_SKINS,DEFAULT_SKINS]){
  for(const weapon of ['m4a1','ak47','pistol','usp','knife']){
    const skin=getSkin(loadout[weapon]);
    if(skin){startupFiles.add(skin.model);if(skin.animation)startupFiles.add(skin.animation.model);}
  }
}
for(const file of startupFiles)await compressEntry(file);
await add('assets/map-cs2/dust2-web.gltf', 'map');
await add('assets/map/positions.f32', 'collision');
await walk('assets/audio', 'audio');
await add('assets/audio/cs2/manifest.json', 'audio');
await add('assets/audio/music/manifest.json','audio');
await walk('assets/characters-cs2','characters');
for(const id of ['ct-sas','t-phoenix'])await add(`assets/characters-cs2/arms/${id}.glb`,'characters');
await walk('assets/weapons/cs2-loadout/previews','weapons');
await walk('assets/ui-cs2','interface');
for (const dir of ['assets/viewmodel']) {
  if (await stat(path.join(root, dir)).catch(() => null)) await walk(dir, 'weapons');
}
// Gun and utility models are fetched on equip; only their previews and shared
// arm animation bundle belong to the initial download.
async function writeManifest(name){
 entries.sort((a,b)=>a.path.localeCompare(b.path));
 const version=createHash('sha256').update(JSON.stringify(entries)).digest('hex').slice(0,16);
 const manifest={version,totalBytes:entries.reduce((sum,entry)=>sum+entry.bytes,0),files:entries};
 await writeFile(path.join(root,'assets',name),JSON.stringify(manifest));
 console.log(`${name} ${version}: ${entries.length} files, ${(manifest.totalBytes/1048576).toFixed(1)} MiB`);
}
await writeManifest('asset-manifest.json');
entries=entries.filter(entry=>entry.group!=='map');files.clear();entries.forEach(entry=>files.add(entry.path));
await add('assets/map-mobile/dust2-clear.gltf','map');
await writeManifest('asset-manifest-mobile.json');

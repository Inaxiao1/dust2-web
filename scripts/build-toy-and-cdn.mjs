/**
 * Builds two decoupled zero-server-egress static deployment bundles:
 *   1. artifacts/deploy/toy-package/  — Pure static frontend + core assets + .gz 9-map runtime,
 *                                       strictly capped under Bilibili Toy's 128 MB limit (default 124 MB).
 *   2. artifacts/deploy/cdn-bundle/   — Complete static CDN mirror (optional skins, extra agents,
 *                                       music kits, CS2 original textures, all 9 maps, radars & previews).
 *
 * Usage:
 *   node scripts/build-toy-and-cdn.mjs \
 *     --game-origin=https://ws.your-domain.com \
 *     --cdn-base=https://cdn.your-domain.com \
 *     [--toy-limit-mb=124] \
 *     [--toy-maps=auto|none]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { SKINS } from '../shared/skins.js';
import { TOY_FOLLOW_SKIN_IDS, TOY_TRIPLE_SKIN_IDS } from '../shared/progression.js';
import { UTILITY_ASSETS } from '../shared/utility-assets.js';
import { AGENT_ASSETS } from '../shared/agent-assets.js';
import { AGENT_ARM_ASSETS } from '../shared/agent-arm-assets.js';
import { buildOfflineMapManifests } from '../server/offline-map-manifests.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const PUBLIC = path.join(ROOT, 'public');
const MAPS_SRC = path.join(ROOT, 'artifacts', 'performance-maps', 'maps-v1');
const MODE_UI = path.join(ROOT, 'scripts', 'maps', 'mode-ui');
const MODE_PREVIEWS = path.join(ROOT, 'scripts', 'maps', 'mode-previews');

const TOY_OUT = path.join(ROOT, 'artifacts', 'deploy', 'toy-package');
const CDN_OUT = path.join(ROOT, 'artifacts', 'deploy', 'cdn-bundle');

function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const gameOrigin = getArg('game-origin', 'https://ws.example.com').replace(/\/+$/, '');
const gameOriginsRaw = getArg('game-origins', '');
const gameOrigins = (() => {
  const out = [];
  const push = (raw) => {
    const clean = String(raw || '').trim().replace(/\/+$/, '');
    if (!clean) return;
    try {
      const u = new URL(clean);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && !out.includes(u.origin)) {
        out.push(u.origin);
      }
    } catch {}
  };
  if (gameOriginsRaw) {
    for (const part of gameOriginsRaw.split(',')) push(part);
  }
  push(gameOrigin);
  return out.length ? out : [gameOrigin];
})();
const primaryGameOrigin = gameOrigins[0];
const cdnBase = getArg('cdn-base', 'https://cdn.example.com').replace(/\/+$/, '');
const toyLimitMB = Math.max(20, Math.min(127.5, Number(getArg('toy-limit-mb', '124')) || 124));
const toyLimitBytes = Math.floor(toyLimitMB * 1_000_000); // Strict decimal MB cap (124 MB = 118.25 MiB < 128 MB!)
const toyMapsMode = getArg('toy-maps', 'auto'); // 'auto' | 'none'

if (!fs.existsSync(path.join(DIST, 'private.html'))) {
  throw new Error('dist/private.html missing — run `npm run build` first.');
}

fs.rmSync(TOY_OUT, { recursive: true, force: true });
fs.rmSync(CDN_OUT, { recursive: true, force: true });
fs.mkdirSync(TOY_OUT, { recursive: true });
fs.mkdirSync(CDN_OUT, { recursive: true });

let toyBytes = 0;
let toyFiles = 0;
const bundledAssets = [];
const bundledGzAssets = [];
const bundledMaps = [];

function writeToyBuffer(relPath, buf) {
  const dst = path.join(TOY_OUT, relPath);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, buf);
  toyBytes += buf.length;
  toyFiles++;
  return buf.length;
}

function copyToyFile(src, relPath) {
  return writeToyBuffer(relPath, fs.readFileSync(src));
}

function writeToyGzipped(src, relPath) {
  const gzSidecar = src + '.gz';
  const buf = fs.existsSync(gzSidecar) ? fs.readFileSync(gzSidecar) : zlib.gzipSync(fs.readFileSync(src), { level: 9 });
  return writeToyBuffer(relPath + '.gz', buf);
}

function copyTreeToToy(srcDir, relPrefix, filter = null) {
  let bytes = 0;
  if (!fs.existsSync(srcDir)) return bytes;
  for (const e of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, e.name);
    const r = path.posix.join(relPrefix, e.name);
    if (e.isDirectory()) bytes += copyTreeToToy(s, r, filter);
    else if (!filter || filter(s, e.name)) bytes += copyToyFile(s, r);
  }
  return bytes;
}

// =========================================================================
// PART 1: BUILD TOY STATIC PACKAGE (STRICTLY < 128 MB)
// =========================================================================
const breakdown = {};

// Layer 1: Frontend Shell (HTML, UI, Vite JS/CSS/fonts/skies, previews, radars, catalog)
let layerStart = toyBytes;

// 1a. Lobby index.html (relative paths + runtime-config.js)
let lobbyHtml = fs.readFileSync(path.join(MODE_UI, 'index.html'), 'utf8');
lobbyHtml = lobbyHtml
  .replaceAll('/perf/ui/', './ui/')
  .replaceAll('/perf/assets/', './assets/')
  .replaceAll('/perf/mode-previews/', './mode-previews/')
  .replaceAll('/perf/radars/', './radars/')
  .replaceAll('href="/perf/"', 'href="./index.html"')
  .replaceAll('href="./"', 'href="./index.html"')
  .replace('<script type="module" src="./ui/screen.js"></script>', '<script src="./runtime-config.js"></script>\n  <script type="module" src="./ui/screen.js"></script>');
writeToyBuffer('index.html', Buffer.from(lobbyHtml, 'utf8'));

// 1b. Match runtime play.html (root-level relative paths + runtime-config.js, no <base> tag per Toy preflight)
let playHtml = fs.readFileSync(path.join(DIST, 'private.html'), 'utf8');
playHtml = playHtml
  .replace('<!-- MAP_LIBRARY_BASE -->', '<script src="./runtime-config.js"></script>')
  .replaceAll('src="/assets/', 'src="./assets/')
  .replaceAll('href="/assets/', 'href="./assets/')
  .replaceAll('href="./"', 'href="./index.html"')
  .replaceAll('href="../../"', 'href="./index.html"');
if (!playHtml.includes('runtime-config.js')) {
  playHtml = playHtml.replace('<head>', '<head><script src="./runtime-config.js"></script>');
}
writeToyBuffer('play.html', Buffer.from(playHtml, 'utf8'));

// 1c. mode-ui, mode-previews, radars, catalog, icons, Vite dist root assets
copyTreeToToy(MODE_UI, 'ui', (_s, name) => name !== 'index.html' && !name.endsWith('.txt'));
copyTreeToToy(MODE_PREVIEWS, 'mode-previews');
copyTreeToToy(path.join(MAPS_SRC, 'radars'), 'radars');
copyToyFile(path.join(MAPS_SRC, 'catalog.json'), 'catalog.json');
const offlineManifestsJson = Buffer.from(JSON.stringify(buildOfflineMapManifests(MAPS_SRC)), 'utf8');
writeToyBuffer('offline-maps.json', offlineManifestsJson);
fs.writeFileSync(path.join(CDN_OUT, 'offline-maps.json'), offlineManifestsJson);
copyTreeToToy(path.join(DIST, 'icons'), 'icons');

for (const e of fs.readdirSync(path.join(DIST, 'assets'), { withFileTypes: true })) {
  if (!e.isFile()) continue;
  if (e.name.endsWith('.br') || e.name.endsWith('.gz')) continue;
  const srcPath = path.join(DIST, 'assets', e.name);
  if (e.name.endsWith('.css')) {
    const css = fs.readFileSync(srcPath, 'utf8')
      .replaceAll('../assets/valve-dust2/de_dust2_1_png.png', '../mode-previews/de_dust2-performance.webp')
      .replaceAll('/assets/valve-dust2/de_dust2_1_png.png', '../mode-previews/de_dust2-performance.webp');
    writeToyBuffer('assets/' + e.name, Buffer.from(css, 'utf8'));
  } else {
    copyToyFile(srcPath, 'assets/' + e.name);
  }
}
bundledAssets.push('assets/asset-manifest.json', 'assets/asset-manifest-mobile.json');
breakdown.shellMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Helper to add a public/assets/... file to Toy (auto-gzipping large .glb files!)
const addedPublicAssets = new Set(['assets/asset-manifest.json', 'assets/asset-manifest-mobile.json']);
function addPublicAssetToToy(relPath, { allowGz = true, checkBudget = false } = {}) {
  const clean = relPath.replace(/^\/+/, '');
  if (addedPublicAssets.has(clean)) return true;
  const full = path.join(PUBLIC, clean);
  if (!fs.existsSync(full)) return false;
  const rawSize = fs.statSync(full).size;
  const useGz = allowGz && clean.endsWith('.glb') && rawSize > 80_000;
  let buf;
  if (useGz) {
    const gzPath = path.join(DIST, clean + '.gz');
    buf = fs.existsSync(gzPath) ? fs.readFileSync(gzPath) : zlib.gzipSync(fs.readFileSync(full), { level: 9 });
  } else {
    buf = fs.readFileSync(full);
  }
  if (checkBudget && toyBytes + buf.length > toyLimitBytes) return false;
  addedPublicAssets.add(clean);
  if (useGz) {
    writeToyBuffer(clean + '.gz', buf);
    bundledGzAssets.push(clean);
  } else {
    writeToyBuffer(clean, buf);
    bundledAssets.push(clean);
  }
  return true;
}

// Layer 2: Base startup manifest assets (583 files: core anims .gz, default agents, 449 SFX, UI icons, previews)
layerStart = toyBytes;
const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'assets/asset-manifest.json'), 'utf8'));
for (const f of manifest.files) {
  if (['map', 'collision', 'sky'].includes(f.group)) continue;
  if (/(?:^|\/)assets\/(?:map-cs2|map-mobile|valve-dust2)\//.test(f.path)) continue;
  addPublicAssetToToy(f.path, { allowGz: true });
}
breakdown.baseStartupMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 3: All 8 utility models (.glb.gz) + ALL agent & skin WebP thumbnails (instant Armory/Lobby galleries!)
layerStart = toyBytes;
for (const u of Object.values(UTILITY_ASSETS)) {
  if (u.model) addPublicAssetToToy(u.model, { allowGz: true });
}
for (const a of Object.values(AGENT_ASSETS)) {
  if (a.preview?.file) addPublicAssetToToy(a.preview.file, { allowGz: false });
}
for (const s of SKINS) {
  if (s.preview) addPublicAssetToToy(s.preview, { allowGz: false });
}
breakdown.utilitiesAndPreviewsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 4: Pack the 7 hottest full-precision maps (.gz) first (>98% of live matches);
// defer cold overflow maps (de_cache, de_train) until after high-ROI hot agents/music/weapons!
layerStart = toyBytes;
const HOT_MAPS = [
  'de_dust2',
  'de_mirage',
  'de_nuke',
  'de_vertigo',
  'de_anubis',
  'de_ancient',
  'de_inferno',
];
const OVERFLOW_MAPS = [
  'de_cache',
  'de_train',
];
const MAP_PRIORITY = [...HOT_MAPS, ...OVERFLOW_MAPS];
const MAP_FILES = [
  'render/map.mgp',
  'compiled/physics.vidx',
  'compiled/physics-mask.u8',
  'compiled/physics-groups.json',
  'compiled/map.json',
  'compiled/nav.json',
  'entity-collision-policy.json',
];
const NON_WEB_MAP_BIN_EXT = /\.(?:mgp|vidx|u8|f32)$/i;
function tryPackMapToToy(mapId) {
  const dir = path.join(MAPS_SRC, mapId);
  if (!fs.existsSync(path.join(dir, 'render/map.mgp'))) return false;
  const staged = [];
  let mapGzSum = 0;
  for (const rel of MAP_FILES) {
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) continue;
    const gzSide = full + '.gz';
    const buf = fs.existsSync(gzSide) ? fs.readFileSync(gzSide) : zlib.gzipSync(fs.readFileSync(full), { level: 9 });
    // Bilibili Toy CDN allowlists .glb.gz and .json.gz (rejecting custom .mgp/.vidx/.u8 extensions with 404).
    const toyRel = NON_WEB_MAP_BIN_EXT.test(rel) ? `${rel}.glb.gz` : `${rel}.gz`;
    staged.push({ rel: `maps/${mapId}/${toyRel}`, buf });
    mapGzSum += buf.length;
  }
  // Keep 512 KB reserve for runtime-config.js
  if (toyBytes + mapGzSum + 512_000 <= toyLimitBytes) {
    for (const item of staged) writeToyBuffer(item.rel, item.buf);
    bundledMaps.push(mapId);
    return true;
  }
  return false;
}
if (toyMapsMode !== 'none') {
  for (const mapId of HOT_MAPS) tryPackMapToToy(mapId);
}
breakdown.mapsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 5a: Pack the hottest match music cues (neckdeep_01 & valve_cs2_01 — ~4000x traffic ROI in ~3 MB!)
layerStart = toyBytes;
let packedMusicFiles = 0;
const HOT_MUSIC_CUES = /^(?:roundmvpanthem_01|startaction_01-[a-f0-9]+|bombplanted|bombtenseccount|wonround|lostround)\.mp3$/;
for (const kit of ['neckdeep_01', 'valve_cs2_01']) {
  const kitDir = path.join(PUBLIC, 'assets', 'audio', 'music', 'optional', kit);
  if (!fs.existsSync(kitDir)) continue;
  for (const fn of fs.readdirSync(kitDir).sort()) {
    if (!HOT_MUSIC_CUES.test(fn)) continue;
    if (addPublicAssetToToy(`assets/audio/music/optional/${kit}/${fn}`, { allowGz: false, checkBudget: true })) {
      packedMusicFiles++;
    }
  }
}
breakdown.hotMusicMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 5b: Pack top high-traffic optional agents & their first-person arms (.glb.gz)
layerStart = toyBytes;
let packedHotAgents = 0;
const HOT_AGENT_IDS = ['t-miami', 'ct-ava', 'ct-ricksaw', 't-enforcer'];
for (const agentId of HOT_AGENT_IDS) {
  const body = AGENT_ASSETS[agentId]?.model;
  const arms = AGENT_ARM_ASSETS[agentId]?.model;
  if (typeof body === 'string' && addPublicAssetToToy(body, { allowGz: true, checkBudget: true })) packedHotAgents++;
  if (typeof arms === 'string') addPublicAssetToToy(arms, { allowGz: true, checkBudget: true });
}
breakdown.hotAgentsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 5c: Fill remaining headroom (< toyLimitBytes - 100 KB for runtime-config.js) strictly by
// live production CDN traffic ROI:
//  1) All 15 bot-bought & core match vanilla weapons (zero bot weapon CDN egress!)
//  2) All 20 Bilibili Toy Follow + Triple reward skins & knife animations (imported directly from progression.js)
//  3) Earliest milestone / highest-hit skins from production CDN logs
//  4) Remaining stock vanilla weapons if headroom permits
layerStart = toyBytes;
const skinBudgetReserve = 100_000;
const CORE_BOT_AND_MATCH_VANILLAS = [
  'default-ct-vanilla',
  'default-t-vanilla',
  'ak47-vanilla',
  'm4a1-vanilla',
  'm4a4-vanilla',
  'awp-vanilla',
  'usp-vanilla',
  'pistol-vanilla',
  'deagle-vanilla',
  'fiveseven-vanilla',
  'galilar-vanilla',
  'mp9-vanilla',
  'mac10-vanilla',
  'p250-vanilla',
  'tec9-vanilla',
];
const EARLY_UNLOCK_HOT_SKINS = [
  'navaja-vanilla',
  'ak47-slate-1035',
  'deagle-conspiracy',
  'gut-vanilla',
  'sawedoff-vanilla',
  'aug-vanilla',
  'p90-vanilla',
  'famas-vanilla',
  'awp-duality-1222',
  'ak47-nightwish-1141',
];
const HOT_SKIN_IDS = [
  ...CORE_BOT_AND_MATCH_VANILLAS,
  ...TOY_TRIPLE_SKIN_IDS,
  ...TOY_FOLLOW_SKIN_IDS,
  ...EARLY_UNLOCK_HOT_SKINS,
];
const PRIORITY_WEAPONS = [
  'knife', 'pistol', 'usp', 'ak47', 'm4a1', 'm4a4', 'awp', 'deagle',
  'fiveseven', 'galilar', 'mp9', 'mac10', 'p250', 'tec9',
  'sawedoff', 'aug', 'p90', 'famas', 'ssg08', 'ump45', 'xm1014',
  'cz75a', 'hkp2000', 'sg553', 'g3sg1', 'scar20', 'elite', 'mp7', 'mp5sd', 'bizon', 'nova', 'mag7', 'revolver', 'negev', 'm249',
];
const candidateSkins = [];
const addedIds = new Set();
const skinById = new Map(SKINS.map((s) => [s.id, s]));
const pushSkin = (s) => { if (s && !addedIds.has(s.id)) { addedIds.add(s.id); candidateSkins.push(s); } };
for (const id of HOT_SKIN_IDS) {
  const found = skinById.get(id);
  if (!found) throw new Error(`Unknown skin ID in HOT_SKIN_IDS: ${id}`);
  pushSkin(found);
}
for (const w of PRIORITY_WEAPONS) {
  if (w === 'knife') continue;
  pushSkin(SKINS.find((s) => s.weapon === w && s.condition === 'Vanilla'));
}
let packedStarterWeapons = 0;
const packedSkinIds = [];
function tryPackSkinBundle(skin) {
  if (!skin?.model) return false;
  const rels = [skin.model, skin.animation?.model].filter((r) => typeof r === 'string' && !addedPublicAssets.has(r.replace(/^\/+/, '')));
  if (!rels.length) return true;
  // Atomic budget check so a knife model is never packed without its companion animation
  const staged = [];
  let sum = 0;
  for (const relPath of rels) {
    const clean = relPath.replace(/^\/+/, '');
    const full = path.join(PUBLIC, clean);
    if (!fs.existsSync(full)) return false;
    const rawSize = fs.statSync(full).size;
    const useGz = clean.endsWith('.glb') && rawSize > 80_000;
    const gzPath = path.join(DIST, clean + '.gz');
    const buf = useGz
      ? (fs.existsSync(gzPath) ? fs.readFileSync(gzPath) : zlib.gzipSync(fs.readFileSync(full), { level: 9 }))
      : fs.readFileSync(full);
    staged.push({ clean, useGz, buf });
    sum += buf.length;
  }
  if (toyBytes + sum + skinBudgetReserve > toyLimitBytes) return false;
  for (const item of staged) {
    addedPublicAssets.add(item.clean);
    if (item.useGz) {
      writeToyBuffer(item.clean + '.gz', item.buf);
      bundledGzAssets.push(item.clean);
    } else {
      writeToyBuffer(item.clean, item.buf);
      bundledAssets.push(item.clean);
    }
  }
  return true;
}
for (const skin of candidateSkins) {
  if (tryPackSkinBundle(skin)) {
    packedStarterWeapons++;
    packedSkinIds.push(skin.id);
  }
}
// Layer 5d: Soak up final sub-1 MB headroom with tiny high-hit optional weapon viewmodel animations (~0.10-0.16 MB each)
const HOT_OPTIONAL_VIEWMODELS = [
  'assets/viewmodel/optional/aug.glb',
  'assets/viewmodel/optional/p90.glb',
  'assets/viewmodel/optional/famas.glb',
  'assets/viewmodel/optional/g3sg1.glb',
  'assets/viewmodel/optional/cz75a.glb',
  'assets/viewmodel/optional/revolver.glb',
  'assets/viewmodel/optional/hkp2000.glb',
  'assets/viewmodel/optional/ump45.glb',
  'assets/viewmodel/optional/mp5sd.glb',
];
let packedOptionalViewmodels = 0;
for (const rel of HOT_OPTIONAL_VIEWMODELS) {
  const full = path.join(PUBLIC, rel);
  if (!fs.existsSync(full)) continue;
  const gzPath = path.join(DIST, rel + '.gz');
  const buf = fs.existsSync(gzPath) ? fs.readFileSync(gzPath) : zlib.gzipSync(fs.readFileSync(full), { level: 9 });
  if (toyBytes + buf.length + skinBudgetReserve <= toyLimitBytes) {
    if (addPublicAssetToToy(rel, { allowGz: true, checkBudget: true })) packedOptionalViewmodels++;
  }
}
breakdown.starterWeaponsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 6: Pack cold overflow maps if any budget remains under toyLimitBytes (otherwise seamlessly streamed from CDN).
if (toyMapsMode !== 'none') {
  layerStart = toyBytes;
  for (const mapId of OVERFLOW_MAPS) tryPackMapToToy(mapId);
  breakdown.overflowMapsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);
}

// Emit runtime-config.js at the Toy package root
const runtimeConfig = {
  gameServerOrigin: primaryGameOrigin,
  gameServerOrigins: gameOrigins,
  assetBaseURL: `${cdnBase}/assets/`,
  mapBaseURL: `${cdnBase}/maps/`,
  bundledAssets: [...new Set(bundledAssets)].sort(),
  bundledGzAssets: [...new Set(bundledGzAssets)].sort(),
  bundledMaps,
  bundledMapsGz: true,
  bundledMapsBinExt: '.glb',
  staticPlayPath: './play.html',
  staticLobbyPath: './index.html',
};
const runtimeJs = [
  '// Auto-generated by scripts/build-toy-and-cdn.mjs',
  '// Before uploading to Bilibili Toy, replace gameServerOrigin & assetBaseURL/mapBaseURL with your HTTPS domains.',
  'globalThis.__CS2_STATIC_RUNTIME__ = ' + JSON.stringify(runtimeConfig, null, 2) + ';',
  '',
].join('\n');
writeToyBuffer('runtime-config.js', Buffer.from(runtimeJs, 'utf8'));

if (toyBytes > 128 * 1024 * 1024) {
  throw new Error(`Toy package exceeded 128 MiB cap: ${(toyBytes / (1024 * 1024)).toFixed(2)} MiB`);
}

// =========================================================================
// PART 2: BUILD COMPLETE CDN BUNDLE (FOR R2 / TENCENT COS / ALIYUN OSS)
// =========================================================================
let cdnBytes = 0;
let cdnFiles = 0;
function copyCdnFile(src, relPath) {
  const dst = path.join(CDN_OUT, relPath);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  cdnBytes += fs.statSync(dst).size;
  cdnFiles++;
}
function copyTreeToCdn(srcDir, relPrefix, filter = null) {
  if (!fs.existsSync(srcDir)) return;
  for (const e of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, e.name);
    const r = path.posix.join(relPrefix, e.name);
    if (e.isDirectory()) copyTreeToCdn(s, r, filter);
    else if (!filter || filter(s, e.name)) copyCdnFile(s, r);
  }
}

// 2a. All public/assets/* (excluding legacy unused Dust2 raw collision/map JSONs if unwanted? Keep complete assets/!)
copyTreeToCdn(path.join(PUBLIC, 'assets'), 'assets', (_s, name) => !name.endsWith('.DS_Store'));
// 2b. All 9 maps compact runtime (raw files — CDN edge automatically negotiates Brotli/Gzip with browsers!)
copyCdnFile(path.join(MAPS_SRC, 'catalog.json'), 'catalog.json');
copyTreeToCdn(path.join(MAPS_SRC, 'radars'), 'radars');
copyTreeToCdn(MODE_PREVIEWS, 'mode-previews');
for (const mapId of MAP_PRIORITY) {
  const dir = path.join(MAPS_SRC, mapId);
  if (!fs.existsSync(path.join(dir, 'render/map.mgp'))) continue;
  for (const rel of [...MAP_FILES, 'compact-manifest.json', 'READY.json']) {
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) continue;
    copyCdnFile(full, `maps/${mapId}/${rel}`);
    // Also expose flat paths (maps/<id>/map.json, physics.vidx, etc.) for direct web CDN offload
    if (rel.startsWith('compiled/')) {
      copyCdnFile(full, `maps/${mapId}/${rel.slice('compiled/'.length)}`);
    }
  }
}

const uploadGuide = `# CS2-Web 零服务器流量部署清单（Toy 128MB 静态包 + 外部 CDN + 纯逻辑服）

## 1. B站 Toy 上传目录：\`artifacts/deploy/toy-package/\`
- 当前体积：**${(toyBytes / (1024 * 1024)).toFixed(2)} MiB**（${(toyBytes / 1e6).toFixed(2)} MB，严格低于 128 MB 上限）
- 已内置地图（${bundledMaps.length}/9 张）：\`${bundledMaps.join(', ') || '无（全部走 CDN）'}\`
- 已内置默认/核心武器模型（.glb.gz）：${packedStarterWeapons} 把
- 上传前只需修改根目录 \`runtime-config.js\` 的前 3 行：
  - \`gameServerOrigin\`: 你的游戏逻辑服 HTTPS 域名（如 \`https://ws.你的域名\`）
  - \`assetBaseURL\`: 你的 CDN 域名 + \`/assets/\`（如 \`https://cdn.你的域名/assets/\`）
  - \`mapBaseURL\`: 你的 CDN 域名 + \`/maps/\`（如 \`https://cdn.你的域名/maps/\`）

## 2. CDN 对象存储上传目录：\`artifacts/deploy/cdn-bundle/\`
- 当前体积：**${(cdnBytes / 1e6).toFixed(2)} MB**（${cdnFiles} 个文件，含全量皮肤库、额外探员、音乐盒、原版贴图 Dust2 及全部 9 图备份）
- 推荐对象存储 + CDN（详见下方）：
  - **已备案域名**：腾讯云 COS + 腾讯云 EdgeOne/CDN 或 阿里云 OSS + CDN
  - **未备案域名**：Cloudflare R2（0 流量费、10 GB 免费）+ 自定义域名
- 必配响应头：
  - **CORS**：允许 \`GET, HEAD\`，Origin 允许 \`*\`（或你的 Toy 域名与主站域名），暴露 \`Content-Length, ETag, Content-Encoding\`
  - **Cache-Control**：静态资源开启长期缓存（\`public, max-age=31536000, immutable\`），CDN 开启自动 Brotli / Gzip 压缩

## 3. 游戏逻辑服（零静态资源流量）
在服务器环境变量启用纯逻辑模式：
\`\`\`bash
PERF_DISABLE_LOCAL_ASSETS=1
PERF_LOGIC_GATEWAY_ONLY=1
PERF_ALLOWED_ORIGINS=*
PERF_ASSET_BASE_URL=https://cdn.你的域名/assets/
PERF_MAP_BASE_URL=https://cdn.你的域名/maps/
\`\`\`
`;
fs.writeFileSync(path.join(CDN_OUT, 'UPLOAD-GUIDE.md'), uploadGuide, 'utf8');

console.log(JSON.stringify({
  toyPackage: {
    dir: path.relative(ROOT, TOY_OUT),
    files: toyFiles,
    sizeMB: +(toyBytes / 1e6).toFixed(2),
    sizeMiB: +(toyBytes / (1024 * 1024)).toFixed(2),
    limitMiB: toyLimitMB,
    bundledMapsCount: bundledMaps.length,
    bundledMaps,
    packedStarterWeapons,
    packedOptionalViewmodels,
    packedSkinIds,
    bundledAssetsCount: bundledAssets.length,
    bundledGzAssetsCount: bundledGzAssets.length,
    breakdownMB: breakdown,
  },
  cdnBundle: {
    dir: path.relative(ROOT, CDN_OUT),
    files: cdnFiles,
    sizeMB: +(cdnBytes / 1e6).toFixed(2),
  },
}, null, 2));

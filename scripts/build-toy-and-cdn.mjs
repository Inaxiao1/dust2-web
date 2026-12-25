/**
 * Builds two decoupled zero-server-egress static deployment bundles:
 *   1. artifacts/deploy/toy-package/  — Static frontend, core assets and selected maps,
 *                                       with a default selection budget of 148 decimal MB.
 *   2. artifacts/deploy/cdn-bundle/   — Complete static CDN mirror (optional skins, extra agents,
 *                                       music kits, CS2 original textures, all 9 maps, radars & previews).
 *
 * Usage:
 *   node scripts/build-toy-and-cdn.mjs \
 *     --game-origin=https://ws.your-domain.com \
 *     --cdn-base=https://cdn.your-domain.com \
 *     [--toy-limit-mb=148] \
 *     [--max-skins | --balanced | --growth] [--toy-maps=auto|none]
 */
import { buildDelivery, gunVariant } from './cdn/delivery.mjs';
import { earlySkinIds, growthOrder } from './toy-growth.mjs';
import balancedSkins from './toy-balanced-skins.json' with {type:'json'};
import { compressModelTextures } from './toy-texture-pack.mjs';
import { musicReleaseClips } from '../shared/packaged-music-assets.js';
import { ZIP_TARGET, entryBytes, selectSkins, zipDirectory } from './toy-skin-zip.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { MAX_TOY_BYTES, starterIds, requiredToyAssets, checkToyPackage, toyMatchShell } from './toy-required.mjs';
import { SKINS } from '../shared/skins.js';
import { TOY_FOLLOW_SKIN_IDS, TOY_TRIPLE_SKIN_IDS } from '../shared/progression.js';
import { AGENT_ASSETS } from '../shared/agent-assets.js';
import { AGENT_ARM_ASSETS } from '../shared/agent-arm-assets.js';
import { listGloveBundleAssets } from '../shared/gloves.js';
import { CASES, listCaseIconAssets } from '../shared/cases.js';
import { buildOfflineMapManifests } from '../server/offline-map-manifests.js';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Record the checkout at packaging time, not a claim about a previously built dist/.
function packagingCheckout() {
  try {
    const status = execFileSync('git', ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'],
      { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const commit = status.match(/^# branch\.oid ([a-f0-9]+)$/m)?.[1] ?? null;
    const dirty = /^[^#\r\n]/m.test(status);
    const ahead = status.match(/^# branch\.ab \+(\d+) /m)?.[1];
    if (dirty || !commit) console.warn('打包时有未提交文件或尚无提交，请在提审前核对 Git 进度。');
    if (ahead === undefined || Number(ahead) > 0) console.warn('当前分支未设置跟踪分支或有待推送的提交，请核对远端同步状态。');
    return { commit, dirty, ahead: ahead === undefined ? null : Number(ahead) };
  } catch {
    console.warn('无法读取 Git 状态，请手动记录打包所用的源码版本。');
    return null;
  }
}
const checkout = packagingCheckout();
const DIST = path.join(ROOT, 'dist');
const PUBLIC = path.join(ROOT, 'public');
const MAPS_SRC = path.join(ROOT, 'artifacts', 'performance-maps', 'maps-v1');
const MODE_UI = path.join(ROOT, 'scripts', 'maps', 'mode-ui');
const MODE_PREVIEWS = path.join(ROOT, 'scripts', 'maps', 'mode-previews');

const growth = process.argv.includes('--growth');
const infection = process.argv.includes('--infection');
if (infection && !growth) throw Error('--infection requires --growth');
const balanced = growth || process.argv.includes('--balanced');
const gunModels = new Set(SKINS.filter(s => s.weapon !== 'knife').map(s => s.model));
const maxSkins = balanced || process.argv.includes('--max-skins');
const TOY_OUT = path.join(ROOT, 'artifacts', 'deploy', growth ? 'toy-growth' : balanced ? 'toy-balanced' : maxSkins ? 'toy-skins' : 'toy-package');
const CDN_OUT = path.join(ROOT, 'artifacts', 'deploy', 'cdn-bundle');
const OPT_CACHE_DIR = path.join(ROOT, 'artifacts', 'toy-opt-cache', 'v1');
fs.mkdirSync(OPT_CACHE_DIR, { recursive: true });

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
const allowExampleOrigins = process.argv.includes('--allow-example-origins');
if (!allowExampleOrigins) {
  const placeholderHits = [primaryGameOrigin, ...gameOrigins, cdnBase].filter((raw) => {
    try {
      return /(^|\.)example\.com$/i.test(new URL(raw).hostname);
    } catch {
      return true;
    }
  });
  if (placeholderHits.length > 0) {
    throw new Error(
      `Refusing to build Toy package with placeholder/invalid origin(s): ${[...new Set(placeholderHits)].join(', ')}. ` +
      'Pass explicit --game-origin=..., --game-origins=..., and --cdn-base=... flags (or --allow-example-origins for local dry-runs).'
    );
  }
}
const toyLimitMB = Math.max(20, Math.min(MAX_TOY_BYTES / 1e6, Number(getArg('toy-limit-mb', '148')) || 148));
const toyLimitBytes = Math.floor(toyLimitMB * 1_000_000); // Optional asset selection uses decimal MB.
const toyMapsMode = getArg('toy-maps', 'auto'); // 'auto' | 'none'
const useMeshopt = getArg('meshopt', '1') !== '0';
const useAudioOpt = getArg('audio-opt', '1') !== '0';
const useZstd = typeof zlib.zstdCompressSync === 'function' && getArg('zstd', '1') !== '0';
const ZSTD_PARAMS = useZstd
  ? { [zlib.constants.ZSTD_c_compressionLevel]: 19, [zlib.constants.ZSTD_c_windowLog]: 22 }
  : null;

function resolveToolBin(cmd, fallbackNpxPkg = null) {
  try {
    const out = execFileSync('which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out && fs.existsSync(out)) return out;
  } catch {}
  if (fallbackNpxPkg) {
    try {
      const out = execFileSync('npx', ['--yes', '-p', fallbackNpxPkg, '-c', `which ${cmd}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (out && fs.existsSync(out)) return out;
    } catch {}
  }
  return null;
}

const gltfpackBin = useMeshopt ? resolveToolBin('gltfpack', 'gltfpack') : null;
if (maxSkins && (!useZstd || !gltfpackBin)) throw new Error('--max-skins requires Zstd and gltfpack');
const afconvertBin = useAudioOpt ? resolveToolBin('afconvert') : null;
if (balanced && !afconvertBin) throw Error('--balanced requires afconvert for music');
console.error(`[toy-pack] limit=${toyLimitMB}MB zstd=${useZstd} gltfpack=${gltfpackBin ? 'yes' : 'no'} afconvert=${afconvertBin ? 'yes' : 'no'}`);

if (!fs.existsSync(path.join(DIST, 'private.html'))) {
  throw new Error('dist/private.html missing — run `npm run build` first.');
}

const noticeFile = path.join(DIST, 'NOTICE.txt');
const {releaseNotices, noticeText} = await import('./release-notices.mjs');
if (fs.readFileSync(noticeFile, 'utf8') !== noticeText(releaseNotices())) {
  throw Error('NOTICE.txt is stale. Rebuild the web client before packaging.');
}

const licenseFiles = ['NOTICE.txt', 'LICENSE.md', 'THIRD-PARTY-NOTICES.md'];
for (const name of licenseFiles.slice(1)) {
  const distFile = path.join(DIST, name);
  if (!fs.existsSync(distFile) || !fs.readFileSync(distFile).equals(fs.readFileSync(path.join(ROOT, name)))) {
    throw Error(name + ' is stale. Rebuild the web client before packaging.');
  }
}

fs.rmSync(TOY_OUT, { recursive: true, force: true });
fs.rmSync(CDN_OUT, { recursive: true, force: true });
fs.mkdirSync(TOY_OUT, { recursive: true });
fs.mkdirSync(CDN_OUT, { recursive: true });

let toyBytes = 0;
let toyFiles = 0;
const bundledAssets = [];
const bundledGzAssets = [];
const bundledZstAssets = [];
const bundledAssetMeta = {};
const bundledMaps = [];

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Return true if a GLB binary contains any glTF animations (which gltfpack would prune constant tracks from). */
function hasGlbAnimations(buf) {
  if (!buf || buf.length < 20) return false;
  if (buf[0] !== 0x67 || buf[1] !== 0x6c || buf[2] !== 0x54 || buf[3] !== 0x46) return false; // 'glTF'
  const jsonLen = buf.readUInt32LE(12);
  if (20 + jsonLen > buf.length) return false;
  try {
    const j = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
    return Array.isArray(j.animations) && j.animations.length > 0;
  } catch {
    return true;
  }
}

/** Count glTF mesh primitives carrying TEXCOORD_0 so gltfpack can never silently strip UVs. */
function countGlbUvPrimitives(buf) {
  if (!buf || buf.length < 20) return 0;
  if (buf[0] !== 0x67 || buf[1] !== 0x6c || buf[2] !== 0x54 || buf[3] !== 0x46) return 0; // 'glTF'
  const jsonLen = buf.readUInt32LE(12);
  if (20 + jsonLen > buf.length) return 0;
  try {
    const j = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
    let count = 0;
    for (const mesh of Array.isArray(j.meshes) ? j.meshes : []) {
      for (const prim of Array.isArray(mesh.primitives) ? mesh.primitives : []) {
        if (prim?.attributes && prim.attributes.TEXCOORD_0 !== undefined) count++;
      }
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * Determine safe Meshopt optimization mode for a public/assets GLB:
 *  - 'skip': keep raw geometry (agent arms used by arm-clipping-fix.js in metre space, c4.glb named mesh c4_screen,
 *            standalone glove 3D models which apply runtime PBR textures and rely on shared-buffer
 *            prepareGloveGeometry/fitSpecialistCuffs, and ALL GLBs containing animations so gltfpack never strips
 *            constant-zero tracks like `weapon.position` or runtime-only TEXCOORD_0 attributes)
 *  - 'noq':  EXT_meshopt_compression without quantization (reserved for Float32 metre-space non-glove models)
 *  - 'full': EXT_meshopt_compression with quantization (-cc -kn -km -ke: static/mesh-only weapons, skins, 3rd-person bodies)
 */
function glbOptMode(relPath, rawBuf = null) {
  if (!gltfpackBin || !relPath.endsWith('.glb')) return 'skip';
  if (/^assets\/characters-cs2\/arms\//.test(relPath)) return 'skip';
  if (/^assets\/characters-cs2\/popular\/[^/]+\/arms-/.test(relPath)) return 'skip';
  if (relPath === 'assets/weapons/cs2-utility/c4.glb') return 'skip';
  if (rawBuf && hasGlbAnimations(rawBuf)) return 'skip';
  if (/^assets\/gloves\/models\//.test(relPath)) return 'skip';
  return 'full';
}

function audioOptMode(relPath) {
  if (!afconvertBin || !relPath.endsWith('.mp3')) return 'skip';
  if (relPath.startsWith('assets/audio/cs2/')) return 'sfx64m';
  if (relPath.startsWith('assets/audio/music/')) return 'music96s';
  return 'skip';
}

function compressContainer(buf) {
  return useZstd ? zlib.zstdCompressSync(buf, { params: ZSTD_PARAMS }) : zlib.gzipSync(buf, { level: 9 });
}

const optMemoryCache = new Map();

async function prepareOptimizedAsset(relPath, allowCompress = true) {
  const base = await prepareOriginalAsset(relPath, allowCompress);
  if (!balanced || !base?.useZstd || !/^assets\/(weapons|characters-cs2)\//.test(relPath)) return base;
  const width = growth && gunModels.has(relPath) ? 576 : 768;
  const key = 'textures' + width + ':' + relPath;
  if (optMemoryCache.has(key)) return optMemoryCache.get(key);
  const file = path.join(OPT_CACHE_DIR, base.decodedSha256 + '.' + width + 'q78.zst');
  let wireBuf;
  if (fs.existsSync(file)) wireBuf = fs.readFileSync(file);
  else {
    const original = zlib.zstdDecompressSync(base.wireBuf);
    const compact = await compressModelTextures(original, width);
    wireBuf = compact === original ? base.wireBuf : compressContainer(compact);
    fs.writeFileSync(file + '.tmp', wireBuf);
    fs.renameSync(file + '.tmp', file);
  }
  const decoded = zlib.zstdDecompressSync(wireBuf);
  const result = wireBuf.length < base.wireBuf.length ? {...base, wireBuf, wireBytes:wireBuf.length,
    modified:true, decodedBytes:decoded.length, decodedSha256:sha256Hex(decoded)} : base;
  optMemoryCache.set(key, result);
  return result;
}

async function prepareOriginalAsset(relPath, allowCompress = true) {
  const clean = relPath.replace(/^\/+/, '');
  const cacheMemKey = `${clean}|${allowCompress ? 1 : 0}`;
  if (optMemoryCache.has(cacheMemKey)) return optMemoryCache.get(cacheMemKey);

  const full = path.join(PUBLIC, clean);
  if (!fs.existsSync(full)) return null;
  const rawBuf = fs.readFileSync(full);
  const srcHash = sha256Hex(rawBuf);
  const shouldCompress = allowCompress && clean.endsWith('.glb') && rawBuf.length > 40_000;
  const gMode = glbOptMode(clean, rawBuf);
  const aMode = audioOptMode(clean);
  const compTag = shouldCompress ? (useZstd ? 'zst19w22' : 'gz9') : 'raw';
  const cacheKey = `${srcHash.slice(0, 24)}_${gMode}_${aMode}_${compTag}`;
  const wirePath = path.join(OPT_CACHE_DIR, `${cacheKey}.bin`);
  const metaPath = path.join(OPT_CACHE_DIR, `${cacheKey}.json`);

  if (fs.existsSync(wirePath) && fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const wireBuf = fs.readFileSync(wirePath);
    const result = { ...meta, wireBuf };
    optMemoryCache.set(cacheMemKey, result);
    return result;
  }

  let decodedBuf = rawBuf;
  let modified = false;

  if (gMode !== 'skip' && gltfpackBin) {
    const tmpOut = path.join(OPT_CACHE_DIR, `tmp_${process.pid}_${Math.random().toString(36).slice(2)}.glb`);
    try {
      const args = ['-i', full, '-o', tmpOut, '-cc', '-kn', '-km', '-ke'];
      if (gMode === 'noq') args.push('-noq');
      await execFileAsync(gltfpackBin, args, { maxBuffer: 16 * 1024 * 1024 });
      if (fs.existsSync(tmpOut)) {
        const cand = fs.readFileSync(tmpOut);
        const rawUvs = countGlbUvPrimitives(rawBuf);
        const candUvs = countGlbUvPrimitives(cand);
        if (candUvs < rawUvs) {
          console.error(`[toy-pack] skip gltfpack for ${clean}: UV primitives dropped ${rawUvs} -> ${candUvs}`);
        } else {
          const candWire = shouldCompress ? compressContainer(cand) : cand;
          const origWire = shouldCompress ? compressContainer(rawBuf) : rawBuf;
          if (candWire.length < origWire.length) {
            decodedBuf = cand;
            modified = true;
          }
        }
      }
    } catch {
      // Fall back safely to unmodified GLB on any tool error.
    } finally {
      try { fs.unlinkSync(tmpOut); } catch {}
    }
  } else if (aMode !== 'skip' && afconvertBin) {
    const tmpOut = path.join(OPT_CACHE_DIR, `tmp_${process.pid}_${Math.random().toString(36).slice(2)}.m4a`);
    try {
      const args = aMode === 'sfx64m'
        ? ['-f', 'm4af', '-d', 'aac', '-c', '1', '-b', '64000', full, tmpOut]
        : ['-f', 'm4af', '-d', 'aac', '-b', '96000', full, tmpOut];
      await execFileAsync(afconvertBin, args, { maxBuffer: 4 * 1024 * 1024 });
      if (fs.existsSync(tmpOut)) {
        const cand = fs.readFileSync(tmpOut);
        if (cand.length > 0 && cand.length < rawBuf.length) {
          decodedBuf = cand;
          modified = true;
        }
      }
    } catch {
      // Fall back to original MP3 if afconvert fails on an unusual sample.
    } finally {
      try { fs.unlinkSync(tmpOut); } catch {}
    }
  }

  const wireBuf = shouldCompress ? compressContainer(decodedBuf) : decodedBuf;
  const meta = {
    clean,
    compressed: shouldCompress,
    useZstd: shouldCompress && useZstd,
    modified,
    decodedBytes: decodedBuf.length,
    decodedSha256: modified ? sha256Hex(decodedBuf) : srcHash,
    wireBytes: wireBuf.length,
  };
  fs.writeFileSync(wirePath, wireBuf);
  fs.writeFileSync(metaPath, JSON.stringify(meta));
  const result = { ...meta, wireBuf };
  optMemoryCache.set(cacheMemKey, result);
  return result;
}

async function prepareCompressedMapFile(fullPath) {
  const rawBuf = fs.readFileSync(fullPath);
  const srcHash = sha256Hex(rawBuf);
  const compareLevels = useZstd && maxSkins && rawBuf.length >= 1_000_000;
  const compTag = compareLevels ? 'zst19-21w22' : useZstd ? 'zst19w22' : 'gz9';
  const cacheKey = `map_${srcHash.slice(0, 24)}_${compTag}`;
  const wirePath = path.join(OPT_CACHE_DIR, `${cacheKey}.bin`);
  if (fs.existsSync(wirePath)) return fs.readFileSync(wirePath);
  let buf = useZstd
    ? zlib.zstdCompressSync(rawBuf, { params: ZSTD_PARAMS })
    : (fs.existsSync(fullPath + '.gz') ? fs.readFileSync(fullPath + '.gz') : zlib.gzipSync(rawBuf, { level: 9 }));
  if (compareLevels) {
    // Keep the mobile decoder's 4 MiB window while making room for the CDN index.
    const smaller = zlib.zstdCompressSync(rawBuf, {params: {...ZSTD_PARAMS, [zlib.constants.ZSTD_c_compressionLevel]: 21}});
    if (smaller.length < buf.length) buf = smaller;
  }
  fs.writeFileSync(wirePath, buf);
  return buf;
}

async function prewarmAssetsParallel(tasks, concurrency = Math.max(2, Math.min(8, os.cpus().length))) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, tasks.length || 1) }, async () => {
    while (cursor < tasks.length) {
      const idx = cursor++;
      const t = tasks[idx];
      await prepareOptimizedAsset(t.rel, t.allowCompress);
    }
  });
  await Promise.all(workers);
}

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

function contentHash8(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
}

function hashedRelPath(relPath, buf) {
  const ext = path.posix.extname(relPath);
  const base = ext ? relPath.slice(0, -ext.length) : relPath;
  return `${base}-${contentHash8(buf)}${ext}`;
}

function writeHashedToyBuffer(relPath, buf) {
  const outRel = hashedRelPath(relPath, buf);
  writeToyBuffer(outRel, buf);
  return outRel;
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
// PART 1: BUILD TOY STATIC PACKAGE
// =========================================================================
const breakdown = {};

// Layer 1: Frontend Shell (HTML, contenthashed UI/hub/config JS+CSS, Vite assets, previews, radars, catalog)
let layerStart = toyBytes;
const hashedShellMap = {};
copyToyFile(path.join(PUBLIC, 'icons/icon-192.png'), 'icons/icon-192.png');
for (const name of licenseFiles) copyToyFile(path.join(DIST, name), name);

// 1a. Emit Vite dist/assets (contenthashing lobby-hub.js, lobby-hub.css, and asset-manifest*.json so Bilibili Toy enables cross-version asset reuse!)
let hashedLobbyHubJs = 'assets/lobby-hub.js';
let hashedAssetManifest = 'assets/asset-manifest.json';
let hashedAssetManifestMobile = 'assets/asset-manifest-mobile.json';
for (const e of fs.readdirSync(path.join(DIST, 'assets'), { withFileTypes: true })) {
  if (!e.isFile()) continue;
  if (e.name.endsWith('.br') || e.name.endsWith('.gz')) continue;
  const srcPath = path.join(DIST, 'assets', e.name);
  let buf;
  if (e.name.endsWith('.css')) {
    const css = fs.readFileSync(srcPath, 'utf8')
      .replaceAll('../assets/valve-dust2/de_dust2_1_png.png', '../mode-previews/de_dust2-performance.webp')
      .replaceAll('/assets/valve-dust2/de_dust2_1_png.png', '../mode-previews/de_dust2-performance.webp');
    buf = Buffer.from(css, 'utf8');
  } else {
    buf = fs.readFileSync(srcPath);
  }
  if (e.name === 'lobby-hub.js' || e.name === 'lobby-hub.css' || e.name === 'asset-manifest.json' || e.name === 'asset-manifest-mobile.json') {
    const hashed = writeHashedToyBuffer('assets/' + e.name, buf);
    hashedShellMap['assets/' + e.name] = hashed;
    if (e.name === 'lobby-hub.js') hashedLobbyHubJs = hashed;
    if (e.name === 'asset-manifest.json') hashedAssetManifest = hashed;
    if (e.name === 'asset-manifest-mobile.json') hashedAssetManifestMobile = hashed;
  } else {
    writeToyBuffer('assets/' + e.name, buf);
  }
}

// 1b. Hash mutable catalog JSON (offline-maps.json is emitted after Layer 6 once bundledPerf8Maps is finalized)
let infectionConfigPath;
let catalogBytes = fs.readFileSync(path.join(MAPS_SRC, 'catalog.json'));
if (infection) {
  const { packPyramid } = await import('./toy-infection.mjs');
  const root = path.resolve(process.env.INFECTION_ROOT || path.join(ROOT, '../地图评估'));
  const config = await packPyramid(root, (name, data) => {
    const hashed = hashedRelPath(name, data);
    writeToyBuffer(hashed + '.zst.glb', compressContainer(data));
    bundledZstAssets.push(hashed);
    return hashed;
  });
  infectionConfigPath = writeHashedToyBuffer('assets/infection/config.json', Buffer.from(JSON.stringify(config)));
  const catalog = JSON.parse(catalogBytes);
  const { pyramidMap } = await import('../server/local-mode-maps.js');
  for (const file of [pyramidMap.preview, pyramidMap.cover])
    copyToyFile(path.join(ROOT,'scripts/maps/local-previews',file),'mode-previews/'+file);
  catalog.maps.push({...pyramidMap, modes:['infection']});
  catalogBytes=Buffer.from(JSON.stringify(catalog));
}
const hashedCatalog = writeHashedToyBuffer('catalog.json', catalogBytes);
hashedShellMap['catalog.json'] = hashedCatalog;

// 1c. Hash mode-ui shell files in topological dependency order (eliminates all 8 Bilibili Toy asset-reuse conflict_files!)
copyTreeToToy(path.join(MODE_UI, 'type'), 'ui/type');
const hashUiLeaf = (name) => {
  const full = path.join(MODE_UI, name);
  if (!fs.existsSync(full)) return 'ui/' + name;
  const outRel = writeHashedToyBuffer('ui/' + name, fs.readFileSync(full));
  hashedShellMap['ui/' + name] = outRel;
  return outRel;
};
const hashedIcon = hashUiLeaf('icon.png');
const hashedPortalThemeCss = hashUiLeaf('portal-theme.css');
const hashedRoomDirCss = hashUiLeaf('room-directory.css');
const hashedScreenCss = hashUiLeaf('screen.css');
const hashedOriginFailoverJs = hashUiLeaf('origin-failover.js');
const hashedToyIdentityJs = hashUiLeaf('toy-identity.js');
const toyInputSrc = fs.readFileSync(path.join(MODE_UI, 'toy-input-safety.js'), 'utf8')
  .replaceAll('./toy-identity.js', './' + path.posix.basename(hashedToyIdentityJs));
const hashedToyInputJs = writeHashedToyBuffer('ui/toy-input-safety.js', Buffer.from(toyInputSrc, 'utf8'));
hashedShellMap['ui/toy-input-safety.js'] = hashedToyInputJs;
const toyContainerSrc = fs.readFileSync(path.join(MODE_UI, 'toy-container.js'), 'utf8')
  .replaceAll('./toy-identity.js', './' + path.posix.basename(hashedToyIdentityJs));
const hashedToyContainerJs = writeHashedToyBuffer('ui/toy-container.js', Buffer.from(toyContainerSrc, 'utf8'));
hashedShellMap['ui/toy-container.js'] = hashedToyContainerJs;
const hashedRecentPlayersJs = hashUiLeaf('recent-players.js');

const hashedMatchModesJs = writeHashedToyBuffer('ui/match-modes.js', fs.readFileSync(path.join(ROOT,'shared/match-modes.js')));
hashedShellMap['ui/match-modes.js'] = hashedMatchModesJs;
const roomDirSrc = fs.readFileSync(path.join(MODE_UI, 'room-directory.js'), 'utf8')
  .replaceAll('../../../shared/match-modes.js', './' + path.posix.basename(hashedMatchModesJs))
  .replaceAll('./origin-failover.js', './' + path.posix.basename(hashedOriginFailoverJs));
const hashedRoomDirJs = writeHashedToyBuffer('ui/room-directory.js', Buffer.from(roomDirSrc, 'utf8'));
hashedShellMap['ui/room-directory.js'] = hashedRoomDirJs;

const screenSrc = fs.readFileSync(path.join(MODE_UI, 'screen.js'), 'utf8')
  .replaceAll('./toy-input-safety.js', './' + path.posix.basename(hashedToyInputJs))
  .replaceAll('./room-directory.js', './' + path.posix.basename(hashedRoomDirJs))
  .replaceAll('./toy-identity.js', './' + path.posix.basename(hashedToyIdentityJs))
  .replaceAll('./toy-container.js', './' + path.posix.basename(hashedToyContainerJs))
  .replaceAll('./origin-failover.js', './' + path.posix.basename(hashedOriginFailoverJs))
  .replaceAll('./recent-players.js', './' + path.posix.basename(hashedRecentPlayersJs))
  .replaceAll('assets/lobby-hub.js', hashedLobbyHubJs)
  .replaceAll("'catalog.json'", `'${hashedCatalog}'`)
  .replaceAll('"catalog.json"', `"${hashedCatalog}"`);
const hashedScreenJs = writeHashedToyBuffer('ui/screen.js', Buffer.from(screenSrc, 'utf8'));
hashedShellMap['ui/screen.js'] = hashedScreenJs;

// 1d. Prepare lobby index.html & play.html (written after runtime-config-<hash>.js is emitted)
let lobbyHtml = fs.readFileSync(path.join(MODE_UI, 'index.html'), 'utf8');
lobbyHtml = lobbyHtml
  .replaceAll('/perf/ui/icon.png', './' + hashedIcon)
  .replaceAll('/perf/ui/portal-theme.css', './' + hashedPortalThemeCss)
  .replaceAll('/perf/ui/screen.css', './' + hashedScreenCss)
  .replaceAll('/perf/ui/room-directory.css', './' + hashedRoomDirCss)
  .replaceAll('/perf/ui/screen.js', './' + hashedScreenJs)
  .replaceAll('/perf/ui/', './ui/')
  .replaceAll('/perf/assets/', './assets/')
  .replaceAll('/perf/mode-previews/', './mode-previews/')
  .replaceAll('/perf/radars/', './radars/')
  .replaceAll('href="/perf/"', 'href="./index.html"')
  .replaceAll('href="./"', 'href="./index.html"')
  .replace(`<script type="module" src="./${hashedScreenJs}"></script>`, `<script src="__RUNTIME_CONFIG_SRC__"></script>\n  <script type="module" src="./${hashedScreenJs}"></script>`);

let playHtml = toyMatchShell(fs.readFileSync(path.join(DIST, 'private.html'), 'utf8'));
playHtml = playHtml
  .replace('<!-- MAP_LIBRARY_BASE -->', '<script src="__RUNTIME_CONFIG_SRC__"></script>')
  .replaceAll('src="/assets/', 'src="./assets/')
  .replaceAll('href="/assets/', 'href="./assets/')
  .replaceAll('href="./"', 'href="./index.html"')
  .replaceAll('href="../../"', 'href="./index.html"');
if (!playHtml.includes('__RUNTIME_CONFIG_SRC__')) {
  playHtml = playHtml.replace('<head>', '<head><script src="__RUNTIME_CONFIG_SRC__"></script>');
}

copyTreeToToy(MODE_PREVIEWS, 'mode-previews');
copyTreeToToy(path.join(MAPS_SRC, 'radars'), 'radars');
copyTreeToToy(path.join(DIST, 'icons'), 'icons');
bundledAssets.push(hashedAssetManifest, hashedAssetManifestMobile);
breakdown.shellMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Helper to add a public/assets/... file to Toy (auto-Meshopt + Zstd for GLBs, AAC for audio!)
const finalReserve = 200_000; // final manifests, runtime configuration and HTML
const addedPublicAssets = new Set(['assets/asset-manifest.json', 'assets/asset-manifest-mobile.json']);
async function addPublicAssetToToy(relPath, { allowGz = true, checkBudget = false } = {}) {
  const clean = relPath.replace(/^\/+/, '');
  if (addedPublicAssets.has(clean)) return true;
  const prep = await prepareOptimizedAsset(clean, allowGz);
  if (!prep) return false;
  if (checkBudget && toyBytes + prep.wireBuf.length + finalReserve > toyLimitBytes) return false;
  addedPublicAssets.add(clean);
  if (prep.modified) {
    bundledAssetMeta[clean] = [prep.decodedBytes, prep.decodedSha256];
  }
  if (prep.compressed && prep.useZstd) {
    writeToyBuffer(clean + '.zst.glb', prep.wireBuf);
    bundledZstAssets.push(clean);
  } else if (prep.compressed) {
    writeToyBuffer(clean + '.gz', prep.wireBuf);
    bundledGzAssets.push(clean);
  } else {
    writeToyBuffer(clean, prep.wireBuf);
    bundledAssets.push(clean);
  }
  return true;
}

// Pre-warm all base, utility, glove, music, agent, and candidate skin optimizations in parallel!
const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'assets/asset-manifest.json'), 'utf8'));
const baseManifestFiles = manifest.files.filter(
  (f) => !['map', 'collision', 'sky'].includes(f.group) && !/(?:^|\/)assets\/(?:map-cs2|map-mobile|valve-dust2)\//.test(f.path),
);
const gloveAssets = listGloveBundleAssets();
const ALL_OPTIONAL_AGENT_IDS = [
  't-miami', 'ct-ava', 'ct-ricksaw', 't-enforcer',
  'ct-operator', 't-number-k', 'ct-syfers', 't-silent-darryl',
];
const BIG7_WEAPONS = ['ak47', 'm4a1', 'm4a4', 'awp', 'deagle', 'usp', 'pistol'];
const PRIORITY_WEAPONS = [
  'knife', 'pistol', 'usp', 'ak47', 'm4a1', 'm4a4', 'awp', 'deagle',
  'fiveseven', 'galilar', 'mp9', 'mac10', 'p250', 'tec9',
  'ssg08', 'famas', 'aug', 'p90', 'ump45', 'mp5sd', 'sg553',
  'xm1014', 'nova', 'mag7', 'sawedoff', 'cz75a', 'hkp2000', 'elite',
  'mp7', 'bizon', 'revolver', 'g3sg1', 'scar20', 'negev', 'm249',
];
const candidateSkins = [];
const addedSkinIds = new Set(starterIds);
const skinById = new Map(SKINS.map((s) => [s.id, s]));
const pushSkin = (s) => { if (s && !addedSkinIds.has(s.id)) { addedSkinIds.add(s.id); candidateSkins.push(s); } };
// Priority 2: All 20 Bilibili Toy Triple & Follow reward skins & knives
for (const id of [...TOY_TRIPLE_SKIN_IDS, ...TOY_FOLLOW_SKIN_IDS]) pushSkin(skinById.get(id));
// Priority 2.5: Iconic flagship hot skins across AWP / AK / M4 / Pistols / Knives
const FLAGSHIP_HOT_SKINS = [
  'awp-dragon-lore',
  'awp-gungnir',
  'ak47-wild-lotus',
  'ak47-fire-serpent',
  'm4a4-howl',
  'm4a1-blue-phosphor',
  'karambit-sapphire',
  'karambit-ruby',
  'karambit-black-pearl',
  'm9-vanilla',
  'usp-kill-confirmed',
  'glock-emerald',
  'ak47-neon-rider',
  'ak47-slate-1035',
  'm4a4-poseidon',
  'm4a1-golden-coil',
  'awp-wildfire-917',
  'deagle-conspiracy',
];
for (const id of FLAGSHIP_HOT_SKINS) pushSkin(skinById.get(id));
// Priority 3: ALL remaining skins for the Big-7 flagship weapons (AK-47, M4A1-S, M4A4, AWP, Deagle, USP-S, Glock-18)
for (const w of BIG7_WEAPONS) {
  for (const s of SKINS.filter((x) => x.weapon === w)) pushSkin(s);
}
// Priority 4: ALL Knives (Karambit Doppler Ruby/Sapphire/Black Pearl, M9, Butterfly, Skeleton, Talon, Kukri, etc.)
const FLAGSHIP_KNIFE_ORDER = [
  'karambit-sapphire', 'karambit-ruby', 'karambit-black-pearl',
  'm9-vanilla', 'skeleton-vanilla', 'talon-vanilla', 'kukri-vanilla',
  'stiletto-vanilla', 'ursus-vanilla', 'bowie-vanilla', 'falchion-vanilla',
  'push-vanilla', 'navaja-vanilla', 'gut-vanilla', 'canis-vanilla',
  'cord-vanilla', 'outdoor-vanilla', 'tactical-vanilla', 'css-vanilla',
];
for (const id of FLAGSHIP_KNIFE_ORDER) pushSkin(skinById.get(id));
for (const s of SKINS.filter((x) => x.weapon === 'knife')) pushSkin(s);
// Priority 6: Weapon Case skins sorted by rarity (Covert -> Classified -> Restricted -> Mil-Spec)
const RARITY_RANK = { exceedingly_rare: 0, covert: 1, classified: 2, restricted: 3, milspec: 4 };
const caseSkinEntries = [];
for (const c of CASES) {
  for (const item of c.items || []) {
    if (item.kind === 'skin' && skinById.has(item.id)) {
      caseSkinEntries.push({ skin: skinById.get(item.id), rank: RARITY_RANK[item.rarity] ?? 9 });
    }
  }
}
caseSkinEntries.sort((a, b) => a.rank - b.rank);
for (const e of caseSkinEntries) pushSkin(e.skin);
// Priority 7: Any remaining skins in weapon-popularity order
for (const w of PRIORITY_WEAPONS) {
  for (const s of SKINS.filter((x) => x.weapon === w)) pushSkin(s);
}

// Collect parallel prewarm queue (base + utilities + gloves + agents + hot music + top candidate skins + optional viewmodels)
const prewarmQueue = [];
const prewarmSeen = new Set();
const enqueuePrewarm = (rel, allowCompress = true) => {
  if (typeof rel !== 'string' || !rel) return;
  const clean = rel.replace(/^\/+/, '');
  const k = `${clean}|${allowCompress ? 1 : 0}`;
  if (!prewarmSeen.has(k)) { prewarmSeen.add(k); prewarmQueue.push({ rel: clean, allowCompress }); }
};
for (const f of baseManifestFiles) enqueuePrewarm(f.path, true);
for (const rel of requiredToyAssets()) enqueuePrewarm(rel, true);
for (const m of gloveAssets.models) enqueuePrewarm(m, true);
for (const agentId of ALL_OPTIONAL_AGENT_IDS) {
  if (AGENT_ASSETS[agentId]?.model) enqueuePrewarm(AGENT_ASSETS[agentId].model, true);
  if (AGENT_ARM_ASSETS[agentId]?.model) enqueuePrewarm(AGENT_ARM_ASSETS[agentId].model, true);
}
const HOT_MUSIC_CUES = /^(?:roundmvpanthem_01|startaction_01-[a-f0-9]+|bombplanted|bombtenseccount|wonround|lostround)\.mp3$/;
for (const kit of ['neckdeep_01', 'valve_cs2_01']) {
  const kitDir = path.join(PUBLIC, 'assets', 'audio', 'music', 'optional', kit);
  if (!fs.existsSync(kitDir)) continue;
  for (const fn of fs.readdirSync(kitDir).sort()) {
    if (HOT_MUSIC_CUES.test(fn)) enqueuePrewarm(`assets/audio/music/optional/${kit}/${fn}`, false);
  }
}
for (const s of candidateSkins) {
  if (s.model) enqueuePrewarm(s.model, true);
  if (s.animation?.model) enqueuePrewarm(s.animation.model, true);
}
const optVmDir = path.join(PUBLIC, 'assets', 'viewmodel', 'optional');
const HOT_OPTIONAL_VIEWMODELS = fs.existsSync(optVmDir)
  ? fs.readdirSync(optVmDir).filter((f) => f.endsWith('.glb')).sort().map((f) => `assets/viewmodel/optional/${f}`)
  : [];
for (const rel of HOT_OPTIONAL_VIEWMODELS) enqueuePrewarm(rel, true);

await prewarmAssetsParallel(prewarmQueue);

// Layer 2: Base startup manifest assets (core anims, default agents, 450 SFX, UI icons, previews)
layerStart = toyBytes;
for (const f of baseManifestFiles) {
  await addPublicAssetToToy(f.path, { allowGz: true });
}
breakdown.baseStartupMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 3: mandatory starter models, animations, utilities and default characters.
layerStart = toyBytes;
for (const file of requiredToyAssets()) {
  if (!await addPublicAssetToToy(file)) throw new Error('Missing required Toy file: ' + file);
}
if (toyBytes + finalReserve > toyLimitBytes) throw new Error('Toy budget cannot fit base models');
breakdown.starterWeaponsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);
layerStart = toyBytes;
for (const a of Object.values(AGENT_ASSETS)) {
  if (a.preview?.file) await addPublicAssetToToy(a.preview.file, { allowGz: false });
}
for (const s of SKINS) {
  if (s.preview) await addPublicAssetToToy(s.preview, { allowGz: false });
}
for (const p of gloveAssets.previews) await addPublicAssetToToy(p, { allowGz: false });
for (const m of gloveAssets.models) await addPublicAssetToToy(m, { allowGz: true });
for (const t of gloveAssets.textures) await addPublicAssetToToy(t, { allowGz: false });
for (const cIcon of listCaseIconAssets()) await addPublicAssetToToy(cIcon, { allowGz: false });
breakdown.glovesAndPreviewsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 4: Pack the 7 hottest full-precision maps (Zstd .zst.glb) first (>98% of live matches);
// defer cold overflow maps (de_cache, de_train) until after high-ROI hot agents/music/weapons!
layerStart = toyBytes;
const HOT_MAPS = [
  'de_dust2',
  'de_mirage',
  'de_nuke',
  'de_vertigo',
  'de_anubis',
  'de_ancient',
  ...(infection ? [] : ['de_inferno']),
];
const OVERFLOW_MAPS = [
  ...(infection ? ['de_inferno'] : []),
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
  'compiled/nav-audit.json',
  'entity-collision-policy.json',
];
const bundledPerf8Maps = [];
const bundledPerf8Meta = {};
const NON_WEB_MAP_BIN_EXT = /\.(?:mgp|p8b|vidx|u8|f32)$/i;
async function tryPackMapToToy(mapId) {
  const dir = path.join(MAPS_SRC, mapId);
  const hasPerf8 = fs.existsSync(path.join(dir, 'render/map.p8b'));
  if (!hasPerf8 && !fs.existsSync(path.join(dir, 'render/map.mgp'))) return false;
  const staged = [];
  let mapSum = 0;
  for (const rel of MAP_FILES) {
    const actualRel = hasPerf8 && rel === 'render/map.mgp' ? 'render/map.p8b' : rel;
    const full = path.join(dir, actualRel);
    if (!fs.existsSync(full)) continue;
    const buf = await prepareCompressedMapFile(full);
    // Bilibili Toy CDN allowlists .glb (and .glb.gz/.json.gz). Using .zst.glb keeps extension '.glb' everywhere!
    const toyRel = useZstd
      ? `${actualRel}.zst.glb`
      : (NON_WEB_MAP_BIN_EXT.test(actualRel) ? `${actualRel}.glb.gz` : `${actualRel}.gz`);
    staged.push({ rel: `maps/${mapId}/${toyRel}`, buf });
    mapSum += buf.length;
  }
  // Keep 600 KB reserve for runtime-config.js + index/play HTML
  if (toyBytes + mapSum + 600_000 <= toyLimitBytes) {
    for (const item of staged) writeToyBuffer(item.rel, item.buf);
    bundledMaps.push(mapId);
    if (hasPerf8) {
      const rawP8 = fs.readFileSync(path.join(dir, 'render/map.p8b'));
      bundledPerf8Maps.push(mapId);
      bundledPerf8Meta[mapId] = [rawP8.length, crypto.createHash('sha256').update(rawP8).digest('hex')];
    }
    return true;
  }
  return false;
}
if (toyMapsMode !== 'none') {
  for (const mapId of HOT_MAPS) await tryPackMapToToy(mapId);
}
breakdown.mapsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 5a: Pack the hottest match music cues (neckdeep_01 & valve_cs2_01 — AAC-optimized!)
layerStart = toyBytes;
let packedMusicFiles = 0;
if (!maxSkins) for (const kit of ['neckdeep_01', 'valve_cs2_01']) {
  const kitDir = path.join(PUBLIC, 'assets', 'audio', 'music', 'optional', kit);
  if (!fs.existsSync(kitDir)) continue;
  for (const fn of fs.readdirSync(kitDir).sort()) {
    if (!HOT_MUSIC_CUES.test(fn)) continue;
    if (await addPublicAssetToToy(`assets/audio/music/optional/${kit}/${fn}`, { allowGz: false, checkBudget: true })) {
      packedMusicFiles++;
    }
  }
}
if (balanced) {
  const manifest = 'assets/audio/music/manifest.json';
  if (!await addPublicAssetToToy(manifest)) throw Error('Missing music manifest');
  const base = JSON.parse(fs.readFileSync(path.join(PUBLIC, manifest))).kits;
  for (const {file} of musicReleaseClips(base)) {
    const [kit, name] = file.split('/');
    if (!/^(roundmvpanthem|startaction)/.test(name) &&
        !(['neckdeep_01','valve_cs2_01'].includes(kit) && HOT_MUSIC_CUES.test(name))) continue;
    if (!await addPublicAssetToToy('assets/audio/music/optional/' + file, {allowGz:false})) throw Error('Missing audio ' + file);
    packedMusicFiles++;
  }
}
breakdown.hotMusicMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 5b: pack each optional agent together with their first-person arms.
layerStart = toyBytes;
let packedHotAgents = 0;
if (!maxSkins || balanced) for (const agentId of ALL_OPTIONAL_AGENT_IDS) {
  const body = AGENT_ASSETS[agentId]?.model;
  const arms = AGENT_ARM_ASSETS[agentId]?.model;
  if (body && arms && await tryPackBundle([body, arms])) packedHotAgents++;
  else if (balanced) throw Error('Missing agent pair ' + agentId);
}
breakdown.hotAgentsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);

// Layer 5c: Fill remaining headroom (< toyLimitBytes - 200 KB for runtime-config.js) with highest-ROI skins & knives!
layerStart = toyBytes;
const packedSkinIds = [...starterIds];
const keep = new Set();
// Cost complete reward knives in the base ZIP. The remaining selection only
// compares gun models whose animation files are already in the package.
for (const id of growth ? earlySkinIds() : balanced ? balancedSkins : []) {
  const skin = skinById.get(id);
  if (!growth || skin.weapon !== 'knife') {
    keep.add(id);
    continue;
  }
  for (const asset of skin.animation ? [skin, skin.animation] : [skin]) {
    if (!await addPublicAssetToToy(asset.model)) throw Error('Missing reward knife asset: ' + id);
  }
  packedSkinIds.push(id);
}
async function tryPackBundle(paths) {
  const rels = [...new Set(paths.filter(Boolean).map(r => r.replace(/^\/+/, '')))].filter(r => !addedPublicAssets.has(r));
  if (!rels.length) return true;
  // Reserve the whole pair before writing either model.
  let sum = 0;
  for (const rel of rels) {
    const prep = await prepareOptimizedAsset(rel, true);
    if (!prep) return false;
    sum += prep.wireBuf.length;
  }
  if (toyBytes + sum + finalReserve > toyLimitBytes) return false;
  for (const rel of rels) await addPublicAssetToToy(rel);
  return true;
}
if (!maxSkins) for (const skin of candidateSkins) {
  if (skin.model && await tryPackBundle([skin.model, skin.animation?.model])) {
    packedSkinIds.push(skin.id);
  }
}
// Layer 5d: Soak up remaining sub-MB headroom with optional weapon viewmodel animations
let packedOptionalViewmodels = 0;
if (!maxSkins) for (const rel of HOT_OPTIONAL_VIEWMODELS) {
  const prep = await prepareOptimizedAsset(rel, true);
  if (!prep || addedPublicAssets.has(rel)) continue;
  if (toyBytes + prep.wireBuf.length + finalReserve <= toyLimitBytes) {
    if (await addPublicAssetToToy(rel, { allowGz: true, checkBudget: true })) packedOptionalViewmodels++;
  }
}
let optionalWeaponBytes = toyBytes - layerStart;

// Layer 6: Pack cold overflow maps if any budget remains under toyLimitBytes (otherwise seamlessly streamed from CDN).
if (!maxSkins && toyMapsMode !== 'none') {
  layerStart = toyBytes;
  for (const mapId of OVERFLOW_MAPS) await tryPackMapToToy(mapId);
  breakdown.overflowMapsMB = +((toyBytes - layerStart) / 1e6).toFixed(2);
}

// Emit offline-maps.json: full manifest for CDN, CDN maps keep their Perf8 URL with compact fallback
const fullOfflineManifests = buildOfflineMapManifests(MAPS_SRC);
const offlineManifestBytes = Buffer.from(JSON.stringify(fullOfflineManifests), 'utf8');
fs.writeFileSync(path.join(CDN_OUT, 'offline-maps.json'), offlineManifestBytes);
const bundledPerf8Set = new Set(bundledPerf8Maps);
const bundledMapSet = new Set(bundledMaps);
const toyOfflineMaps = {};
for (const [mapId, entry] of Object.entries(fullOfflineManifests.maps || {})) {
  const copy = { ...entry };
  if (bundledMapSet.has(mapId) && !bundledPerf8Set.has(mapId)) delete copy.perf8Render;
  if (!bundledMapSet.has(mapId)) delete copy.navAudit;
  toyOfflineMaps[mapId] = copy;
}
const toyOfflineManifests = { ...fullOfflineManifests, maps: toyOfflineMaps };
const hashedOfflineMaps = writeHashedToyBuffer('offline-maps.json', Buffer.from(JSON.stringify(toyOfflineManifests), 'utf8'));
hashedShellMap['offline-maps.json'] = hashedOfflineMaps;

// Preserve the original paths. Charge the exact compressed index to the ZIP
// budget as each candidate moves into the Toy.
const variants = new Map();
const gunEntries = [];
if (balanced && useZstd) for (const rel of gunModels) {
  if (addedPublicAssets.has(rel)) continue;
  const prep = await prepareOptimizedAsset(rel, true);
  if (!prep?.useZstd) throw Error('Missing CDN gun: ' + rel);
  variants.set(rel, prep);
  gunEntries.push([rel, gunVariant(prep)]);
}
const gunIndex = bundled => Object.fromEntries(gunEntries.filter(([rel]) => !bundled.has(rel)));

// Emit contenthashed runtime-config-<hash>.js and finalize index.html + play.html
const runtimeConfig = {
  gameServerOrigin: primaryGameOrigin,
  gameServerOrigins: gameOrigins,
  assetBaseURL: `${cdnBase}/assets/`,
  mapBaseURL: `${cdnBase}/maps/`,
  bundledAssets: [...new Set(bundledAssets)].sort(),
  bundledGzAssets: [...new Set(bundledGzAssets)].sort(),
  bundledZstAssets: [...new Set(bundledZstAssets)].sort(),
  bundledAssetMeta,
  cdnGunMeta: gunEntries.length ? gunIndex(addedPublicAssets) : undefined,
  bundledMaps,
  bundledPerf8Maps,
  bundledPerf8Meta,
  bundledMapsGz: !useZstd,
  bundledMapsZst: useZstd,
  bundledMapsBinExt: useZstd ? '' : '.glb',
  staticPlayPath: './play.html',
  staticLobbyPath: './index.html',
  infectionConfigPath,
  offlineMapsPath: './' + hashedOfflineMaps,
  catalogPath: './' + hashedCatalog,
  assetManifestName: path.posix.basename(hashedAssetManifest),
  assetManifestMobileName: path.posix.basename(hashedAssetManifestMobile),
};
function makeShell(config) {
  const runtime = Buffer.from('// Auto-generated by scripts/build-toy-and-cdn.mjs\n' +
    'globalThis.__CS2_STATIC_RUNTIME__=' + JSON.stringify(config) + ';\n');
  const filename = hashedRelPath('runtime-config.js', runtime);
  const html = text => Buffer.from(text.replaceAll('__RUNTIME_CONFIG_SRC__', './' + filename));
  return { [filename]: runtime, 'index.html': html(lobbyHtml), 'play.html': html(playHtml) };
}

if (maxSkins) {
  if (toyMapsMode !== 'none' && HOT_MAPS.some(id => !bundledMaps.includes(id))) {
    throw new Error('Missing a core map in skin-priority build');
  }
  const choices = [];
  for (const skin of candidateSkins.filter(s => s.weapon !== 'knife')) {
    if (skin.animation && !addedPublicAssets.has(skin.animation.model)) continue;
    const prep = await prepareOptimizedAsset(skin.model, true);
    if (!prep?.useZstd || addedPublicAssets.has(skin.model)) continue;
    choices.push({skin, prep, cost: entryBytes(skin.model + '.zst.glb', prep.wireBuf)});
  }
  choices.sort((a, b) => Number(b.skin.weapon === 'bizon') - Number(a.skin.weapon === 'bizon'));
  const budget = ZIP_TARGET - zipDirectory(TOY_OUT).length;
  function withSkins(items) {
    const meta = {...bundledAssetMeta};
    const paths = [...bundledZstAssets];
    for (const {skin, prep} of items) {
      paths.push(skin.model);
      if (prep.modified) meta[skin.model] = [prep.decodedBytes, prep.decodedSha256];
    }
    return {...runtimeConfig, bundledZstAssets: paths.sort(), bundledAssetMeta: meta,
      cdnGunMeta: gunEntries.length ? gunIndex(new Set(paths)) : undefined};
  }
  const shellBytes = items => Object.entries(makeShell(withSkins(items)))
    .reduce((sum, [name, data]) => sum + entryBytes(name, data), 0);
  const reserved = choices.filter(({skin}) => keep.has(skin.id));
  if (reserved.length !== keep.size) throw Error('Missing a required balanced skin or animation');
  const free = budget - reserved.reduce((sum, item) => sum + item.cost, 0);
  const optional = choices.filter(({skin}) => !keep.has(skin.id));
  const extra = growth
    ? growthOrder(optional, free, items => shellBytes([...reserved, ...items]))
    : selectSkins(optional, free, items => shellBytes([...reserved, ...items]));
  const chosen = [...reserved, ...extra];
  const start = toyBytes;

  for (const {skin} of chosen) {
    if (!await addPublicAssetToToy(skin.model)) throw new Error("Missing skin: " + skin.id);
    packedSkinIds.push(skin.id);
  }
  runtimeConfig.bundledZstAssets = [...bundledZstAssets].sort();
  if (gunEntries.length) runtimeConfig.cdnGunMeta = gunIndex(addedPublicAssets);
  optionalWeaponBytes += toyBytes - start;
}
breakdown.optionalWeaponsMB = +(optionalWeaponBytes / 1e6).toFixed(2);

const shell = makeShell(runtimeConfig);
const hashedRuntimeConfig = Object.keys(shell)[0];
hashedShellMap['runtime-config.js'] = hashedRuntimeConfig;
for (const [name, data] of Object.entries(shell)) writeToyBuffer(name, data);

const zip = maxSkins ? zipDirectory(TOY_OUT) : null;
checkToyPackage(runtimeConfig, zip?.length ?? toyBytes, maxSkins ? ZIP_TARGET : toyLimitBytes);
if (zip) fs.writeFileSync(TOY_OUT + '.zip', zip);

// =========================================================================
// PART 2: BUILD COMPLETE CDN BUNDLE (FOR R2 / TENCENT COS / ALIYUN OSS)
// =========================================================================
let cdnBytes = offlineManifestBytes.length;
let cdnFiles = 1;
function copyCdnFile(src, relPath) {
  const dst = path.join(CDN_OUT, relPath);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  cdnBytes += fs.statSync(dst).size;
  cdnFiles++;
}
for (const name of licenseFiles) copyCdnFile(path.join(DIST, name), name);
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
// 2b. All 9 maps compact runtime (identity and precompressed representations)
copyCdnFile(path.join(MAPS_SRC, 'catalog.json'), 'catalog.json');
copyTreeToCdn(path.join(MAPS_SRC, 'radars'), 'radars');
copyTreeToCdn(MODE_PREVIEWS, 'mode-previews');
for (const mapId of MAP_PRIORITY) {
  const dir = path.join(MAPS_SRC, mapId);
  if (!fs.existsSync(path.join(dir, 'render/map.p8b')) && !fs.existsSync(path.join(dir, 'render/map.mgp'))) continue;
  for (const rel of [...MAP_FILES, 'render/map.p8b', 'compact-manifest.json', 'READY.json']) {
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) continue;
    copyCdnFile(full, `maps/${mapId}/${rel}`);
    // Also expose flat paths (maps/<id>/map.json, physics.vidx, etc.) for direct web CDN offload
    if (rel.startsWith('compiled/')) {
      copyCdnFile(full, `maps/${mapId}/${rel.slice('compiled/'.length)}`);
    }
  }
}

const delivery = buildDelivery(CDN_OUT, MAP_PRIORITY, runtimeConfig.cdnGunMeta || {}, variants);
cdnFiles += delivery.gzipFiles + delivery.optimizedFiles;
cdnBytes += delivery.gzipBytes + delivery.optimizedBytes;
const uploadGuide = `# 随时随地CS · 静态资源交付清单

## Toy 前端

| 项目 | 本次构建 |
| --- | --- |
| 上传产物 | \`${path.relative(ROOT, TOY_OUT)}${zip ? ".zip" : "/"}\` |
| 实际大小 | ${toyBytes} 字节（${(toyBytes / 1e6).toFixed(2)} MB，${(toyBytes / (1024 * 1024)).toFixed(2)} MiB） |
| 体积预算 | ${zip ? `ZIP ${zip.length} / ${ZIP_TARGET} 字节` : `${toyLimitMB} MB（十进制）`} |
| 内置地图 | ${bundledMaps.length} 张，${bundledMaps.join(', ') || '全部从 CDN 加载'} |
| 基础枪械与刀具 | ${starterIds.length} 个 |
| 额外武器皮肤 | ${packedSkinIds.length - starterIds.length} 个 |
| 运行配置 | \`${hashedRuntimeConfig}\` |

上传前核对作品可用额度和本次实际大小。游戏入口由 \`--game-origin\` 和可选的 \`--game-origins\` 指定，静态资源地址由 \`--cdn-base\` 指定。若配置仍指向示例域名，请替换构建参数后重新打包。手动更改带哈希的文件会使文件名与内容不一致。

## CDN 资源

\`artifacts/deploy/cdn-bundle/\` 中的资源共 ${cdnFiles} 个文件，大小为 ${(cdnBytes / 1e6).toFixed(2)} MB，统计不含本清单。

- 保留原文件、同名 \`.gz\` 和 \`assets/optimized/\`。将同批 \`cdn-cache.conf\` 用于 Nginx 的 http 配置，按运维文档验证后再切换。
- 确认 \`/assets/\` 和 \`/maps/\` 均可从预览页加载，允许所需来源的跨域读取。
- 检查 \`GET\`、\`HEAD\` 及内容编码。只对带内容版本的路径设置长期不可变缓存。
- 使用预览包分别验证内置地图和按需下载的资源，再检查在线建房与本地人机练习。

## 对局网关

使用独立 CDN 时，核对 \`PERF_ASSET_BASE_URL\` 和 \`PERF_MAP_BASE_URL\` 与前端构建配置是否一致。确认资源可用后，再按部署方案检查 \`PERF_DISABLE_LOCAL_ASSETS\`、\`PERF_LOGIC_GATEWAY_ONLY\` 和 \`PERF_ALLOWED_ORIGINS\`。
`;
fs.writeFileSync(path.join(CDN_OUT, 'UPLOAD-GUIDE.md'), uploadGuide, 'utf8');

console.log(JSON.stringify({
  packagingCheckout: checkout,
  toyPackage: {
    dir: path.relative(ROOT, TOY_OUT),
    files: toyFiles,
    sizeMB: +(toyBytes / 1e6).toFixed(2),
    sizeMiB: +(toyBytes / (1024 * 1024)).toFixed(2),
    sizeBytes: toyBytes,
    zipBytes: zip?.length,
    zipTarget: maxSkins ? ZIP_TARGET : undefined,
    limitMB: maxSkins ? ZIP_TARGET / 1e6 : toyLimitMB,
    limitMiB: (maxSkins ? ZIP_TARGET : toyLimitBytes) / 2 ** 20,
    bundledMapsCount: bundledMaps.length,
    bundledMaps,
    packedStarterWeapons: starterIds.length,
    packedOptionalViewmodels,
    packedSkinIds,
    bundledAssetsCount: bundledAssets.length,
    bundledGzAssetsCount: bundledGzAssets.length,
    bundledZstAssetsCount: bundledZstAssets.length,
    bundledOptMetaCount: Object.keys(bundledAssetMeta).length,
    packedHotAgents,
    packedMusicFiles,
    hashedShellFiles: hashedShellMap,
    breakdownMB: breakdown,
  },
  cdnBundle: {
    delivery,
    dir: path.relative(ROOT, CDN_OUT),
    files: cdnFiles,
    sizeMB: +(cdnBytes / 1e6).toFixed(2),
  },
}, null, 2));

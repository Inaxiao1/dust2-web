import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { PERFORMANCE_MAPS } from '../../shared/performance-map-pool.js';
import { encodeCompactNavAudit, applyCompactNavAudit } from '../../shared/compact-nav-audit.js';
import { edgeGoals } from './navigation-movement.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAPS_ROOT = path.join(ROOT, 'artifacts', 'performance-maps', 'maps-v1');
const ZSTD_PARAMS = typeof zlib.zstdCompressSync === 'function'
  ? { [zlib.constants.ZSTD_c_compressionLevel]: 19, [zlib.constants.ZSTD_c_windowLog]: 22 }
  : null;

let totalRaw = 0;
let totalZst = 0;

for (const entry of PERFORMANCE_MAPS) {
  const id = entry.id;
  const dir = path.join(MAPS_ROOT, id);
  const navPath = path.join(dir, 'compiled', 'nav.json');
  const auditPath = path.join(dir, 'navigation-audit.json');
  if (!fs.existsSync(navPath) || !fs.existsSync(auditPath)) {
    throw new Error(`Missing nav.json or navigation-audit.json for ${id}`);
  }
  const nav = JSON.parse(fs.readFileSync(navPath, 'utf8'));
  const audit = JSON.parse(fs.readFileSync(auditPath, 'utf8'));
  const compact = encodeCompactNavAudit(nav, audit);
  const roundTrip = applyCompactNavAudit(nav, compact);

  // Strict round-trip verification
  const origStands = new Map(audit.standPoints.map((sp) => [sp.id, sp]));
  const origAccepted = new Set(audit.acceptedEdges || []);
  if (roundTrip.stands.size !== origStands.size) {
    throw new Error(`${id}: stand count mismatch ${roundTrip.stands.size} !== ${origStands.size}`);
  }
  if (roundTrip.accepted.size !== origAccepted.size) {
    throw new Error(`${id}: accepted edge count mismatch ${roundTrip.accepted.size} !== ${origAccepted.size}`);
  }
  for (const key of origAccepted) {
    if (!roundTrip.accepted.has(key)) throw new Error(`${id}: missing accepted edge ${key}`);
  }

  const rtById = new Map(roundTrip.nodes.map((n) => [n.id, n]));
  let maxErr = 0;
  for (const [nodeId, sp] of origStands) {
    const got = rtById.get(nodeId);
    if (!got || Boolean(got.crouch) !== Boolean(sp.crouch)) {
      throw new Error(`${id}: crouch/node mismatch at ${nodeId}`);
    }
    const err = Math.hypot((got.x || 0) - (sp.x || 0), (got.y || 0) - (sp.y || 0), (got.z || 0) - (sp.z || 0));
    if (err > maxErr) maxErr = err;
    if (err > 0.0002) {
      throw new Error(`${id}: stand coordinate error ${err.toFixed(6)}m at ${nodeId}`);
    }
  }

  for (const plan of audit.edgePlans || []) {
    const mode = roundTrip.edgeModes.get(`${plan.from}>${plan.to}`) || 'walk';
    if (mode !== plan.mode) {
      throw new Error(`${id}: mode mismatch on ${plan.key}: ${mode} !== ${plan.mode}`);
    }
    const goals = edgeGoals(rtById.get(plan.from), rtById.get(plan.to), mode);
    if (goals.length !== plan.goals.length) {
      throw new Error(`${id}: edgeGoals length mismatch on ${plan.key}`);
    }
    for (let i = 0; i < goals.length; i++) {
      const gErr = Math.hypot(
        goals[i].x - plan.goals[i].x,
        goals[i].y - plan.goals[i].y,
        goals[i].z - plan.goals[i].z,
      );
      if (gErr > 0.0003) {
        throw new Error(`${id}: edgeGoal error ${gErr.toFixed(6)}m on ${plan.key}`);
      }
    }
  }

  const outPath = path.join(dir, 'compiled', 'nav-audit.json');
  const rawBuf = Buffer.from(JSON.stringify(compact), 'utf8');
  fs.writeFileSync(outPath, rawBuf);
  const zstLen = ZSTD_PARAMS ? zlib.zstdCompressSync(rawBuf, { params: ZSTD_PARAMS }).length : 0;
  totalRaw += rawBuf.length;
  totalZst += zstLen;
  console.log(
    `${id.padEnd(11)} stands=${roundTrip.stands.size} edges=${roundTrip.accepted.size} ` +
    `nonWalk=${roundTrip.edgeModes.size} maxErr=${maxErr.toFixed(6)}m ` +
    `raw=${(rawBuf.length / 1024).toFixed(1)}KB zst=${(zstLen / 1024).toFixed(1)}KB`,
  );
}

console.log(`TOTAL 9 maps: raw=${(totalRaw / 1024).toFixed(1)}KB zst=${(totalZst / 1024).toFixed(1)}KB`);

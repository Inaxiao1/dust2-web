/**
 * Lossless-enough (0.1 mm stand-point delta) compact encoding of `navigation-audit.json`
 * so offline local-bot matches match the authoritative server's verified navigation graph
 * and edge movement plans (~11 KB Zstd-19 per map instead of ~2.8 MB raw JSON).
 */
export const COMPACT_NAV_AUDIT_VERSION = 1;
const DELTA_SCALE = 10000; // 0.1 mm precision

export function encodeCompactNavAudit(nav, audit) {
  if (!Array.isArray(nav) || !audit || !Array.isArray(audit.standPoints)) {
    throw new Error('Invalid nav or audit input');
  }
  const navById = new Map(nav.map((n) => [n.id, n]));
  const stands = new Map(audit.standPoints.map((sp) => [sp.id, sp]));
  const accepted = new Set(audit.acceptedEdges || []);

  const invalidStands = [];
  const rejected = [];
  for (const n of nav) {
    if (!stands.has(n.id)) {
      invalidStands.push(n.id);
      continue;
    }
    for (const nb of n.neighbors || []) {
      if (!stands.has(nb)) continue;
      if (!accepted.has(`${n.id}>${nb}`)) {
        rejected.push([n.id, nb]);
      }
    }
  }

  const nonWalk = {};
  for (const plan of audit.edgePlans || []) {
    if (!plan || plan.mode === 'walk' || !plan.mode) continue;
    (nonWalk[plan.mode] ||= []).push([plan.from, plan.to]);
  }

  const standDeltas = [];
  const crouchIds = [];
  for (const sp of audit.standPoints) {
    const base = navById.get(sp.id);
    if (!base) continue;
    const dx = Math.round(((sp.x || 0) - (base.x || 0)) * DELTA_SCALE);
    const dy = Math.round(((sp.y || 0) - (base.y || 0)) * DELTA_SCALE);
    const dz = Math.round(((sp.z || 0) - (base.z || 0)) * DELTA_SCALE);
    if (dx || dy || dz) standDeltas.push(sp.id, dx, dy, dz);
    if (Boolean(sp.crouch) !== Boolean(base.crouch)) crouchIds.push(sp.id, sp.crouch ? 1 : 0);
  }

  return {
    v: COMPACT_NAV_AUDIT_VERSION,
    invalidStands,
    rejected,
    nonWalk,
    standDeltas,
    crouchIds,
  };
}

export function applyCompactNavAudit(nav, compact) {
  if (!Array.isArray(nav) || !compact || compact.v !== COMPACT_NAV_AUDIT_VERSION) {
    throw new Error('Invalid compact nav-audit payload');
  }
  const nodes = nav.map((n) => ({
    ...n,
    neighbors: Array.isArray(n.neighbors) ? [...n.neighbors] : [],
  }));
  const byId = new Map(nodes.map((n) => [n.id, n]));

  const deltas = compact.standDeltas || [];
  for (let i = 0; i + 3 < deltas.length; i += 4) {
    const node = byId.get(deltas[i]);
    if (!node) continue;
    node.x = (node.x || 0) + deltas[i + 1] / DELTA_SCALE;
    node.y = (node.y || 0) + deltas[i + 2] / DELTA_SCALE;
    node.z = (node.z || 0) + deltas[i + 3] / DELTA_SCALE;
  }

  const crouchIds = compact.crouchIds || [];
  for (let i = 0; i + 1 < crouchIds.length; i += 2) {
    const node = byId.get(crouchIds[i]);
    if (!node) continue;
    node.crouch = Boolean(crouchIds[i + 1]);
  }

  const invalidSet = new Set(compact.invalidStands || []);
  const stands = new Set();
  for (const n of nodes) {
    if (!invalidSet.has(n.id)) stands.add(n.id);
  }

  const rejectedSet = new Set((compact.rejected || []).map(([a, b]) => `${a}>${b}`));
  const accepted = new Set();
  for (const n of nodes) {
    if (!stands.has(n.id)) continue;
    for (const nb of n.neighbors) {
      if (!stands.has(nb)) continue;
      const key = `${n.id}>${nb}`;
      if (!rejectedSet.has(key)) accepted.add(key);
    }
  }

  const edgeModes = new Map();
  for (const [mode, pairs] of Object.entries(compact.nonWalk || {})) {
    if (!Array.isArray(pairs)) continue;
    for (const pair of pairs) {
      if (Array.isArray(pair) && pair.length >= 2) {
        edgeModes.set(`${pair[0]}>${pair[1]}`, mode);
      }
    }
  }

  return { nodes, stands, accepted, edgeModes };
}

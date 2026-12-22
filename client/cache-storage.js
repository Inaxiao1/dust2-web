// Embedded browsers can throw SecurityError on the getter itself, before open().
export function getCacheStorage() {
  try { return globalThis.caches ?? null; }
  catch { return null; }
}

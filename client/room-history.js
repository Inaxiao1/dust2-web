// Joining uses the parsed room, not the address bar. Some embedded WebKit
// pages forbid same-document history updates even after the room is loaded.
export function replaceRoomUrl(url, target) {
  try {
    (target ?? globalThis.history).replaceState(null, '', url);
  } catch (error) {
    if (error?.name !== 'SecurityError') throw error;
  }
}

const RESUME_STORAGE_KEY = 'cs.resume.v1';
export function readStoredResume(mapId, roomCode) {
  if (!roomCode) return null;
  try {
    const raw = sessionStorage.getItem(RESUME_STORAGE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved || saved.room !== roomCode || (saved.mapId || 'de_dust2') !== (mapId || 'de_dust2'))
      return null;
    if (Date.now() > (saved.expiresAt || 0)) {
      sessionStorage.removeItem(RESUME_STORAGE_KEY);
      return null;
    }
    return saved.resumeToken || null;
  } catch {
    return null;
  }
}
export function saveStoredResume(mapId, roomCode, resumeToken, graceMs) {
  try {
    if (!resumeToken || !roomCode) {
      // Cleanup from an old room must not invalidate a newer room's seat.
      if (roomCode && !readStoredResume(mapId, roomCode)) return;
      sessionStorage.removeItem(RESUME_STORAGE_KEY);
      return;
    }
    sessionStorage.setItem(
      RESUME_STORAGE_KEY,
      JSON.stringify({
        mapId: mapId || 'de_dust2',
        room: roomCode,
        resumeToken,
        expiresAt: Date.now() + (graceMs || 30000),
      })
    );
  } catch {}
}

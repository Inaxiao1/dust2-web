// Joining uses the parsed room, not the address bar. Some embedded WebKit
// pages forbid same-document history updates even after the room is loaded.
export function replaceRoomUrl(url, target) {
  try {
    (target ?? globalThis.history).replaceState(null, '', url);
  } catch (error) {
    if (error?.name !== 'SecurityError') throw error;
  }
}

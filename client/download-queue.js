// One outstanding optional CDN transfer. Package reads and required assets
// can still use the remaining slots. Timers start after admission.
export function createDownloadQueue(limit = 3) {
  const queue = [];
  let active = 0, remoteBusy = false;
  function pump() {
    while (active < limit) {
      const index = queue.findIndex(item => !item.remote || !remoteBusy);
      if (index < 0) break;
      const [item] = queue.splice(index, 1);
      item.signal?.removeEventListener('abort', item.cancel);
      active++;
      if (item.remote) remoteBusy = true;
      let released = false;
      item.resolve(() => {
        if (released) return;
        released = true;
        active--;
        if (item.remote) remoteBusy = false;
        pump();
      });
    }
  }
  return function acquire(signal, remote, priority = false) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const item = {signal, remote, resolve, rank: !remote ? 0 : priority ? 1 : 2};
      item.cancel = () => {
        const index = queue.indexOf(item);
        if (index >= 0) queue.splice(index, 1);
        reject(signal.reason || new DOMException('已取消', 'AbortError'));
      };
      signal?.addEventListener('abort', item.cancel, {once:true});
      const index = queue.findIndex(other => other.rank > item.rank);
      queue.splice(index < 0 ? queue.length : index, 0, item);
      pump();
    });
  };
}

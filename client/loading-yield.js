// Give visible loading updates a chance to paint without tying loading to rendering.
export function yieldForLoading(signal, view = window) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const page = view.document;
    let frame, timeout, channel;

    const stopPainting = () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      if (timeout !== undefined) view.clearTimeout(timeout);
      frame = timeout = undefined;
    };
    const cleanup = () => {
      page.removeEventListener('visibilitychange', onVisibilityChange);
      signal?.removeEventListener('abort', onAbort);
      stopPainting();
      channel?.port1.close();
      channel?.port2.close();
    };
    const finish = () => { cleanup(); resolve(); };
    const onAbort = () => { cleanup(); reject(signal.reason); };
    const onVisibilityChange = () => {
      if (!page.hidden || channel) return;
      stopPainting();
      // A posted message yields a task even when the browser stops animation frames.
      channel = new view.MessageChannel();
      channel.port1.onmessage = finish;
      channel.port2.postMessage(null);
    };

    signal?.addEventListener('abort', onAbort, {once: true});
    page.addEventListener('visibilitychange', onVisibilityChange);
    if (page.hidden) {
      onVisibilityChange();
      return;
    }
    frame = view.requestAnimationFrame(() => { frame = view.requestAnimationFrame(finish); });
    // Some embedded or occluded views can stop painting before reporting visibility.
    timeout = view.setTimeout(finish, 100);
  });
}

export function createTimedSignal(parentSignal, timeoutMs, streaming = false) {
  if (!(timeoutMs > 0))
    return { signal: parentSignal, reset: () => {}, cleanup: () => {}, isTimedOut: () => false };
  const controller = new AbortController();
  let timedOut = false,
    idleTimer = null,
    maxTimer = null;
  const makeTimeoutError = () => {
    const err = new Error('资源下载超时，请重试');
    err.name = 'TimeoutError';
    err.code = 'ASSET_TIMEOUT';
    return err;
  };
  const onParentAbort = () =>
    controller.abort(parentSignal.reason || new DOMException('已取消', 'AbortError'));
  const onTimeout = () => {
    if (controller.signal.aborted) return;
    timedOut = true;
    controller.abort(makeTimeoutError());
  };
  const reset = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(onTimeout, timeoutMs);
  };
  const cleanup = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (maxTimer) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
    parentSignal?.removeEventListener('abort', onParentAbort);
  };
  if (parentSignal?.aborted) onParentAbort();
  else {
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });
    reset();
    // A visible in-match weapon already has a playable fallback. Allow a slow
    // transfer to finish while bytes keep arriving, with the same idle limit.
    maxTimer = setTimeout(onTimeout, streaming ? 45000 : Math.max(Math.round(timeoutMs * 2.5), 18000));
  }
  return { signal: controller.signal, reset, cleanup, isTimedOut: () => timedOut };
}

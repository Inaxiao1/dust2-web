import test from 'node:test';
import assert from 'node:assert/strict';
import { yieldForLoading } from '../client/loading-yield.js';

function fixture(hidden = false) {
  const document = Object.assign(new EventTarget(), {hidden});
  const frames = new Map();
  const timers = new Map();
  let id = 0;
  const schedule = (queue, callback) => {
    queue.set(++id, callback);
    return id;
  };
  const runNext = queue => {
    const [id, callback] = queue.entries().next().value;
    queue.delete(id);
    callback();
  };
  const view = {
    document, MessageChannel,
    requestAnimationFrame: callback => schedule(frames, callback),
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: callback => schedule(timers, callback),
    clearTimeout: id => timers.delete(id),
  };
  return {
    view, frames, timers,
    tickFrame: () => runNext(frames),
    tickTimer: () => runNext(timers),
    hide() { document.hidden = true; document.dispatchEvent(new Event('visibilitychange')); },
  };
}

test('visible loading gives the UI two frames and cancels its fallback timer', async () => {
  const f = fixture();
  let finished = false;
  const pending = yieldForLoading(undefined, f.view).then(() => { finished = true; });
  f.tickFrame();
  await Promise.resolve();
  assert.equal(finished, false);
  f.tickFrame();
  await pending;
  assert.equal(finished, true);
  assert.equal(f.timers.size, 0);
});

test('loading continues if hidden before or during a wait for animation frames', {timeout: 1000}, async () => {
  const hidden = fixture(true);
  await yieldForLoading(undefined, hidden.view);
  assert.equal(hidden.frames.size, 0);

  const switching = fixture();
  const pending = yieldForLoading(undefined, switching.view);
  switching.tickFrame();
  switching.hide();
  assert.equal(switching.frames.size, 0);
  assert.equal(switching.timers.size, 0);
  await pending;
});

test('loading has a fallback for missing frames even without a visibility change', async () => {
  const f = fixture();
  const pending = yieldForLoading(undefined, f.view);
  f.tickTimer();
  await pending;
  assert.equal(f.frames.size, 0);
});

test('cancelling loading clears pending scheduling in visible and hidden pages', async () => {
  for (const hidden of [false, true]) {
    const f = fixture(hidden);
    const abort = new AbortController();
    const pending = yieldForLoading(abort.signal, f.view);
    abort.abort();
    await assert.rejects(pending, {name: 'AbortError'});
    assert.equal(f.frames.size, 0);
    assert.equal(f.timers.size, 0);
  }
});

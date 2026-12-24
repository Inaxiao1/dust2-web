import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchSession, bindMatchPage } from '../client/match-session.js';
import { readStoredResume } from '../client/room-history.js';

const MAP = 'de_pyramid';
const welcome = { room: 'AAA456', resumeToken: 'local', reconnectGraceMs: 12000 };
function fixture(t, options = {}) {
  const data = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (k) => data.get(k),
      setItem: (k, v) => data.set(k, v),
      removeItem: (k) => data.delete(k),
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  });
  let index = 0,
    now = 0,
    expired = 0;
  const calls = [],
    pending = new Map();
  const timers = {
    setTimeout(cb, delay) {
      pending.set(index, { cb, delay });
      return index++;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
  };
  const session = new MatchSession({ mapId: MAP, timers, clock: () => now, ...options });
  const retry = (args = {}) =>
    session.retry({ connect: (seat) => calls.push(seat?.room), expired: () => expired++, ...args });
  const fire = (elapsed) => {
    const [id, { cb, delay }] = pending.entries().next().value;
    pending.delete(id);
    now += elapsed ?? delay;
    cb();
  };
  return { data, session, calls, pending, retry, fire, expired: () => expired };
}

test('retry budget survives failed handshakes, only a valid frame resets it', (t) => {
  const { session, calls, pending, retry, fire } = fixture(t);
  session.begin();
  session.welcome({ ...welcome, reconnectGraceMs: 30000 });
  for (const [n, ms] of [1000, 2000, 4000, 6000].entries()) {
    assert.deepEqual(retry(), { attempt: n + 1, delayMs: ms, limit: 4 });
    assert.equal(retry(), null);
    assert.equal(pending.size, 1);
    fire();
    session.welcome({ ...welcome, reconnectGraceMs: 30000 });
  }
  assert.equal(retry(), null);
  assert.deepEqual(calls, Array(4).fill(welcome.room));
  session.synchronized();
  assert.equal(session.recovering, false);
  assert.equal(retry().attempt, 1);
  session.end();
  assert.equal(pending.size, 0);
});

test('grace is measured from first loss, background timers cannot rejoin expired rooms', (t) => {
  const { session, calls, retry, fire, expired } = fixture(t);
  session.begin();
  session.welcome(welcome);
  retry();
  fire(11800);
  assert.equal(session.remainingMs, 200);
  assert.equal(retry(), null);
  session.synchronized();
  retry();
  fire(12000);
  assert.equal(expired(), 1);
  assert.equal(session.ticket(welcome.room), null);
  assert.deepEqual(calls, [welcome.room]);
  session.end();
  session.begin();
  session.welcome({ ...welcome, reconnectGraceMs: 0 });
  assert.equal(retry(), null);
  assert.equal(session.ticket(welcome.room), null);
});

test('a new entry aborts pending prompts and cancels queued retries including a timer id of zero', (t) => {
  const { session, calls, retry, pending } = fixture(t);
  const first = session.begin();
  session.welcome(welcome);
  retry();
  const delayed = pending.get(0).cb;
  const next = session.begin();
  assert.equal(first.aborted, true);
  assert.equal(next.aborted, false);
  assert.equal(pending.size, 0);
  delayed();
  assert.deepEqual(calls, []);
  assert.equal(session.ticket(welcome.room), null);
  assert.equal(retry(), null);
  assert.equal(retry({ allowInitial: true }).attempt, 1);
  session.end();
  assert.equal(pending.size, 0);
});

test('page history caching preserves active work, hard refresh remembers the seat and disposes once', (t) => {
  const { session, data } = fixture(t);
  const page = new EventTarget(),
    doc = new EventTarget();
  const hides = [];
  let disposed = 0;
  bindMatchPage(session, { onHide: (e) => hides.push(e.persisted), onDispose: () => disposed++ }, page, doc);
  const hide = (persisted) => page.dispatchEvent(Object.assign(new Event('pagehide'), { persisted }));
  const signal = session.begin();
  session.welcome(welcome);
  data.clear();
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(readStoredResume(MAP, welcome.room), welcome.resumeToken);
  hide(true);
  assert.equal(signal.aborted, false);
  assert.equal(disposed, 0);
  data.clear();
  hide(false);
  hide(false);
  assert.equal(signal.aborted, true);
  assert.deepEqual(hides, [true, false]);
  assert.equal(disposed, 1);
  assert.equal(readStoredResume(MAP, welcome.room), welcome.resumeToken);
  session.begin();
  session.welcome(welcome);
  session.end();
  session.end({ preserve: true });
  assert.equal(readStoredResume(MAP, welcome.room), null);
});

test('blocked browser storage leaves in-memory recovery intact and old rooms cannot clear a newer seat', (t) => {
  const { session } = fixture(t);
  session.begin();
  session.welcome(welcome);
  const second = new MatchSession({ mapId: MAP });
  second.begin();
  second.welcome({ ...welcome, room: 'B45678' });
  session.end();
  assert.equal(readStoredResume(MAP, 'B45678'), welcome.resumeToken);
  Object.defineProperty(globalThis, 'sessionStorage', {
    get() {
      throw new Error('Storage disabled');
    },
    configurable: true,
  });
  session.begin();
  session.welcome(welcome);
  assert.equal(session.ticket(welcome.room), welcome.resumeToken);
  assert.equal(session.ticket('other'), null);
  session.end();
});

test('all modes stop on normal shutdown or join rejection and retry frame stalls and seat handoffs', (t) => {
  const { session, retry, fire, calls, pending } = fixture(t);
  session.begin();
  for (const code of [1000, 4000]) assert.equal(retry({ code, allowInitial: true }), null);
  session.welcome(welcome);
  for (const code of [1000, 4000]) assert.equal(retry({ code }), null);
  assert.equal(pending.size, 0);
  assert.equal(session.recovering, false);
  for (const code of [4001, 4010, 1006]) {
    assert.equal(retry({ code }).attempt, 1);
    fire();
    session.synchronized();
  }
  assert.deepEqual(calls, Array(3).fill(welcome.room));
  session.end();
});

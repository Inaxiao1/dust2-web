import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startGameServer } from '../server/index.js';
import { disconnectMessage } from '../client/runtime-diagnostics.js';

function connectClient(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const inbox = [];
    const closeInfo = { closed: false, code: null, reason: '' };
    const waiters = [];
    const closeWaiters = [];
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      inbox.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
        }
      }
    });
    ws.on('close', (code, reasonBuf) => {
      closeInfo.closed = true;
      closeInfo.code = code;
      closeInfo.reason = reasonBuf ? reasonBuf.toString() : '';
      while (closeWaiters.length) closeWaiters.shift()(closeInfo);
    });
    ws.once('open', () => resolve({
      ws,
      inbox,
      closeInfo,
      send(obj) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); },
      waitFor(pred, timeoutMs = 4000) {
        const existing = inbox.find(pred);
        if (existing) return Promise.resolve(existing);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error('waitFor timed out')), timeoutMs);
          waiters.push({ pred, resolve: res, timer });
        });
      },
      waitClose(timeoutMs = 4000) {
        if (closeInfo.closed) return Promise.resolve(closeInfo);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error('waitClose timed out')), timeoutMs);
          closeWaiters.push((info) => { clearTimeout(timer); res(info); });
        });
      },
    }));
    ws.once('error', reject);
  });
}

test('AFK 2-min kick mechanism warns, evicts idle deathmatch clients cleanly with code 1000, respects activity & defuse dead-spectate pause', async () => {
  assert.ok(disconnectMessage(1000, 'AFK').includes('挂机超过 2 分钟'));

  const srv = await startGameServer({
    port: 0,
    host: '127.0.0.1',
    afkKickMs: 550,
    afkWarnMs: 280,
    reconnectGraceMs: 15000,
    rules: { freezeSeconds: 0.1 },
  });
  const wsUrl = `ws://127.0.0.1:${srv.port}/ws`;
  try {
    // 1. Idle player in deathmatch (sends pings + zero/sub-pixel-jitter inputs) -> AFK_WARNING then AFK_KICK + close(1000, 'AFK'), NO reconnect grace!
    const idle = await connectClient(wsUrl);
    idle.send({ type: 'join', room: 'AFKDM1', mode: 'deathmatch', team: 'T', name: 'IdleTarget', bots: 0, reconnect: true });
    const welcome = await idle.waitFor((m) => m.type === 'welcome');
    assert.equal(welcome.room, 'AFKDM1');

    let seq = 1;
    const idleLoop = setInterval(() => {
      if (idle.ws.readyState !== WebSocket.OPEN) { clearInterval(idleLoop); return; }
      idle.send({ type: 'ping', time: Date.now() });
      // Tiny sub-pixel yaw noise (< 0.015 rad) must NOT reset AFK!
      idle.send({ type: 'input', seq: seq++, forward: 0, right: 0, yaw: (seq % 2) * 0.002, pitch: 0, slot: 1 });
    }, 60);

    const warn = await idle.waitFor((m) => m.type === 'error' && m.code === 'AFK_WARNING', 2500);
    assert.ok(warn.message.includes('挂机'), `expected AFK warning: ${warn.message}`);
    const kick = await idle.waitFor((m) => m.type === 'error' && m.code === 'AFK_KICK', 2500);
    assert.ok(kick.message.includes('移出房间'), `expected AFK kick: ${kick.message}`);
    const closed = await idle.waitClose(2500);
    clearInterval(idleLoop);
    assert.equal(closed.code, 1000, 'AFK kick closes with code 1000 so existing live clients do NOT auto-reconnect');
    assert.equal(closed.reason, 'AFK');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(srv.rooms.has('AFKDM1'), false, 'AFK-kicked solo room closes immediately without reconnect grace');

    const metricsRes = await fetch(`http://127.0.0.1:${srv.port}/metrics`);
    const metricsText = await metricsRes.text();
    assert.ok(metricsText.includes('cs2_worker_afk_kicks_total') && metricsText.includes('} 1'), 'metrics counts AFK kick');

    // 2. Player who wakes up after AFK_WARNING (aims > 0.015 rad or moves) resets AFK timer and stays connected!
    const waker = await connectClient(wsUrl);
    waker.send({ type: 'join', room: 'AFKDM2', mode: 'deathmatch', team: 'CT', name: 'ActivePlayer', bots: 0 });
    await waker.waitFor((m) => m.type === 'welcome');
    await waker.waitFor((m) => m.type === 'error' && m.code === 'AFK_WARNING', 2500);

    let wSeq = 1;
    const wakeLoop = setInterval(() => {
      if (waker.ws.readyState !== WebSocket.OPEN) { clearInterval(wakeLoop); return; }
      waker.send({ type: 'input', seq: wSeq++, forward: 0, right: 0, yaw: wSeq * 0.05, pitch: 0, slot: 1 });
    }, 100);
    await new Promise((r) => setTimeout(r, 750));
    clearInterval(wakeLoop);
    assert.equal(waker.closeInfo.closed, false, 'waking up with aim movement cancels AFK kick');
    waker.ws.close(1000);
    await waker.waitClose(2000);

    // 3. Dead spectator in defuse mode: AFK timer pauses while !alive so long bomb rounds never false-kick!
    const defuseA = await connectClient(wsUrl);
    defuseA.send({ type: 'join', room: 'AFKDEF', mode: 'defuse', team: 'T', name: 'DeadSpec', bots: 0 });
    const wA = await defuseA.waitFor((m) => m.type === 'welcome');
    const room = srv.rooms.get('AFKDEF');
    assert.ok(room);
    const pA = room.players.get(wA.id);
    // Mark player dead as if killed early in a defuse round
    pA.alive = false;
    pA.health = 0;
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(defuseA.closeInfo.closed, false, 'dead spectator in defuse must NOT be kicked while !alive');
    defuseA.ws.close(1000);
    await defuseA.waitClose(2000);
  } finally {
    await srv.close();
  }
});

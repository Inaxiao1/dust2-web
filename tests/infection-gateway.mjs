import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { launch } from '../server/infection/host.js';
import { infectionGateway } from '../server/infection/gateway.js';
import { protocol } from '../shared/infection.js';
import { fileURLToPath } from 'node:url';

test('infection training gateway serves the real lobby, joins a chosen room and survives host shutdown', async (t) => {
  const host = await launch({ port: 0, key: 'depot', root: '/no-local-models' });
  t.after(() => host.close());
  const route = infectionGateway(host.port);
  const html = fileURLToPath(new URL('../scripts/maps/mode-ui/index.html', import.meta.url));
  const gateway = createServer((req, res) =>
    req.url === '/perf/' ? route.lobby(html, res) : route.forward(req, res)
  );
  gateway.on('upgrade', route.upgrade);
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => {
    gateway.close();
    gateway.closeAllConnections();
  });
  const origin = 'http://127.0.0.1:' + gateway.address().port;
  const base = origin + route.prefix;
  const lobby = await (await fetch(origin + '/perf/')).text();
  assert.ok(lobby.includes('href="' + route.prefix + '"'));
  for (const mode of ['deathmatch', 'defuse']) assert.ok(lobby.includes('data-quick-mode="' + mode + '"'));
  const shell = await (await fetch(base)).text();
  for (const id of [
    'hud',
    'score-ct',
    'score-t',
    'hitmarker',
    'health',
    'ammo',
    'pause-menu',
    'scoreboard',
    'crosshair',
  ]) {
    assert.equal(shell.split('id="' + id + '"').length, 2, id);
  }
  assert.ok(!shell.includes('id="touch"') && !shell.includes('id="cycle"'));
  const icon = await fetch(base + 'assets/ui-cs2/health.svg');
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get('content-type'), /^image\/svg/);
  const { map } = await (await fetch(base + 'config')).json();
  assert.ok(map.radar.rows.some((row) => /[1-9]/.test(row)));
  const packed = await fetch(base + 'play.js', { headers: { 'accept-encoding': 'gzip' } });
  const plain = await fetch(base + 'play.js', { headers: { 'accept-encoding': 'gzip;q=0' } });
  assert.equal(packed.headers.get('content-encoding'), 'gzip');
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.equal(await packed.text(), await plain.text());
  const ws = new WebSocket(base.replace('http:', 'ws:') + 'match', { origin });
  t.after(() => ws.terminate());
  await once(ws, 'open');
  ws.send(JSON.stringify({ type: 'join', room: '3', version: protocol }));
  const [msg] = await once(ws, 'message');
  assert.equal(JSON.parse(msg).type, 'joined');
  const directory = await (await fetch(base + 'directory')).json();
  assert.deepEqual(
    directory.map((row) => row.seats),
    [0, 0, 1, 0]
  );
  assert.deepEqual(Object.keys(directory[2]).sort(), ['id', 'phase', 'seats']);
  ws.close();
  await once(ws, 'close');
  host.close();
  assert.equal((await fetch(base)).status, 503);
  assert.equal((await fetch(origin + '/perf/')).status, 200);
});

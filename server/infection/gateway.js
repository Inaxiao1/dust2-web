import http from 'node:http';
import { readFile } from 'node:fs/promises';

// Opt-in, same-origin route for the loopback playtest only. Never forward
// account cookies or authentication headers to an independent training room.
export function infectionGateway(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid PERF_INFECTION_PORT');
  const host = '127.0.0.1';
  const prefix = '/perf/infection/';
  function forward(req, res) {
    const path = req.url.split('?')[0].slice(prefix.length - 1);
    if (!/^\/[a-zA-Z0-9./_-]*$/.test(path) || path.includes('..') || !['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(404).end();
      return;
    }
    const upstream = http.get(
      { host, port, path, headers: { 'accept-encoding': req.headers['accept-encoding'] || 'identity' } },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.on('error', () => res.destroy());
        reply.pipe(res);
      }
    );
    res.on('close', () => upstream.destroy());
    upstream.setTimeout(12000, () => upstream.destroy());
    upstream.on('error', () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<p>生化训练房暂时离线。</p><a href="/perf/">返回大厅</a>');
    });
  }
  function upgrade(req, socket, head) {
    const origin = req.headers.origin;
    if (
      req.url !== prefix + 'match' ||
      origin !== 'http://' + req.headers.host ||
      !req.headers['sec-websocket-key']
    ) {
      socket.destroy();
      return;
    }
    const up = http.request({
      host,
      port,
      path: '/match',
      headers: {
        host: req.headers.host,
        origin,
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': req.headers['sec-websocket-key'],
        'sec-websocket-version': '13',
      },
    });
    up.on('error', () => socket.destroy());
    up.on('response', (r) => {
      r.resume();
      socket.destroy();
    });
    up.on('upgrade', (r, remote, extra) => {
      socket.on('error', () => remote.destroy());
      remote.on('error', () => socket.destroy());
      remote.on('close', () => socket.destroy());
      socket.on('close', () => remote.destroy());
      if (socket.destroyed) {
        remote.destroy();
        return;
      }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
          r.headers['sec-websocket-accept'] +
          '\r\n\r\n'
      );
      if (extra.length) socket.write(extra);
      if (head.length) remote.write(head);
      remote.pipe(socket).pipe(remote);
    });
    up.end();
  }
  async function lobby(file, res) {
    const html = await readFile(file, 'utf8');
    const entry =
      '<a href="' +
      prefix +
      '" id="infection-entry" class="cmd-pill" style="text-decoration:none;color:#ffca64;border:1px solid #ffca6466;white-space:nowrap">生化对抗</a>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(
      html
        .replace('<!-- infection-playtest -->', entry)
        .replace(
          'class="command-mode-pills"',
          'class="command-mode-pills" style="grid-template-columns:repeat(4,minmax(0,1fr))"'
        )
    );
  }
  return { prefix, forward, upgrade, lobby };
}

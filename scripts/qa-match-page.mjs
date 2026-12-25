// The fixture worker supplies room data only. Serve the normal Vite output to
// browser tests that need an in-process room for stepping the simulation.
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.png': 'image/png',
};

const staticServers = new Map();

function resolveMatchStaticFile(dist, pathname) {
  if (pathname === '/play.html') return resolve(dist, 'private.html');
  if (pathname.startsWith('/assets/')) {
    const name = pathname.slice('/assets/'.length);
    const file = resolve(dist, 'assets', name);
    return /^[\w.-]+\.(?:js|css|svg|otf|woff2|webp|png)$/.test(name) && existsSync(file) ? file : null;
  }
  if (pathname === '/perf/mode-previews/de_pyramid-tile.webp' || pathname === '/perf/mode-previews/de_pyramid-sun.webp') {
    const file = resolve('scripts/maps/local-previews', pathname.slice('/perf/mode-previews/'.length));
    return existsSync(file) ? file : null;
  }
  if (pathname === '/icons/icon-192.png') {
    const file = resolve('public/icons/icon-192.png');
    return existsSync(file) ? file : null;
  }
  return null;
}

function ensureLoopbackStaticOrigin(dist) {
  let pending = staticServers.get(dist);
  if (!pending) {
    pending = new Promise((resolveOrigin, reject) => {
      const server = createServer((req, res) => {
        const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        const file = resolveMatchStaticFile(dist, pathname);
        if (!file) {
          res.writeHead(404, { Connection: 'close' }).end();
          return;
        }
        const body = readFileSync(file);
        res.writeHead(200, {
          'Content-Type': MIME_BY_EXT[extname(file).toLowerCase()] || 'application/octet-stream',
          'Content-Length': body.byteLength,
          'Cache-Control': 'no-store',
          Connection: 'close',
        });
        res.end(body);
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        const addr = server.address();
        resolveOrigin(`http://127.0.0.1:${addr.port}`);
      });
    });
    staticServers.set(dist, pending);
  }
  return pending;
}

export async function useMatchBuild(page, origin) {
  // Chrome 159+ tags route.fulfill() documents as IPAddressSpace::kPublic, which
  // blocks loopback WebSockets under Local Network Access checks. Routing static
  // build files through a real 127.0.0.1 server keeps the document in kLoopback
  // while preserving window.location.origin on the in-process room fixture.
  if (new URL(origin).hostname !== '127.0.0.1') throw Error('Expected local room fixture');
  const dist = resolve(process.env.PERF_GAME_DIST || 'dist');
  const html = resolve(dist, 'private.html');
  if (!existsSync(html)) throw Error('Build the game before running browser tests');
  const staticOrigin = await ensureLoopbackStaticOrigin(dist);
  const forwardToStatic = (route) => {
    const pathname = new URL(route.request().url()).pathname;
    return resolveMatchStaticFile(dist, pathname)
      ? route.continue({ url: staticOrigin + pathname })
      : route.fallback();
  };
  await page.route(origin + '/play.html*', forwardToStatic);
  await page.route(origin + '/assets/*', forwardToStatic);
  for (const file of ['de_pyramid-tile.webp', 'de_pyramid-sun.webp']) {
    await page.route(origin + '/perf/mode-previews/' + file, forwardToStatic);
  }
  await page.route(origin + '/icons/icon-192.png', forwardToStatic);
}

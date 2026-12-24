// The fixture worker supplies room data only. Serve the normal Vite output to
// browser tests that need an in-process room for stepping the simulation.
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

export async function useMatchBuild(page, origin) {
  // Chromium treats fulfilled documents as public. Limit this grant to the
  // in-process loopback fixture so its real WebSocket stays reachable.
  if (new URL(origin).hostname !== '127.0.0.1') throw Error('Expected local room fixture');
  await page.context().grantPermissions(['local-network-access'], { origin });
  const dist = resolve(process.env.PERF_GAME_DIST || 'dist');
  const html = resolve(dist, 'private.html');
  if (!existsSync(html)) throw Error('Build the game before running browser tests');
  await page.route(origin + '/play.html?*', (route) => route.fulfill({ path: html }));
  await page.route(origin + '/assets/*', (route) => {
    const name = new URL(route.request().url()).pathname.slice('/assets/'.length);
    const file = resolve(dist, 'assets', name);
    return /^[\w.-]+\.(?:js|css|svg|otf|woff2|webp|png)$/.test(name) && existsSync(file)
      ? route.fulfill({ path: file })
      : route.fallback();
  });
  for (const file of ['de_pyramid-tile.webp','de_pyramid-sun.webp']) await page.route(origin + '/perf/mode-previews/'+file, (route) =>
    route.fulfill({ path: resolve('scripts/maps/local-previews',file) })
  );
  await page.route(origin + '/icons/icon-192.png', (route) =>
    route.fulfill({ path: resolve('public/icons/icon-192.png') })
  );
}

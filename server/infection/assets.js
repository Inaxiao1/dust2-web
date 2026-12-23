import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
const pack = promisify(gzip);

// Only the host's fixed resource allowlist may supply keys. Concurrent joins
// share an asynchronous compression job instead of blocking the simulation.
export function assetSender() {
  const packed = new Map();
  return async function send(req, res, key, mime, read, cache) {
    const accepts = (req.headers['accept-encoding'] || '')
      .split(',')
      .some((v) => /^gzip(?:\s*;\s*q=(?:1(?:\.0*)?|0?\.\d*[1-9]\d*))?$/i.test(v.trim()));
    let body;
    try {
      if (accepts) {
        if (!packed.has(key))
          packed.set(
            key,
            Promise.resolve()
              .then(read)
              .then((bytes) => pack(bytes, { level: 5 }))
          );
        body = await packed.get(key);
      } else body = await read();
    } catch {
      if (accepts) packed.delete(key);
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': Buffer.byteLength(body),
      Vary: 'Accept-Encoding',
      'Cache-Control': cache,
      ...(accepts ? { 'Content-Encoding': 'gzip' } : {}),
    });
    res.end(body);
  };
}

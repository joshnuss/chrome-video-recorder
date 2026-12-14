import { randomUUID } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream';
import { savedRender } from './jobs.js';

/** Only local clients share the renderer's loopback interface. Never accept a file path from HTTP. */
export async function startMediaServer() {
  const routes = new Map<string, string>();
  const server = createServer((req, res) => {
    const id = routes.get(req.url ?? '');
    const file = id && savedRender(id)?.job.output;
    if (!file || req.headers.host !== host) return void res.writeHead(404).end();
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
    const size = statSync(file, { throwIfNoEntry: false })?.size;
    if (!size) return void res.writeHead(404).end();

    // Browsers request a single byte range when seeking, including suffixes for MP4 metadata.
    const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
    let start = 0, end = size - 1;
    if (range) {
      if (!range[1]) start = Math.max(0, size - Number(range[2]));
      else {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      }
      if (start > end) return void res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    res.writeHead(range ? 206 : 200, {
      'Content-Type': file.toLowerCase().endsWith('.mp4') ? 'video/mp4' : 'video/webm',
      'Content-Length': end - start + 1,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return void res.end();
    pipeline(createReadStream(file, { start, end }), res, () => {});
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No local media address');
  const host = `127.0.0.1:${address.port}`;
  const origin = `http://${host}`;
  return {
    origin,
    url(id: string) {
      const path = `/${randomUUID()}`;
      routes.set(path, id);
      return origin + path;
    },
    close: () => server.close(),
  };
}

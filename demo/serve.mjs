// A tiny file server for the demo site and the tests. No dependencies, answers range requests (videos need them).
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json',
  '.webm': 'video/webm', '.gif': 'image/gif', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
};

export function serve(root, { port = 0, host = '127.0.0.1', routes = {} } = {}) {
  const seen = [];
  const server = createServer((request, response) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url, 'http://x').pathname); } catch { response.writeHead(400).end(); return; }
    seen.push({ method: request.method, path: request.url, host: request.headers.host });
    if (routes[pathname]) { routes[pathname](request, response); return; }
    const file = normalize(join(root, pathname.endsWith('/') ? `${pathname}index.html` : pathname));
    let size;
    try {
      if (!file.startsWith(normalize(root) + sep) || !statSync(file).isFile()) throw new Error('no such file');
      ({ size } = statSync(file));
    } catch { response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
    const headers = { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    if (range && Number(range[1]) < size) {
      const start = Number(range[1]); const end = Math.min(size - 1, range[2] ? Number(range[2]) : size - 1);
      response.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
      createReadStream(file, { start, end }).pipe(response);
    } else {
      response.writeHead(200, { ...headers, 'content-length': size });
      createReadStream(file).pipe(response);
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve({
      url: `http://localhost:${server.address().port}`, port: server.address().port, seen,
      close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
    }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? 4173);
  try {
    const { url } = await serve(fileURLToPath(new URL('./site', import.meta.url)), { port });
    console.log(`The demo site is running at ${url}  (stop it with Ctrl+C)`);
  } catch (error) {
    console.error(error.code === 'EADDRINUSE'
      ? `Port ${port} is already in use. Give another one, for example: node demo/serve.mjs ${port + 1}, and write it into "url" in demo/trailer.json.`
      : `The demo site could not be started: ${error.message}`);
    process.exitCode = 1;
  }
}

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('./dist/', import.meta.url);
const port = Number(process.env.PORT ?? 8080);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

const rootPath = fileURLToPath(root);

async function resolveFile(requestPath) {
  const safe = normalize(requestPath).replace(/^..(\/|\\)/, '');
  const candidates = safe === '/' || safe === '' ? ['index.html'] : [safe, join(safe, 'index.html')];
  for (const candidate of candidates) {
    try {
      const filePath = join(rootPath, candidate);
      const info = await stat(filePath);
      if (info.isFile()) return filePath;
    } catch {
      /* try next */
    }
  }
  return join(rootPath, 'index.html');
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const filePath = await resolveFile(decodeURIComponent(url.pathname));
    const body = await readFile(filePath);
    const type = TYPES[extname(filePath)] ?? 'application/octet-stream';
    res.writeHead(200, {
      'content-type': type,
      'cache-control': filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable',
    });
    res.end(body);
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`server error: ${error instanceof Error ? error.message : String(error)}`);
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Logic Bench serving ${rootPath} on http://0.0.0.0:${port}`);
});

// Static file server for the repo root (web/ and src/). Port from PORT or 8069; --no-open skips the browser.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.agc': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

// Only these top-level folders are served; everything else (package.json, .git, tests, docs) is 404.
const PUBLIC_DIRS = ['web', 'src'];

async function handle(req, res, server) {
  // DNS rebinding guard: the Host header must name this server on a loopback name.
  const port = server.address().port;
  if (req.headers.host !== `localhost:${port}` && req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, 'Forbidden');
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  let path;
  try {
    path = decodeURIComponent(req.url.split(/[?#]/)[0]);   // raw path: URL parsing would silently fold ".." away
  } catch {
    return send(res, 400, 'Bad request');
  }
  if (path.includes('\0')) return send(res, 400, 'Bad request');
  if (path === '/' || path === '/web') {
    res.writeHead(302, { Location: '/web/' });
    return res.end();
  }
  const segs = path.split(/[\\/]/).filter(Boolean);
  if (segs.some((s) => s.startsWith('.')) || !PUBLIC_DIRS.includes(segs[0])) return send(res, 404, 'Not found');
  let file = resolve(join(ROOT, path));
  if (file !== ROOT && !file.startsWith(ROOT + sep)) return send(res, 404, 'Not found');
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    const data = await readFile(file);
    send(res, 200, req.method === 'HEAD' ? '' : data, MIME[extname(file).toLowerCase()] ?? 'application/octet-stream');
  } catch {
    send(res, 404, 'Not found');
  }
}

// Resolves with the listening server. port 0 picks a free port.
export function startServer({ port = Number(process.env.PORT) || 8069, open = true } = {}) {
  const server = createServer((req, res) => { handle(req, res, server); });
  return new Promise((resolveStart, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const url = `http://localhost:${server.address().port}/web/`;
      if (open && process.platform === 'win32') exec(`start "" "${url}"`);
      resolveStart(server);
    });
  });
}

// What to tell the user when startServer fails (null: not a known failure, print the raw error).
export function startupMessage(err, port) {
  if (err?.code === 'EADDRINUSE') return `Port ${port} is in use: is the simulator already running? Set PORT=<number> to use another port.`;
  if (err?.code === 'EACCES') return `Port ${port} cannot be used (permission denied). Set PORT=<number> to use another port.`;
  return null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8069;
  try {
    const server = await startServer({ port, open: !process.argv.includes('--no-open') });
    console.log(`AGC simulator: http://localhost:${server.address().port}/web/`);
  } catch (err) {
    const msg = startupMessage(err, port);
    if (!msg) throw err;
    console.error(msg);
    process.exit(1);
  }
}

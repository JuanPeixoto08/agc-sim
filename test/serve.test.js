import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { startServer, MIME } from '../scripts/serve.js';

let server, base;
before(async () => {
  server = await startServer({ port: 0, open: false });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// Raw request: fetch() normalizes ../ away and cannot set Host.
const raw = (path, headers = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port: server.address().port, path, method: 'GET', headers }, (res) => {
    res.resume();
    res.on('end', () => resolve(res));
  });
  req.on('error', reject);
  req.end();
});

test('GET /web/ serves HTML', async () => {
  const res = await fetch(`${base}/web/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
});

test('JS modules are served as text/javascript', async () => {
  const res = await fetch(`${base}/src/core/cpu.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/javascript/);
});

test('.agc is text/plain and .css is text/css', async () => {
  assert.match((await fetch(`${base}/web/style.css`)).headers.get('content-type'), /text\/css/);
  assert.match(MIME['.agc'], /^text\/plain/);
});

test('path traversal does not escape the root', async () => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2f..%2fpackage.json', '/web/../../package.json', '/web/..%5c..%5cpackage.json']) {
    assert.equal((await raw(p)).statusCode, 404, p);
  }
});

test('only web/ and src/ are served', async () => {
  for (const p of ['/package.json', '/.git/config', '/web/.hidden', '/src/.env', '/test/serve.test.js', '/docs/reference/agc-hardware.md']) {
    assert.equal((await raw(p)).statusCode, 404, p);
  }
});

test('a Host that is not loopback:port is rejected (DNS rebinding)', async () => {
  assert.equal((await raw('/web/', { Host: 'evil.example:8069' })).statusCode, 403);
  assert.equal((await raw('/web/', { Host: `localhost:${server.address().port + 1}` })).statusCode, 403);
  assert.equal((await raw('/web/', { Host: `localhost:${server.address().port}` })).statusCode, 200);
});

test('/ and /web redirect to /web/', async () => {
  for (const p of ['/', '/web']) {
    const res = await raw(p);
    assert.equal(res.statusCode, 302, p);
    assert.equal(res.headers.location, '/web/');
  }
});

test('server listens on loopback only', () => {
  assert.equal(server.address().address, '127.0.0.1');
});

test('missing file is 404', async () => {
  assert.equal((await fetch(`${base}/web/nope.js`)).status, 404);
});

test('npm start with the port taken prints a friendly message, not a stack trace', async () => {
  const { spawnSync } = await import('node:child_process');
  const port = server.address().port;
  const r = spawnSync(process.execPath, ['scripts/serve.js', '--no-open'], { env: { ...process.env, PORT: String(port) }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`Port ${port} is in use: is the simulator already running\\? Set PORT=`));
  assert.doesNotMatch(r.stderr, /at .*\(node:|Error:/);
});

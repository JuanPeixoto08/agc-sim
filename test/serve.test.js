import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../scripts/serve.js';

let server, base;
before(async () => {
  server = await startServer({ port: 0, open: false });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const raw = (path) => new Promise((resolve, reject) => {
  // fetch() normalizes ../ away; use a raw socket request to keep the path as sent.
  import('node:http').then(({ request }) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, path, method: 'GET' }, (res) => {
      res.resume();
      res.on('end', () => resolve(res));
    });
    req.on('error', reject);
    req.end();
  });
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
  assert.equal((await fetch(`${base}/test/fixtures/asm/basic.agc`)).headers.get('content-type').split(';')[0], 'text/plain');
});

test('path traversal does not escape the root', async () => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2f..%2fpackage.json', '/web/../../package.json']) {
    const res = await raw(p);
    assert.ok(res.statusCode === 404 || res.statusCode === 400 || res.statusCode === 403, `${p} -> ${res.statusCode}`);
  }
});

test('missing file is 404', async () => {
  assert.equal((await fetch(`${base}/web/nope.js`)).status, 404);
});

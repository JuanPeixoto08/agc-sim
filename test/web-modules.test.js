import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../scripts/serve.js';

let server, base;
before(async () => {
  server = await startServer({ port: 0, open: false });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// Every ES module reachable from the page must resolve with a JS MIME type, so a bad import path fails here.
test('index.html loads and every imported module resolves', async () => {
  const html = await fetch(`${base}/web/index.html`);
  assert.equal(html.status, 200);
  const text = await html.text();
  const entries = [...text.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(entries.length > 0, 'index.html has a module script');
  const seen = new Set();
  const queue = entries.map((e) => new URL(e, `${base}/web/index.html`).pathname);
  while (queue.length) {
    const path = queue.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const res = await fetch(base + path);
    assert.equal(res.status, 200, `${path} -> ${res.status}`);
    assert.match(res.headers.get('content-type'), /^text\/javascript/, path);
    const src = await res.text();
    const re = /(?:^|\n)\s*(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
    for (const m of src.matchAll(re)) {
      const spec = m[1] ?? m[2];
      assert.ok(spec.startsWith('.') || spec.startsWith('/'), `${path} imports bare specifier ${spec}`);
      queue.push(new URL(spec, base + path).pathname);
    }
  }
  assert.ok(seen.size >= 5, `walked ${seen.size} modules`);
});

test('stylesheet is served and the examples index, when present, is a JSON array', async () => {
  assert.equal((await fetch(`${base}/web/style.css`)).status, 200);
  const ex = await fetch(`${base}/web/examples/index.json`);
  if (ex.status === 404) return;   // Task 12 adds it; the page handles its absence
  assert.equal(ex.status, 200);
  assert.ok(Array.isArray(await ex.json()));
});

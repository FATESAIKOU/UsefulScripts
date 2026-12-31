import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../lib/server.mjs';

test('C-29 C-30 loopback, one-use session and API authentication', async () => {
  const doc = { files: [{ name: 'test.png', kind: 'image', warnings: [], pages: [{ width: 1, height: 1, items: [], tiles: [{ y: 0, height: 1 }] }], rev: 1, marks: [], restored: false }] };
  const server = await createServer({ doc: () => doc });
  try {
    const url = new URL(server.url);
    const base = url.origin;
    const code = new URLSearchParams(url.hash.slice(1)).get('c');
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal((await fetch(`${base}/api/doc`)).status, 401);
    const opts = { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ code }) };
    assert.equal((await fetch(`${base}/api/session`, { ...opts, headers: { ...opts.headers, origin: 'http://example.com' } })).status, 403);
    assert.equal((await fetch(`${base}/api/session`, { ...opts, headers: { 'content-type': 'application/json' } })).status, 403);
    const response = await fetch(`${base}/api/session`, opts);
    assert.equal(response.status, 200);
    const { token } = await response.json();
    assert.equal((await fetch(`${base}/api/session`, opts)).status, 403);
    const data = await fetch(`${base}/api/doc`, { headers: { 'x-redpen-token': token } });
    assert.equal(data.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(await data.json(), doc);
  } finally { await server.close(); }
});

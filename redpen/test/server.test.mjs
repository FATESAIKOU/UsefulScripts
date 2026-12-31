import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createServer } from '../lib/server.mjs';

const doc = { files: [{ name: 'test.png', kind: 'image', warnings: [], pages: [{ width: 1, height: 1, items: [], tiles: [{ y: 0, height: 1 }] }], rev: 1, marks: [], restored: false }] };
async function session(server) {
  const url = new URL(server.url);
  const base = url.origin;
  const code = new URLSearchParams(url.hash.slice(1)).get('c');
  const response = await fetch(`${base}/api/session`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  return { base, token: (await response.json()).token };
}

test('C-29 C-30 loopback, one-use session and API authentication', async () => {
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

test('C-29 C-30 错误回應是 ApiError，401 先於 404', async () => {
  const server = await createServer({ doc: () => doc });
  try {
    const { base, token } = await session(server);
    const noToken = await fetch(`${base}/api/nothing`);
    assert.equal(noToken.status, 401);
    assert.deepEqual(await noToken.json(), { error: 'unauthorized', message: 'unauthorized' });
    const missing = await fetch(`${base}/api/nothing`, { headers: { 'x-redpen-token': token } });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, 'not_found');
    // fetch 會覆寫 host 標頭，改用 http 才能送出錯的 Host。
    const badHost = await new Promise((resolve, reject) => {
      http.get(`${base}/api/doc`, { headers: { 'x-redpen-token': token, host: 'example.com' } }, res => {
        let text = '';
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      }).on('error', reject);
    });
    assert.equal(badHost.status, 403);
    assert.equal(badHost.body.error, 'forbidden');
  } finally { await server.close(); }
});

test('C-6 存活連線全斷後寬限期內沒接回 → onDisconnect；接回則不觸發', async () => {
  let disconnects = 0;
  const server = await createServer({ doc: () => doc, onDisconnect: () => { disconnects++; } }, { graceMs: 200 });
  try {
    const { base, token } = await session(server);
    const controller = new AbortController();
    const alive = await fetch(`${base}/api/alive`, { headers: { 'x-redpen-token': token }, signal: controller.signal });
    assert.equal(alive.status, 200);
    assert.match(alive.headers.get('content-type'), /^text\/plain/);
    controller.abort();
    await new Promise(resolve => setTimeout(resolve, 50));
    const again = await fetch(`${base}/api/alive`, { headers: { 'x-redpen-token': token }, signal: new AbortController().signal });
    assert.equal(again.status, 200);
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(disconnects, 0, '接回後不應觸發');
    again.body.cancel();
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(disconnects, 1);
  } finally { await server.close(); }
});

test('C-8 有存活連線與閒置連線時 close 很快結束', async () => {
  const server = await createServer({ doc: () => doc });
  const { base, token } = await session(server);
  const alive = await fetch(`${base}/api/alive`, { headers: { 'x-redpen-token': token } });
  assert.equal(alive.status, 200);
  const idle = net.connect(Number(new URL(base).port), '127.0.0.1');
  await new Promise(resolve => idle.once('connect', resolve));
  const started = Date.now();
  await server.close();
  assert.ok(Date.now() - started < 1500, `close took ${Date.now() - started} ms`);
  idle.destroy();
});

test('C-33 收 JSON 的路由超過上限 → 413 ApiError（草稿 PUT 不設上限）', async () => {
  const server = await createServer({ doc: () => doc, plan: () => ({ planId: 'p', files: [] }), draft: () => ({ rev: 1 }) });
  try {
    const { base, token } = await session(server);
    const big = Buffer.alloc(5 * 1024 * 1024 + 1, 'a');
    const plan = await fetch(`${base}/api/plan`, { method: 'POST', headers: { origin: base, 'x-redpen-token': token }, body: big });
    assert.equal(plan.status, 413);
    assert.equal((await plan.json()).error, 'too_large');
    const draft = await fetch(`${base}/api/draft/0`, { method: 'PUT', headers: { origin: base, 'x-redpen-token': token }, body: big });
    assert.equal(draft.status, 200);
  } finally { await server.close(); }
});

test('C-9 回呼丟出 500 → internal，行程還在', async () => {
  const server = await createServer({ doc: () => { throw new Error('disk gone'); } });
  try {
    const { base, token } = await session(server);
    const response = await fetch(`${base}/api/doc`, { headers: { 'x-redpen-token': token } });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'internal', message: 'Internal error' });
    assert.equal((await fetch(`${base}/api/doc`, { headers: { 'x-redpen-token': token } })).status, 500);
  } finally { await server.close(); }
});

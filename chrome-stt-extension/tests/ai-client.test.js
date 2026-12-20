import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiClient, AI_ENDPOINT, CLIENT_ERRORS, parseRetryAfterMs } from '../js/ai-client.js';
import { RHYTHM } from '../js/ai-prompt.js';

const KEY = 'test-key-not-real';
const MSGS = [{ role: 'user', content: 'test transcript line' }];
const OK_BODY = { model: 'deepseek-v4-pro', message: { role: 'assistant', content: '{"offTopic":false}' }, done: true };

// Records each setTimer delay; only fire() runs a callback, so nothing waits on real time.
function fakeTimers() {
  const pending = new Map();
  const delays = [];
  const cleared = [];
  let nextId = 1;
  return {
    delays,
    cleared,
    setTimer(fn, ms) {
      const id = nextId++;
      pending.set(id, fn);
      delays.push(ms);
      return id;
    },
    clearTimer(id) {
      cleared.push(id);
      pending.delete(id);
    },
    fire() {
      for (const [id, fn] of [...pending]) {
        pending.delete(id);
        fn();
      }
    },
    pendingCount: () => pending.size,
  };
}

function mockFetch(respond) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return respond(init);
  };
  fn.calls = calls;
  return fn;
}

const okResponse = () => new Response(JSON.stringify(OK_BODY), { status: 200 });
// Behaves like the real fetch: rejects with AbortError when the signal fires.
const hang = (init) =>
  new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

function setup({ fetchImpl = mockFetch(okResponse), ...opts } = {}) {
  const timers = fakeTimers();
  const client = createAiClient({
    gate: true,
    fetchImpl,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    ...opts,
  });
  return { client, fetch: fetchImpl, timers };
}

const call = (client, over = {}) =>
  client.chat({ apiKey: KEY, model: 'deepseek-v4-pro', messages: MSGS, rhythm: RHYTHM.DIGEST, ...over });

test('gate closed: nothing is sent and the reply is gate_closed', async () => {
  for (const gate of [undefined, false, 'true', 1, () => false]) {
    const f = mockFetch(okResponse);
    const client = createAiClient({ gate, fetchImpl: f });
    assert.deepEqual(await call(client), { ok: false, code: CLIENT_ERRORS.GATE_CLOSED }, `gate=${String(gate)}`);
    assert.equal(f.calls.length, 0);
  }
});

test('gate is read at call time when given as a function', async () => {
  let open = false;
  const f = mockFetch(okResponse);
  const { client } = setup({ fetchImpl: f, gate: () => open });
  assert.equal((await call(client)).code, CLIENT_ERRORS.GATE_CLOSED);
  open = true;
  assert.equal((await call(client)).ok, true);
  assert.equal(f.calls.length, 1);
});

test('default allowlist accepts exactly the two fast/main ids and sends them as given', async () => {
  for (const model of ['deepseek-v4.1-flash', 'deepseek-v4-pro']) {
    const f = mockFetch(okResponse);
    const { client } = setup({ fetchImpl: f });
    assert.equal((await call(client, { model })).ok, true);
    assert.equal(JSON.parse(f.calls[0].init.body).model, model);
  }
});

test('model whitelist rejects case, space, prefix, suffix, empty and non-string values without fetch', async () => {
  const bad = [
    'DeepSeek-V4-Pro',
    'DEEPSEEK-V4-PRO',
    ' deepseek-v4-pro',
    'deepseek-v4-pro ',
    'deepseek-v4-pro\n',
    'deepseek-v4',
    'deepseek',
    'deepseek-v4-pro-x',
    'deepseek-v4.1-flash-free',
    'agnes free',
    '',
    '   ',
    undefined,
    null,
    42,
    ['deepseek-v4-pro'],
    { id: 'deepseek-v4-pro' },
  ];
  for (const model of bad) {
    const f = mockFetch(okResponse);
    const { client } = setup({ fetchImpl: f });
    assert.deepEqual(await call(client, { model }), { ok: false, code: CLIENT_ERRORS.MODEL_NOT_ALLOWED }, `model=${JSON.stringify(model)}`);
    assert.equal(f.calls.length, 0, `fetch must not run for ${JSON.stringify(model)}`);
  }
});

test('a caller-supplied allowlist replaces the default and must be an explicit id list', async () => {
  const f = mockFetch(okResponse);
  const { client } = setup({ fetchImpl: f, allowedModels: ['custom-model'] });
  assert.equal((await call(client, { model: 'custom-model' })).ok, true);
  assert.equal((await call(client, { model: 'deepseek-v4-pro' })).code, CLIENT_ERRORS.MODEL_NOT_ALLOWED);
  assert.equal(f.calls.length, 1);

  for (const bad of [[], ['  '], ' custom-model', 'custom-model', [42], null]) {
    assert.throws(() => createAiClient({ allowedModels: bad }), TypeError, `allowedModels=${JSON.stringify(bad)}`);
  }
});

test('missing or blank key and non-array messages fail before fetch', async () => {
  const f = mockFetch(okResponse);
  const { client } = setup({ fetchImpl: f });
  for (const apiKey of [undefined, '', '   ', 7]) {
    assert.deepEqual(await call(client, { apiKey }), { ok: false, code: CLIENT_ERRORS.AUTH });
  }
  assert.deepEqual(await call(client, { messages: 'text' }), { ok: false, code: CLIENT_ERRORS.BAD_REQUEST });
  assert.equal(f.calls.length, 0);
});

test('request shape: URL, method, headers, body and credentials are exact', async () => {
  const f = mockFetch(okResponse);
  const { client } = setup({ fetchImpl: f });
  const reply = await call(client, { model: 'deepseek-v4.1-flash', rhythm: RHYTHM.OFF_TOPIC });
  assert.deepEqual(reply, { ok: true, content: '{"offTopic":false}' });

  assert.equal(f.calls.length, 1);
  const { url, init } = f.calls[0];
  assert.equal(url, 'https://ollama.com/api/chat');
  assert.equal(url, AI_ENDPOINT);
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` });
  assert.equal(typeof init.body, 'string');
  assert.deepEqual(JSON.parse(init.body), { model: 'deepseek-v4.1-flash', messages: MSGS, stream: false });
  assert.equal(init.credentials, 'omit');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.signal.aborted, false);
});

test('401 and 403 map to auth', async () => {
  for (const status of [401, 403]) {
    const { client } = setup({ fetchImpl: mockFetch(() => new Response('denied', { status })) });
    assert.deepEqual(await call(client), { ok: false, code: 'auth' }, `status ${status}`);
  }
});

test('429 maps to rate_limited with retryAfterMs from Retry-After seconds', async () => {
  const { client } = setup({ fetchImpl: mockFetch(() => new Response('', { status: 429, headers: { 'Retry-After': '7' } })) });
  assert.deepEqual(await call(client), { ok: false, code: 'rate_limited', retryAfterMs: 7000 });
});

test('429 without Retry-After carries no retryAfterMs key', async () => {
  const { client } = setup({ fetchImpl: mockFetch(() => new Response('', { status: 429 })) });
  const reply = await call(client);
  assert.deepEqual(reply, { ok: false, code: 'rate_limited' });
  assert.equal('retryAfterMs' in reply, false);
});

test('429 with an HTTP-date Retry-After is converted against the injected clock', async () => {
  const nowMs = Date.parse('2026-12-20T00:00:00Z');
  const { client } = setup({
    fetchImpl: mockFetch(() => new Response('', { status: 429, headers: { 'Retry-After': 'Sun, 20 Dec 2026 00:00:10 GMT' } })),
    now: () => nowMs,
  });
  assert.deepEqual(await call(client), { ok: false, code: 'rate_limited', retryAfterMs: 10000 });
});

test('parseRetryAfterMs ignores garbage and never goes negative', () => {
  assert.equal(parseRetryAfterMs(undefined, 0), undefined);
  assert.equal(parseRetryAfterMs('soon', 0), undefined);
  assert.equal(parseRetryAfterMs('5 seconds', 0), undefined);
  assert.equal(parseRetryAfterMs('Sun, 20 Dec 2026 00:00:00 GMT', Date.parse('2026-12-21T00:00:00Z')), 0);
});

test('5xx maps to server', async () => {
  for (const status of [500, 502, 503, 599]) {
    const { client } = setup({ fetchImpl: mockFetch(() => new Response('', { status })) });
    assert.deepEqual(await call(client), { ok: false, code: 'server' }, `status ${status}`);
  }
});

test('other non-2xx statuses map to bad_request', async () => {
  const { client } = setup({ fetchImpl: mockFetch(() => new Response('', { status: 404 })) });
  assert.deepEqual(await call(client), { ok: false, code: 'bad_request' });
});

test('fetch rejecting (offline, DNS, CORS) maps to offline_or_cors', async () => {
  const { client } = setup({ fetchImpl: mockFetch(() => Promise.reject(new TypeError('Failed to fetch'))) });
  assert.deepEqual(await call(client), { ok: false, code: 'offline_or_cors' });
});

test('unparseable body and missing message.content map to bad_json', async () => {
  const { client: a } = setup({ fetchImpl: mockFetch(() => new Response('not json', { status: 200 })) });
  assert.deepEqual(await call(a), { ok: false, code: 'bad_json' });

  const { client: b } = setup({ fetchImpl: mockFetch(() => new Response('{"message":{}}', { status: 200 })) });
  assert.deepEqual(await call(b), { ok: false, code: 'bad_json' });
});

test('timeout uses 5 s for the offTopic rhythm and 15 s otherwise, and aborts the request', async () => {
  const f = mockFetch(hang);
  const { client, timers } = setup({ fetchImpl: f });

  const off = call(client, { rhythm: RHYTHM.OFF_TOPIC });
  assert.deepEqual(timers.delays, [5000]);
  timers.fire();
  assert.deepEqual(await off, { ok: false, code: 'timeout' });
  assert.equal(f.calls[0].init.signal.aborted, true);

  const digest = call(client, { rhythm: RHYTHM.DIGEST });
  assert.deepEqual(timers.delays, [5000, 15000]);
  timers.fire();
  assert.deepEqual(await digest, { ok: false, code: 'timeout' });
});

test('timeout also covers a body that never finishes reading', async () => {
  // Like a real Response body, json() rejects with AbortError once the request signal fires
  // (immediately, if it already fired before the body was read).
  const stalled = (init) => ({
    status: 200,
    json: () =>
      new Promise((_, reject) => {
        const abortErr = () => reject(new DOMException('aborted', 'AbortError'));
        if (init.signal.aborted) abortErr();
        else init.signal.addEventListener('abort', abortErr);
      }),
  });
  const { client, timers } = setup({ fetchImpl: mockFetch(stalled) });
  const pending = call(client, { rhythm: RHYTHM.OFF_TOPIC });
  timers.fire();
  assert.deepEqual(await pending, { ok: false, code: 'timeout' });
});

test('caller abort maps to aborted and aborts the request; an already-aborted signal sends nothing', async () => {
  const f = mockFetch(hang);
  const { client } = setup({ fetchImpl: f });
  const ac = new AbortController();
  const pending = call(client, { signal: ac.signal });
  ac.abort();
  assert.deepEqual(await pending, { ok: false, code: 'aborted' });
  assert.equal(f.calls[0].init.signal.aborted, true);

  const g = mockFetch(okResponse);
  const { client: client2 } = setup({ fetchImpl: g });
  const done = new AbortController();
  done.abort();
  assert.deepEqual(await call(client2, { signal: done.signal }), { ok: false, code: 'aborted' });
  assert.equal(g.calls.length, 0);
});

test('timer is cleared after a successful reply and after a failed one', async () => {
  const { client, timers } = setup();
  await call(client);
  assert.equal(timers.cleared.length, 1);
  assert.equal(timers.pendingCount(), 0);

  const { client: failing, timers: t2 } = setup({ fetchImpl: mockFetch(() => new Response('', { status: 500 })) });
  await call(failing);
  assert.equal(t2.cleared.length, 1);
  assert.equal(t2.pendingCount(), 0);
});

test('success returns only { ok, content }', async () => {
  const { client } = setup();
  assert.deepEqual(Object.keys(await call(client)).sort(), ['content', 'ok']);
});

test('the key never appears in returned objects, and nothing is logged', async () => {
  const levels = ['log', 'info', 'warn', 'error', 'debug'];
  const originals = levels.map((m) => console[m]);
  const logged = [];
  for (const m of levels) console[m] = (...args) => logged.push(args);
  try {
    const responders = [
      () => new Response(`{"echo":"${KEY}"}`, { status: 401 }),
      () => new Response(KEY, { status: 429, headers: { 'Retry-After': '3' } }),
      () => new Response(KEY, { status: 500 }),
      () => new Response(KEY, { status: 404 }),
      () => new Response(`not json ${KEY}`, { status: 200 }),
      () => {
        throw new TypeError(`failed to fetch with ${KEY}`);
      },
    ];
    const replies = [];
    for (const respond of responders) {
      const { client } = setup({ fetchImpl: mockFetch(respond) });
      replies.push(await call(client));
    }
    assert.equal(replies.length, responders.length);
    for (const reply of replies) {
      assert.equal(reply.ok, false);
      assert.equal(JSON.stringify(reply).includes(KEY), false, JSON.stringify(reply));
    }
    assert.equal(logged.length, 0);
  } finally {
    levels.forEach((m, i) => {
      console[m] = originals[i];
    });
  }
});

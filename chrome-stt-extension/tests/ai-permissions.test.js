import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAiPermissions, OLLAMA_ORIGIN, PERMISSION_STATES } from '../js/ai-permissions.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const { GRANTED, DENIED, REVOKED, UNAVAILABLE } = PERMISSION_STATES;

// Fake chrome.permissions. `contains` and `request` answer with the given value or throw
// when it is an Error; every call is recorded so the tests can check when a request happens.
function fakePermissions({ contains = true, request = true, onRemoved = true } = {}) {
  const calls = { contains: [], request: [] };
  const listeners = [];
  const answer = (v) => {
    if (v instanceof Error) throw v;
    return Promise.resolve(v);
  };
  const api = {
    calls,
    listeners,
    contains(req) {
      calls.contains.push(req);
      return answer(contains);
    },
    request(req) {
      calls.request.push(req);
      return answer(request);
    },
    onRemoved: onRemoved ? { addListener: (fn) => listeners.push(fn) } : undefined,
  };
  return api;
}

test('the origin is the ollama.com host from ai-client.js, as an optional host pattern', () => {
  assert.equal(OLLAMA_ORIGIN, 'https://ollama.com/*');
});

test('hasOllamaPermission reports granted or denied from permissions.contains', async () => {
  assert.equal(await createAiPermissions(fakePermissions({ contains: true })).hasOllamaPermission(), GRANTED);
  assert.equal(await createAiPermissions(fakePermissions({ contains: false })).hasOllamaPermission(), DENIED);
});

test('hasOllamaPermission checks only the ollama.com origin and never requests', async () => {
  const api = fakePermissions();
  await createAiPermissions(api).hasOllamaPermission();
  assert.deepEqual(api.calls.contains, [{ origins: [OLLAMA_ORIGIN] }]);
  assert.equal(api.calls.request.length, 0);
});

test('requestOllamaPermission reports granted when the user allows, denied when they refuse', async () => {
  assert.equal(await createAiPermissions(fakePermissions({ request: true })).requestOllamaPermission(), GRANTED);
  assert.equal(await createAiPermissions(fakePermissions({ request: false })).requestOllamaPermission(), DENIED);
});

test('requestOllamaPermission asks only for the ollama.com origin', async () => {
  const api = fakePermissions();
  await createAiPermissions(api).requestOllamaPermission();
  assert.deepEqual(api.calls.request, [{ origins: [OLLAMA_ORIGIN] }]);
});

test('the removal listener reports revoked only when the ollama.com origin is removed', () => {
  const api = fakePermissions();
  const seen = [];
  assert.equal(createAiPermissions(api).onOllamaPermissionRemoved((s) => seen.push(s)), true);
  assert.equal(api.listeners.length, 1);

  api.listeners[0]({ origins: ['https://example.com/*'] });
  api.listeners[0]({ permissions: ['storage'] });
  assert.deepEqual(seen, []);

  api.listeners[0]({ origins: [OLLAMA_ORIGIN] });
  assert.deepEqual(seen, [REVOKED]);
});

test('a missing permissions API yields unavailable, never an exception', async () => {
  const ap = createAiPermissions(null);
  assert.equal(await ap.hasOllamaPermission(), UNAVAILABLE);
  assert.equal(await ap.requestOllamaPermission(), UNAVAILABLE);
  assert.equal(ap.onOllamaPermissionRemoved(() => {}), false);
});

test('a throwing permissions API yields unavailable, never an exception', async () => {
  const boom = new Error('boom');
  const ap = createAiPermissions(fakePermissions({ contains: boom, request: boom }));
  assert.equal(await ap.hasOllamaPermission(), UNAVAILABLE);
  assert.equal(await ap.requestOllamaPermission(), UNAVAILABLE);
  assert.equal(createAiPermissions(fakePermissions({ onRemoved: false })).onOllamaPermissionRemoved(() => {}), false);
});

test('importing the module does not request any permission', async () => {
  const api = fakePermissions();
  const saved = globalThis.chrome;
  globalThis.chrome = { permissions: api };
  try {
    await import('../js/ai-permissions.js?load-check');
    assert.equal(api.calls.request.length, 0);
    assert.equal(api.calls.contains.length, 0);
  } finally {
    globalThis.chrome = saved;
  }
});

test('with no adapter argument, the default is read from globalThis.chrome.permissions at call time', async () => {
  const api = fakePermissions({ contains: true });
  const saved = globalThis.chrome;
  globalThis.chrome = { permissions: api };
  try {
    assert.equal(await createAiPermissions().hasOllamaPermission(), GRANTED);
  } finally {
    globalThis.chrome = saved;
  }
});

test('options.js calls requestOllamaPermission exactly once, inside the permission button click handler', () => {
  const src = readFileSync(join(root, 'js', 'options.js'), 'utf8');
  const calls = [...src.matchAll(/requestOllamaPermission\(/g)].map((m) => m.index);
  assert.equal(calls.length, 1, 'only the button handler may request the permission');
  const handler = src.indexOf("permBtn.addEventListener('click'");
  assert.ok(handler >= 0 && calls[0] > handler, 'the request must sit inside the click handler, not at load');
});

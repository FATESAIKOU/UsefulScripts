import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateImport,
  parseImportText,
  maskKey,
  describeMask,
  saveSettings,
  loadSettings,
  clearSettings,
  readAiEnabledGate,
  setAiEnabledGateForFlipPR,
  IMPORT_ERRORS,
  SETTINGS_KEY,
  GATE_KEY,
} from '../js/ai-settings.js';
import { DEFAULT_ALLOWED_MODELS } from '../js/ai-client.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const KEY = 'test-key-not-real-0123456789';
const FAST = 'deepseek-v4.1-flash';
const MAIN = 'deepseek-v4-pro';

const legal = () => ({ provider: 'ollama-cloud', apiKey: KEY, model: { fast: FAST, main: MAIN } });

// In-memory adapter with the same item-style shape options.js builds on chrome.storage.local.
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    async getItem(k) {
      return map.get(k);
    },
    async setItem(k, v) {
      map.set(k, structuredClone(v));
    },
    async removeItem(k) {
      map.delete(k);
    },
  };
}

test('a legal import object is accepted and normalized to the known fields only', () => {
  const r = validateImport(legal());
  assert.equal(r.ok, true);
  assert.deepEqual(r.settings, { provider: 'ollama-cloud', apiKey: KEY, model: { fast: FAST, main: MAIN } });
});

test('the model allowlist is the one exported by ai-client.js', () => {
  for (const id of DEFAULT_ALLOWED_MODELS) {
    const o = legal();
    o.model.main = id;
    assert.equal(validateImport(o).ok, true, id);
  }
});

test('missing top-level or model fields are rejected with missing_field', () => {
  for (const f of ['provider', 'apiKey', 'model']) {
    const o = legal();
    delete o[f];
    assert.deepEqual(validateImport(o), { ok: false, code: IMPORT_ERRORS.MISSING_FIELD }, f);
  }
  const m = legal();
  delete m.model.main;
  assert.deepEqual(validateImport(m), { ok: false, code: IMPORT_ERRORS.MISSING_FIELD });
});

test('a provider other than ollama-cloud is rejected', () => {
  for (const p of ['openai', 'Ollama-Cloud', '', undefined, null]) {
    const o = legal();
    o.provider = p;
    assert.deepEqual(validateImport(o), { ok: false, code: IMPORT_ERRORS.BAD_PROVIDER }, String(p));
  }
});

test('model ids outside the allowlist are rejected, including case, space and prefix variants', () => {
  const variants = [
    'DEEPSEEK-V4-PRO',
    'deepseek-v4-pro ',
    ' deepseek-v4-pro',
    'deepseek-v4-pro-x',
    'deepseek-v4',
    'xdeepseek-v4-pro',
    '',
    42,
    null,
  ];
  for (const v of variants) {
    const o = legal();
    o.model.main = v;
    assert.deepEqual(validateImport(o), { ok: false, code: IMPORT_ERRORS.MODEL_NOT_ALLOWED }, JSON.stringify(v));
    const f = legal();
    f.model.fast = v;
    assert.equal(validateImport(f).ok, false, `fast ${JSON.stringify(v)}`);
  }
});

test('apiKey length: 15 and 257 are rejected, 16 and 256 are accepted', () => {
  const withKey = (k) => ({ ...legal(), apiKey: k });
  assert.deepEqual(validateImport(withKey('a'.repeat(15))), { ok: false, code: IMPORT_ERRORS.KEY_LENGTH });
  assert.deepEqual(validateImport(withKey('a'.repeat(257))), { ok: false, code: IMPORT_ERRORS.KEY_LENGTH });
  assert.equal(validateImport(withKey('a'.repeat(16))).ok, true);
  assert.equal(validateImport(withKey('a'.repeat(256))).ok, true);
});

test('an empty, blank, padded, or non-string apiKey is rejected with bad_key', () => {
  for (const k of ['', '                ', ` ${KEY}`, `${KEY}\n`, 12345678901234567890, null]) {
    assert.deepEqual(validateImport({ ...legal(), apiKey: k }), { ok: false, code: IMPORT_ERRORS.BAD_KEY }, JSON.stringify(k));
  }
});

test('unknown top-level and model fields are rejected, not ignored', () => {
  assert.deepEqual(validateImport({ ...legal(), extra: 1 }), { ok: false, code: IMPORT_ERRORS.UNKNOWN_FIELD });
  const m = legal();
  m.model.temperature = 0.5;
  assert.deepEqual(validateImport(m), { ok: false, code: IMPORT_ERRORS.UNKNOWN_FIELD });
});

test('non-object inputs and non-JSON text are rejected', () => {
  for (const v of [null, undefined, 'text', 1, true, [legal()]]) {
    assert.deepEqual(validateImport(v), { ok: false, code: IMPORT_ERRORS.NOT_OBJECT }, String(v));
  }
  assert.deepEqual(parseImportText('{not json'), { ok: false, code: IMPORT_ERRORS.NOT_JSON });
  assert.deepEqual(parseImportText(''), { ok: false, code: IMPORT_ERRORS.NOT_JSON });
  const parsed = parseImportText(JSON.stringify(legal()));
  assert.equal(parsed.ok, true);
  assert.equal(validateImport(parsed.value).ok, true);
});

test('no rejection result contains the key, whatever the failure', () => {
  const cases = [
    { ...legal(), provider: 'x' },
    { ...legal(), apiKey: KEY.slice(0, 10) },
    { ...legal(), apiKey: ` ${KEY}` },
    { ...legal(), extra: KEY },
    { ...legal(), model: { fast: FAST, main: `${MAIN}-${KEY}` } },
    { ...legal(), apiKey: `${KEY}${'x'.repeat(300)}` },
  ];
  for (const c of cases) {
    const r = validateImport(c);
    assert.equal(r.ok, false);
    assert.equal(JSON.stringify(r).includes(KEY), false);
    assert.deepEqual(Object.keys(r).sort(), ['code', 'ok']);
  }
});

test('maskKey returns only the length and the last four characters', () => {
  const m = maskKey(KEY);
  assert.deepEqual(Object.keys(m).sort(), ['last4', 'length']);
  assert.equal(m.length, KEY.length);
  assert.equal(m.last4, '6789');
  assert.equal(JSON.stringify(m).includes(KEY.slice(0, -4)), false);
  assert.deepEqual(maskKey(undefined), { length: 0, last4: '' });
});

test('describeMask renders the masked status line', () => {
  assert.equal(describeMask({ length: 64, last4: 'abcd' }), '設定済み（長さ: 64 / 末尾: ****abcd）');
});

test('save, load and one-click clear remove both the key and the settings', async () => {
  const storage = memoryStorage();
  const saved = await saveSettings(storage, legal());
  assert.deepEqual(saved, { ok: true, mask: { length: KEY.length, last4: '6789' } });
  assert.equal(JSON.stringify(saved).includes(KEY), false);
  assert.deepEqual(await loadSettings(storage), legal());

  await clearSettings(storage);
  assert.equal(storage.map.size, 0);
  assert.equal(await loadSettings(storage), null);
});

test('saveSettings refuses an invalid object and writes nothing', async () => {
  const storage = memoryStorage();
  const r = await saveSettings(storage, { ...legal(), model: { fast: FAST, main: 'deepseek-v4-pro-x' } });
  assert.deepEqual(r, { ok: false, code: IMPORT_ERRORS.MODEL_NOT_ALLOWED });
  assert.equal(storage.map.size, 0);
});

test('loadSettings returns null for a stored value that no longer validates', async () => {
  const storage = memoryStorage({ [SETTINGS_KEY]: { ...legal(), apiKey: 'short' } });
  assert.equal(await loadSettings(storage), null);
});

test('the gate defaults to false and reads false for anything but a stored true', async () => {
  assert.equal(await readAiEnabledGate(memoryStorage()), false);
  assert.equal(await readAiEnabledGate(memoryStorage({ [GATE_KEY]: 'true' })), false);
  assert.equal(await readAiEnabledGate(memoryStorage({ [GATE_KEY]: 1 })), false);
  assert.equal(await readAiEnabledGate(memoryStorage({ [GATE_KEY]: true })), true);
});

test('the gate writer accepts only a boolean', async () => {
  const storage = memoryStorage();
  await assert.rejects(setAiEnabledGateForFlipPR(storage, 'true'), TypeError);
  assert.equal(storage.map.has(GATE_KEY), false);
  await setAiEnabledGateForFlipPR(storage, true);
  assert.equal(await readAiEnabledGate(storage), true);
});

test('options.js stays a read-only UI: no logging, no network, no gate flip; permissions only via js/ai-permissions.js', () => {
  const src = readFileSync(join(root, 'js', 'options.js'), 'utf8');
  assert.doesNotMatch(src, /console\.log/);
  assert.doesNotMatch(src, /\bfetch\(/);
  assert.doesNotMatch(src, /setAiEnabledGateForFlipPR/, 'the UI must not reference the gate writer');
  assert.doesNotMatch(src, /chrome\??\.permissions/, 'options.js must not reference chrome.permissions directly');
  assert.match(src, /from '\.\/ai-permissions\.js'/, 'permission access must go through js/ai-permissions.js');
  assert.doesNotMatch(src, /https?:\/\//);
});

test('ai-settings.js does not log, fetch, or touch chrome directly', () => {
  const src = readFileSync(join(root, 'js', 'ai-settings.js'), 'utf8');
  assert.doesNotMatch(src, /console\./);
  assert.doesNotMatch(src, /\bfetch\(/);
  assert.doesNotMatch(src, /\bchrome\./);
});

test('options.html has no inline script, loads only js/options.js, and has no remote URL', () => {
  const html = readFileSync(join(root, 'options.html'), 'utf8');
  const srcs = [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(srcs, ['js/options.js']);
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/, 'no inline scripts');
  assert.doesNotMatch(html, /https?:\/\//);
  assert.match(html, /type="file"[^>]*accept="application\/json"|accept="application\/json"[^>]*type="file"/);
});

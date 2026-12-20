import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { degradeMessageOf, DEGRADE_ACTIONS } from '../js/degrade.js';
import { CLIENT_ERRORS } from '../js/ai-client.js';
import { ERROR_CODES } from '../js/ai-prompt.js';
import { LOCK_REASON } from '../js/ai-view.js';
import { PERMISSION_STATES } from '../js/ai-permissions.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Flags for an AI that is allowed to run: gate open, settings present, permission granted.
const OPEN = { gate: true, hasSettings: true, permission: PERMISSION_STATES.GRANTED };
const OPEN_SETTINGS = DEGRADE_ACTIONS.OPEN_SETTINGS;

test('the open-settings action is labelled 設定を開く', () => {
  assert.deepEqual(OPEN_SETTINGS, { kind: 'open-settings', label: '設定を開く' });
});

// --- lock states (the reason the AI cannot start at all) -------------------------------

test('gate closed: the gate reason, no action (the switch stays locked)', () => {
  assert.deepEqual(degradeMessageOf(null, { ...OPEN, gate: false }), { text: LOCK_REASON.GATE, action: null });
});

test('no API key set: the key reason, with 設定を開く', () => {
  assert.deepEqual(degradeMessageOf(null, { ...OPEN, hasSettings: false }), {
    text: LOCK_REASON.NO_SETTINGS,
    action: OPEN_SETTINGS,
  });
});

test('permission not granted (未授権): the permission reason, with 設定を開く', () => {
  for (const permission of [PERMISSION_STATES.DENIED, PERMISSION_STATES.REVOKED, PERMISSION_STATES.UNAVAILABLE]) {
    assert.deepEqual(degradeMessageOf(null, { ...OPEN, permission }), {
      text: LOCK_REASON.NO_PERMISSION,
      action: OPEN_SETTINGS,
    });
  }
});

test('when several locks apply, the gate reason comes first', () => {
  assert.equal(degradeMessageOf(null, {}).text, LOCK_REASON.GATE);
});

// --- one assertion per error code -------------------------------------------------------

test('gate_closed code: the gate reason, no action', () => {
  assert.deepEqual(degradeMessageOf(CLIENT_ERRORS.GATE_CLOSED, OPEN), { text: LOCK_REASON.GATE, action: null });
});

test('model_not_allowed (モデルが許可リストにない): names the list and offers 設定を開く', () => {
  const d = degradeMessageOf(CLIENT_ERRORS.MODEL_NOT_ALLOWED, OPEN);
  assert.match(d.text, /許可リストにありません/);
  assert.deepEqual(d.action, OPEN_SETTINGS);
});

test('bad_request: says the request was refused and that recording continues, no action', () => {
  const d = degradeMessageOf(CLIENT_ERRORS.BAD_REQUEST, OPEN);
  assert.match(d.text, /拒否/);
  assert.match(d.text, /録音と字幕は続いています/);
  assert.equal(d.action, null);
});

test('auth (401/403): names the codes and offers 設定を開く', () => {
  const d = degradeMessageOf(CLIENT_ERRORS.AUTH, OPEN);
  assert.match(d.text, /401\/403/);
  assert.deepEqual(d.action, OPEN_SETTINGS);
});

test('rate_limited with Retry-After: says to wait and gives the seconds, rounded up', () => {
  const d = degradeMessageOf(CLIENT_ERRORS.RATE_LIMITED, { ...OPEN, retryAfterMs: 30_000 });
  assert.match(d.text, /しばらく待って再試行/);
  assert.match(d.text, /約 30 秒/);
  assert.equal(degradeMessageOf(CLIENT_ERRORS.RATE_LIMITED, { ...OPEN, retryAfterMs: 1_200 }).text.includes('約 2 秒'), true);
  assert.equal(d.action, null);
});

test('rate_limited without Retry-After (or with a non-positive one): no seconds are shown', () => {
  for (const retryAfterMs of [undefined, null, 0, -5, Number.NaN]) {
    const d = degradeMessageOf(CLIENT_ERRORS.RATE_LIMITED, { ...OPEN, retryAfterMs });
    assert.match(d.text, /しばらく待って再試行/);
    assert.doesNotMatch(d.text, /約/);
  }
});

test('server (5xx): a temporary server error, wait and retry, recording continues', () => {
  const d = degradeMessageOf(CLIENT_ERRORS.SERVER, OPEN);
  assert.match(d.text, /サーバーの一時エラー/);
  assert.match(d.text, /録音と字幕は続いています/);
  assert.equal(d.action, null);
});

test('timeout: says the reply timed out, no action', () => {
  const d = degradeMessageOf(CLIENT_ERRORS.TIMEOUT, OPEN);
  assert.match(d.text, /タイムアウト/);
  assert.equal(d.action, null);
});

test('offline_or_cors: names both offline and CORS, asks to check the connection', () => {
  const d = degradeMessageOf(CLIENT_ERRORS.OFFLINE_OR_CORS, OPEN);
  assert.match(d.text, /オフライン/);
  assert.match(d.text, /CORS/);
  assert.match(d.text, /接続を確認/);
  assert.equal(d.action, null);
});

test('bad_json (reply could not be read): the result is discarded, recording continues', () => {
  const d = degradeMessageOf(ERROR_CODES.BAD_JSON, OPEN);
  assert.match(d.text, /読み取れませんでした/);
  assert.match(d.text, /破棄/);
  assert.equal(d.action, null);
});

test('aborted is our own stop, never shown: null', () => {
  assert.equal(degradeMessageOf(CLIENT_ERRORS.ABORTED, OPEN), null);
});

test('an unknown error code still gets a generic, safe hint', () => {
  const d = degradeMessageOf('something_new', OPEN);
  assert.match(d.text, /AI 支援でエラーが発生しました/);
  assert.equal(d.action, null);
});

test('no error and no lock: nothing to show (null)', () => {
  assert.equal(degradeMessageOf(null, OPEN), null);
  assert.equal(degradeMessageOf(undefined, OPEN), null);
  assert.equal(degradeMessageOf('', OPEN), null);
});

// --- what the hints must never contain ---------------------------------------------------

test('no hint contains a key, a header, a URL, or an upstream body', () => {
  const codes = [...Object.values(CLIENT_ERRORS), ERROR_CODES.BAD_JSON, 'unknown'];
  for (const code of codes) {
    for (const flags of [OPEN, { ...OPEN, gate: false }, { ...OPEN, hasSettings: false }, { ...OPEN, retryAfterMs: 5000 }]) {
      const d = degradeMessageOf(code, flags);
      if (d === null) continue;
      assert.doesNotMatch(d.text, /https?:|Bearer|api[_-]?key|test-key|authorization/i, `${code}: ${d.text}`);
    }
  }
});

test('the hint module imports no recording, caption or export code, so AI failures cannot reach them', () => {
  const src = readFileSync(join(root, 'js/degrade.js'), 'utf8');
  const imports = [...src.matchAll(/from '(\.\/[^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ['./ai-client.js', './ai-prompt.js', './ai-view.js']);
  for (const forbidden of ['state.js', 'captions.js', 'capture.js', 'recognition.js', 'restart.js', 'clock.js', 'transcript.js']) {
    assert.ok(!imports.some((i) => i.endsWith(forbidden)), forbidden);
  }
});

test('a lock beats an error code: gate closed + auth still shows the gate reason', () => {
  assert.deepEqual(degradeMessageOf(CLIENT_ERRORS.AUTH, { ...OPEN, gate: false }), { text: LOCK_REASON.GATE, action: null });
});

test('a lock beats an error code: no permission + rate_limited shows the permission reason', () => {
  assert.deepEqual(
    degradeMessageOf(CLIENT_ERRORS.RATE_LIMITED, { ...OPEN, permission: PERMISSION_STATES.DENIED, retryAfterMs: 5000 }),
    { text: LOCK_REASON.NO_PERMISSION, action: OPEN_SETTINGS },
  );
});

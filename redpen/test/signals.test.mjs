// 訊號、取消與未帶回的則數。用假 Chrome（test/fake-chrome.mjs），不拿瀏覽器鎖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const fake = fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');

function fakeChrome(dir) {
  const wrapper = path.join(dir, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  return wrapper;
}
function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-signals-'));
  const file = path.join(dir, 'a.png');
  writeFileSync(file, png);
  const env = { ...process.env, CHROME: fakeChrome(dir), REDPEN_STATE_DIR: path.join(dir, 'state') };
  return { dir, file, env };
}
function start(args, env) {
  const child = spawn(process.execPath, [redpen, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const state = { child, stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', chunk => { state.stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { state.stderr += chunk; });
  return state;
}
// 等 stderr 出現某段字；行程先結束就失敗。只靠事件，不靠固定秒數。
async function waitFor(state, text) {
  while (!state.stderr.includes(text)) {
    if (state.child.exitCode !== null || state.child.signalCode !== null) assert.fail(`exited early: ${state.stderr}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
// 等行程結束；超過期限就失敗（失敗才會用到期限，成功時不等）。
async function exitWithin(child, ms = 15000) {
  // 已經結束（事件可能在送訊號之後、掛監聽之前就發過了）：直接用行程的結束碼，不等事件
  if (child.exitCode !== null || child.signalCode !== null) return { code: child.exitCode, signal: child.signalCode };
  let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`還沒結束（${ms} ms）`)), ms); });
  try {
    const [code, signal] = await Promise.race([once(child, 'exit'), deadline]);
    return { code, signal };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}
async function session(state) {
  const url = new URL(state.stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[A-Za-z0-9_-]+/)[0]);
  const res = await fetch(`${url.origin}/api/session`, { method: 'POST', headers: { origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ code: new URLSearchParams(url.hash.slice(1)).get('c') }) });
  return { base: url.origin, token: (await res.json()).token };
}
async function api(base, token, route, { method = 'GET', body, raw } = {}) {
  const headers = { origin: base, 'x-redpen-token': token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + route, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  return { status: res.status, text: await res.text() };
}

test('C-5 SIGHUP 也以 2 結束，並清掉 --out 裡 redpen 寫的檔', async () => {
  const { dir, file, env } = sandbox();
  const out = path.join(dir, 'out');
  mkdirSync(out, { mode: 0o700 });
  const state = start(['--no-open', '--out', out, file], env);
  try {
    await waitFor(state, '#c=');
    state.child.kill('SIGHUP');
    const { code, signal } = await exitWithin(state.child);
    assert.equal(signal, null, state.stderr);
    assert.equal(code, 2, state.stderr);
    assert.equal(state.stdout, '');
    assert.deepEqual(readdirSync(out), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-43 「不送了」（cancel）→ 指令結束、碼 2、stdout 空、沒有 feedback.json', async () => {
  const { dir, file, env } = sandbox();
  const out = path.join(dir, 'out');
  mkdirSync(out, { mode: 0o700 });
  const state = start(['--no-open', '--out', out, file], env);
  try {
    await waitFor(state, '#c=');
    const { base, token } = await session(state);
    const cancel = await api(base, token, '/api/cancel', { method: 'POST', body: {} });
    assert.equal(cancel.status, 204, cancel.text);
    const { code } = await exitWithin(state.child);
    assert.equal(code, 2, state.stderr);
    assert.equal(state.stdout, '');
    assert.equal(existsSync(path.join(out, 'feedback.json')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-5 發布前（停在 pre_publish）收到訊號 → 不再發布、碼 2、沒有 feedback.json', async () => {
  const { dir, file, env } = sandbox();
  const out = path.join(dir, 'out');
  mkdirSync(out, { mode: 0o700 });
  const state = start(['--no-open', '--out', out, file], { ...env, REDPEN_TEST_HOLD: 'pre_publish' });
  try {
    await waitFor(state, '#c=');
    const { base, token } = await session(state);
    const doc = JSON.parse((await api(base, token, '/api/doc')).text);
    const mark = { page: 1, box: null, itemId: null, label: '整頁', comment: '停在發布前', input: 'typed' };
    const saved = await api(base, token, '/api/draft/0', { method: 'PUT', body: { baseRev: doc.files[0].rev, marks: [mark] } });
    assert.equal(saved.status, 200, saved.text);
    const plan = JSON.parse((await api(base, token, '/api/plan', { method: 'POST', body: { revs: [JSON.parse(saved.text).rev] } })).text);
    for (const shot of plan.files[0].shots) {
      const up = await api(base, token, `/api/shot/${plan.planId}/${shot.name}`, { method: 'PUT', raw: png });
      assert.equal(up.status, 204, up.text);
    }
    const pending = api(base, token, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    await waitFor(state, 'redpen: hold pre_publish');
    state.child.kill('SIGINT');
    const { code } = await exitWithin(state.child);
    assert.equal(code, 2, state.stderr);
    assert.equal(state.stdout, '');
    assert.equal(existsSync(path.join(out, 'feedback.json')), false, '發布前被中止，不該有 feedback.json');
    assert.notEqual((await pending).status, 204, '送出不該成功');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-12 內容改過再開 → stderr 報沒送出過的則數', async () => {
  const { dir, file, env } = sandbox();
  const first = start(['--no-open', file], env);
  try {
    await waitFor(first, '#c=');
    const { base, token } = await session(first);
    const doc = JSON.parse((await api(base, token, '/api/doc')).text);
    const mark = { page: 1, box: null, itemId: null, label: '整頁', comment: '舊內容的意見', input: 'typed' };
    const saved = await api(base, token, '/api/draft/0', { method: 'PUT', body: { baseRev: doc.files[0].rev, marks: [mark] } });
    assert.equal(saved.status, 200, saved.text);
    first.child.kill('SIGTERM');
    assert.equal((await exitWithin(first.child)).code, 2, first.stderr);
  } catch (error) { if (first.child.exitCode === null) first.child.kill('SIGKILL'); throw error; }
  // 同一個路徑、不同內容：舊草稿接不回，但要報有幾則沒送出過。
  writeFileSync(file, Buffer.concat([png, Buffer.from('changed')]));
  const second = start(['--no-open', file], env);
  try {
    await waitFor(second, '#c=');
    assert.match(second.stderr, /1 則未送出意見未帶回/, second.stderr);
    second.child.kill('SIGTERM');
    assert.equal((await exitWithin(second.child)).code, 2, second.stderr);
  } finally {
    if (second.child.exitCode === null) second.child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C-5 量完圖、關瀏覽器時收到訊號 → 直接以 2 結束，不開伺服器、不接手草稿', async () => {
  const { dir, file, env } = sandbox();
  const state = start(['--no-open', file], { ...env, FAKE_SIGINT_ON_CLOSE: '1' });
  try {
    const { code } = await exitWithin(state.child);
    assert.equal(code, 2, state.stderr);
    assert.equal(state.stdout, '');
    assert.doesNotMatch(state.stderr, /#c=/, '不該開伺服器');
    assert.equal(existsSync(path.join(dir, 'state')), false, '不該接手（寫）草稿');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-8 收尾中第二次訊號：Chrome 還沒關完，暫存設定檔也刪掉，碼不變', async () => {
  const { dir, file, env } = sandbox();
  const argvFile = path.join(dir, 'argv.json');
  const state = start(['--no-open', file], { ...env, REDPEN_TEST_HOLD: 'teardown', FAKE_SIGINT_KEEP: '1', FAKE_IGNORE_CLOSE: '1', FAKE_ARGV_FILE: argvFile });
  try {
    // 第一次訊號已經讓轉檔中止；停在收尾時再送第二次
    await waitFor(state, 'redpen: hold teardown');
    state.child.kill('SIGINT');
    const { code } = await exitWithin(state.child);
    assert.equal(code, 2, state.stderr);
    const argv = JSON.parse(readFileSync(argvFile, 'utf8'));
    const profile = argv.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
    assert.equal(existsSync(profile), false, 'Chrome 暫存設定檔要刪掉');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-5 送出後 stdout 讀端不讀（寫不完）時，Ctrl-C 要結束：碼 1，並指出 feedback.json', async () => {
  const { dir, file, env } = sandbox();
  const out = path.join(dir, 'out');
  mkdirSync(out, { mode: 0o700 });
  // 這裡不讀 stdout：超過管線緩衝就會卡在寫入
  const child = spawn(process.execPath, [redpen, '--no-open', '--out', out, file], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const state = { child, stderr: '' };
  child.stderr.setEncoding('utf8').on('data', chunk => { state.stderr += chunk; });
  try {
    await waitFor(state, '#c=');
    const { base, token } = await session(state);
    // 每則接近 2000 字上限（含編號），40 則讓 JSON 超過管線緩衝
    const marks = Array.from({ length: 40 }, (_, i) => ({ page: 1, box: null, itemId: null, label: '整頁', comment: `${'字'.repeat(1990)}${i}`, input: 'typed' }));
    const doc = JSON.parse((await api(base, token, '/api/doc')).text);
    const saved = await api(base, token, '/api/draft/0', { method: 'PUT', body: { baseRev: doc.files[0].rev, marks } });
    assert.equal(saved.status, 200, saved.text);
    const plan = JSON.parse((await api(base, token, '/api/plan', { method: 'POST', body: { revs: [JSON.parse(saved.text).rev] } })).text);
    for (const shot of plan.files[0].shots) {
      const up = await api(base, token, `/api/shot/${plan.planId}/${shot.name}`, { method: 'PUT', raw: png });
      assert.equal(up.status, 204, up.text);
    }
    const submit = await api(base, token, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    assert.equal(submit.status, 204, submit.text);
    // 等發布（feedback.json 出現）且寫不完的 stdout 已經卡住
    const feedback = path.join(out, 'feedback.json');
    while (!existsSync(feedback) || statSync(feedback).size < 100000) await new Promise(resolve => setTimeout(resolve, 20));
    child.kill('SIGINT');
    const { code } = await exitWithin(child);
    assert.equal(code, 1, state.stderr);
    assert.match(state.stderr, /stdout 寫不完，結果在 .*feedback\.json/);
    JSON.parse(readFileSync(feedback, 'utf8'));
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

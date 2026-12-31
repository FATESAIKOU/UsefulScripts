// #103：草稿資料夾的訊息、存草稿的重複訊息、兩下 Ctrl-C 的結束碼。用假 Chrome（test/fake-chrome.mjs），不拿瀏覽器鎖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const fake = fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
const isRoot = process.getuid?.() === 0;
const skip = isRoot ? '以 root 執行時權限擋不住' : false;

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-103-'));
  const file = path.join(dir, 'a.png');
  writeFileSync(file, png);
  const wrapper = path.join(dir, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  return { dir, file, env: { ...process.env, CHROME: wrapper } };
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
// 草稿的最底層資料夾：<狀態資料夾>/<hash>/<sha>。
function draftDirOf(stateDir) {
  const parent = path.join(stateDir, readdirSync(stateDir)[0]);
  return path.join(parent, readdirSync(parent)[0]);
}
const mark = comment => ({ page: 1, box: null, itemId: null, label: '整頁', comment, input: 'typed' });

test('#103 (1) 放草稿的地方一開始就不能寫 → 1，訊息講明是哪個資料夾，不只印系統錯誤', { skip }, () => {
  const { dir, file, env } = sandbox();
  const locked = path.join(dir, 'locked');
  mkdirSync(locked, { mode: 0o700 });
  const stateDir = path.join(locked, 'state');
  chmodSync(locked, 0o500);
  try {
    const result = spawnSync(process.execPath, [redpen, '--no-open', file], { env: { ...env, REDPEN_STATE_DIR: stateDir }, encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.includes(`redpen: 放草稿的地方不能寫：${stateDir}（EACCES）`), result.stderr);
  } finally {
    chmodSync(locked, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#103 (2) 自訂 REDPEN_STATE_DIR：存草稿失敗的訊息印實際位置，不說「家目錄」', { skip }, async () => {
  const { dir, file, env } = sandbox();
  const stateDir = path.join(dir, 'my-drafts');
  const state = start(['--no-open', file], { ...env, REDPEN_STATE_DIR: stateDir });
  try {
    await waitFor(state, '#c=');
    const { base, token } = await session(state);
    const doc = JSON.parse((await api(base, token, '/api/doc')).text);
    chmodSync(draftDirOf(stateDir), 0o500);
    const saved = await api(base, token, '/api/draft/0', { method: 'PUT', body: { baseRev: doc.files[0].rev, marks: [mark('寫不進去')] } });
    assert.equal(saved.status, 500);
    assert.ok(state.stderr.includes(`存草稿失敗：沒有寫入草稿的權限（草稿放在 ${stateDir}）`), state.stderr);
    assert.doesNotMatch(state.stderr, /家目錄/);
  } finally {
    chmodSync(draftDirOf(stateDir), 0o700);
    state.child.kill('SIGKILL');
    await exitWithin(state.child);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#103 (3) 存草稿連續失敗：同一原因只印一次；恢復後再失敗會再印一次', { skip }, async () => {
  const { dir, file, env } = sandbox();
  const stateDir = path.join(dir, 'drafts');
  const state = start(['--no-open', file], { ...env, REDPEN_STATE_DIR: stateDir });
  const count = () => state.stderr.split('存草稿失敗').length - 1;
  let sha;
  try {
    await waitFor(state, '#c=');
    sha = draftDirOf(stateDir);
    const { base, token } = await session(state);
    const doc = JSON.parse((await api(base, token, '/api/doc')).text);
    let rev = doc.files[0].rev;
    chmodSync(sha, 0o500);
    for (let i = 0; i < 3; i++) assert.equal((await api(base, token, '/api/draft/0', { method: 'PUT', body: { baseRev: rev, marks: [mark(`重試 ${i}`)] } })).status, 500);
    assert.equal(count(), 1, state.stderr);
    chmodSync(sha, 0o700);
    const ok = await api(base, token, '/api/draft/0', { method: 'PUT', body: { baseRev: rev, marks: [mark('恢復')] } });
    assert.equal(ok.status, 200, ok.text);
    rev = JSON.parse(ok.text).rev;
    chmodSync(sha, 0o500);
    assert.equal((await api(base, token, '/api/draft/0', { method: 'PUT', body: { baseRev: rev, marks: [mark('又壞了')] } })).status, 500);
    assert.equal(count(), 2, state.stderr);
  } finally {
    if (sha) chmodSync(sha, 0o700);
    state.child.kill('SIGKILL');
    await exitWithin(state.child);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#103 (4) C-5 頁面開著時兩下 Ctrl-C 隔 5 毫秒 → 碼 2，不被訊號直接結束（12 次）', async () => {
  const { dir, file, env } = sandbox();
  try {
    for (let i = 0; i < 12; i++) {
      const state = start(['--no-open', '--out', path.join(dir, `out${i}`), file], env);
      await waitFor(state, '#c=');
      await session(state);
      state.child.kill('SIGINT');
      await new Promise(resolve => setTimeout(resolve, 5));
      state.child.kill('SIGINT');
      const { code, signal } = await exitWithin(state.child);
      assert.deepEqual({ code, signal }, { code: 2, signal: null }, `第 ${i + 1} 次：${state.stderr}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 讀端先關掉 stderr：寫 stderr 會得到 EPIPE，不能因此改掉結束碼。
test('#103 (5) stderr 讀端關掉後 Ctrl-C 取消 → 碼 2', async () => {
  const { dir, file, env } = sandbox();
  const state = start(['--no-open', '--out', path.join(dir, 'out'), file], env);
  try {
    await waitFor(state, '#c=');
    await session(state);
    state.child.stderr.destroy();
    state.child.kill('SIGINT');
    const { code, signal } = await exitWithin(state.child);
    assert.deepEqual({ code, signal }, { code: 2, signal: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#103 (6) stderr 讀端關掉後送出成功 → 碼 0，stdout 與 feedback.json 相同', async () => {
  const { dir, file, env } = sandbox();
  const out = path.join(dir, 'out');
  const state = start(['--no-open', '--out', out, file], env);
  try {
    await waitFor(state, '#c=');
    const { base, token } = await session(state);
    const doc = JSON.parse((await api(base, token, '/api/doc')).text);
    const saved = await api(base, token, '/api/draft/0', { method: 'PUT', body: { baseRev: doc.files[0].rev, marks: [mark('送出')] } });
    assert.equal(saved.status, 200, saved.text);
    const plan = JSON.parse((await api(base, token, '/api/plan', { method: 'POST', body: { revs: [JSON.parse(saved.text).rev] } })).text);
    for (const shot of plan.files[0].shots) {
      const up = await api(base, token, `/api/shot/${plan.planId}/${shot.name}`, { method: 'PUT', raw: png });
      assert.equal(up.status, 204, up.text);
    }
    state.child.stderr.destroy();
    const sent = await api(base, token, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    assert.equal(sent.status, 204, sent.text);
    const { code, signal } = await exitWithin(state.child);
    assert.deepEqual({ code, signal }, { code: 0, signal: null });
    assert.equal(state.stdout, readFileSync(path.join(out, 'feedback.json'), 'utf8'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

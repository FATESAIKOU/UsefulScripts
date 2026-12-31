// 整條指令的流程：圈、存、計畫、上傳、送出、發布。會開瀏覽器，請用 flock 一次一個跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function start(args, env) {
  const child = spawn(process.execPath, [redpen, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const state = { child, stdout: '', stderr: '', url: undefined };
  child.stdout.setEncoding('utf8').on('data', chunk => { state.stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { state.stderr += chunk; });
  state.ready = (async () => {
    while (!(state.url = state.stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[A-Za-z0-9_-]+/)?.[0])) {
      if (child.exitCode !== null) assert.fail(`exited early: ${state.stderr}`);
      await sleep(30);
    }
    const url = new URL(state.url);
    const res = await fetch(`${url.origin}/api/session`, { method: 'POST', headers: { origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ code: new URLSearchParams(url.hash.slice(1)).get('c') }) });
    state.base = url.origin;
    state.token = (await res.json()).token;
    return state;
  })();
  return state;
}
// 回 { status, json }；寫入的請求一律帶 origin 與 token。
async function api(state, route, { method = 'GET', body, raw } = {}) {
  const headers = { origin: state.base, 'x-redpen-token': state.token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(state.base + route, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await res.text();
  return { status: res.status, json: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : undefined, text };
}
// 跑到送出前：存一則、計畫、上傳截圖（1×1 PNG 與計畫尺寸相符）。
async function drawAndPlan(state, comment) {
  const doc = await api(state, '/api/doc');
  const mark = { page: 1, box: null, itemId: null, label: '整頁', comment, input: 'typed' };
  const saved = await api(state, '/api/draft/0', { method: 'PUT', body: { baseRev: doc.json.files[0].rev, marks: [mark] } });
  assert.equal(saved.status, 200, saved.text);
  const plan = await api(state, '/api/plan', { method: 'POST', body: { revs: [saved.json.rev] } });
  assert.equal(plan.status, 200, plan.text);
  for (const shot of plan.json.files[0].shots) {
    const up = await api(state, `/api/shot/${plan.json.planId}/${shot.name}`, { method: 'PUT', raw: png });
    assert.equal(up.status, 204, up.text);
  }
  return plan.json;
}
function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-flow-'));
  const file = path.join(dir, 'a.png');
  writeFileSync(file, png);
  const env = { ...process.env, REDPEN_STATE_DIR: path.join(dir, 'state'), REDPEN_NO_SANDBOX: '1' };
  return { dir, file, env };
}

test('C-9 寫圖或 JSON 失敗 → 500、行程還在、無 feedback.json、草稿在；排除原因後再送成功', async () => {
  const { dir, file, env } = sandbox();
  const out = path.join(dir, 'out');
  mkdirSync(out, { mode: 0o700 });
  const s = start(['--no-open', '--out', out, file], env);
  try {
    await s.ready;
    const plan = await drawAndPlan(s, '會失敗');
    chmodSync(out, 0o500);
    const failed = await api(s, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    chmodSync(out, 0o700);
    assert.equal(failed.status, 500, failed.text);
    assert.equal(s.child.exitCode, null, '500 後行程還在');
    assert.equal(existsSync(path.join(out, 'feedback.json')), false);
    const exited = once(s.child, 'exit');   // 先掛監聽：送件後行程會結束，之後才掛會漏事件
    const retry = await api(s, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    assert.equal(retry.status, 204, retry.text);
    const [code] = await exited;
    assert.equal(code, 0, s.stderr);
    assert.equal(s.stdout, readFileSync(path.join(out, 'feedback.json'), 'utf8'));
  } finally {
    chmodSync(out, 0o700);
    if (s.child.exitCode === null) s.child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C-49 發布後 SIGINT → feedback.json 完整、0；stdout 已寫完', async () => {
  const { dir, file, env } = sandbox();
  const s = start(['--no-open', file], { ...env, REDPEN_TEST_HOLD: 'post_publish' });
  try {
    await s.ready;
    const plan = await drawAndPlan(s, '發布後');
    const submit = await api(s, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    assert.equal(submit.status, 204, submit.text);
    while (!s.stderr.includes('hold post_publish')) await sleep(20);
    // 發布後同一 planId 再送：照樣 204，不重做。
    const again = await api(s, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    assert.equal(again.status, 204, again.text);
    s.child.kill('SIGINT');
    const [code] = await once(s.child, 'exit');
    assert.equal(code, 0, s.stderr);
    const dirLine = s.stderr.split('\n')[0];
    const outDir = dirLine.replace(/^redpen: dir /, '');
    assert.equal(s.stdout, readFileSync(path.join(outDir, 'feedback.json'), 'utf8'));
  } finally {
    if (s.child.exitCode === null) s.child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C-50 stdout 讀端先關掉再送出 → 1、不噴堆疊、feedback.json 完整、stderr 指出路徑', async () => {
  const { dir, file, env } = sandbox();
  const s = start(['--no-open', file], env);
  try {
    await s.ready;
    const plan = await drawAndPlan(s, '讀端關掉');
    s.child.stdout.destroy();
    const exited = once(s.child, 'exit');   // 先掛監聽：送件後行程會結束，之後才掛會漏事件
    const submit = await api(s, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    assert.equal(submit.status, 204, submit.text);
    const [code] = await exited;
    assert.equal(code, 1, s.stderr);
    assert.doesNotMatch(s.stderr, /at .*\(/, '不該噴堆疊');
    assert.match(s.stderr, /feedback\.json/);
    const outDir = s.stderr.split('\n')[0].replace(/^redpen: dir /, '');
    assert.ok(JSON.parse(readFileSync(path.join(outDir, 'feedback.json'), 'utf8')).schema === 1);
  } finally {
    if (s.child.exitCode === null) s.child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C-8 完整：有存活連線時送出，3 秒內以 0 結束', async () => {
  const { dir, file, env } = sandbox();
  const s = start(['--no-open', file], env);
  try {
    await s.ready;
    const plan = await drawAndPlan(s, '收尾');
    const controller = new AbortController();
    const live = await fetch(`${s.base}/api/alive`, { headers: { 'x-redpen-token': s.token }, signal: controller.signal });
    assert.equal(live.status, 200);
    const exited = once(s.child, 'exit');   // 先掛監聽：送件後行程會結束，之後才掛會漏事件
    const submit = await api(s, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    assert.equal(submit.status, 204, submit.text);
    const started = Date.now();
    const [code] = await exited;
    assert.equal(code, 0, s.stderr);
    assert.ok(Date.now() - started < 3000, `exit took ${Date.now() - started} ms`);
    controller.abort();
  } finally {
    if (s.child.exitCode === null) s.child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C-13 第一個還在時第二個開同一檔：拿得到已回 200 的意見；第一個之後的存檔與 plan → 409 taken_over', async () => {
  const { dir, file, env } = sandbox();
  const first = start(['--no-open', file], env);
  let second;
  try {
    await first.ready;
    const doc = await api(first, '/api/doc');
    const mark = { page: 1, box: null, itemId: null, label: '整頁', comment: '第一個的意見', input: 'typed' };
    const saved = await api(first, '/api/draft/0', { method: 'PUT', body: { baseRev: doc.json.files[0].rev, marks: [mark] } });
    assert.equal(saved.status, 200, saved.text);
    second = start(['--no-open', file], env);
    await second.ready;
    const seen = await api(second, '/api/doc');
    assert.equal(seen.json.files[0].marks[0].comment, '第一個的意見');
    const later = await api(first, '/api/draft/0', { method: 'PUT', body: { baseRev: saved.json.rev, marks: [mark] } });
    assert.equal(later.status, 409, later.text);
    assert.equal(later.json.error, 'taken_over');
    const plan = await api(first, '/api/plan', { method: 'POST', body: { revs: [saved.json.rev] } });
    assert.equal(plan.status, 409, plan.text);
    assert.equal(plan.json.error, 'taken_over');
  } finally {
    for (const s of [first, second]) if (s?.child.exitCode === null) s.child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('送出時輸出資料夾不見了 → 500，stderr 印出原因（不印堆疊），畫面看得懂', async () => {
  const { dir, file, env } = sandbox();
  const out = path.join(dir, 'out');
  mkdirSync(out, { mode: 0o700 });
  const s = start(['--no-open', '--out', out, file], env);
  try {
    await s.ready;
    const plan = await drawAndPlan(s, '資料夾會不見');
    rmSync(out, { recursive: true, force: true });
    const failed = await api(s, '/api/submit', { method: 'POST', body: { planId: plan.planId } });
    assert.equal(failed.status, 500, failed.text);
    assert.equal(failed.json.error, 'internal');
    assert.match(failed.json.message, /輸出資料夾不見了/);
    assert.equal(s.child.exitCode, null, '500 後行程還在');
    assert.match(s.stderr, /redpen: 送出失敗：輸出資料夾不見了/);
    assert.doesNotMatch(s.stderr, /\n\s+at /, '不印堆疊');
  } finally {
    if (s.child.exitCode === null) s.child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});

// 狀態資料夾底下 <草稿 hash>/<快照 sha> 的那一層（64 位十六進位）。
function findDraftDir(stateDir) {
  for (const parent of readdirSync(stateDir)) {
    for (const child of readdirSync(path.join(stateDir, parent))) {
      if (/^[a-f0-9]{64}$/.test(child)) return path.join(stateDir, parent, child);
    }
  }
  throw new Error('找不到草稿資料夾');
}

test('草稿存不進去（草稿資料夾不可寫）→ 訊息講草稿，不說輸出資料夾', async () => {
  const { dir, file, env } = sandbox();
  const out = path.join(dir, 'out');
  mkdirSync(out, { mode: 0o700 });
  // 假 Chrome：這條只看草稿的錯誤訊息，不需要真的瀏覽器
  const wrapper = path.join(dir, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url))}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const s = start(['--no-open', '--out', out, file], { ...env, CHROME: wrapper });
  const draftDir = () => findDraftDir(path.join(dir, 'state'));
  try {
    await s.ready;
    const doc = await api(s, '/api/doc');
    chmodSync(draftDir(), 0o500);
    const put = await api(s, '/api/draft/0', { method: 'PUT', body: { baseRev: doc.json.files[0].rev, marks: [{ page: 1, box: null, itemId: null, label: '整頁', comment: '存不進去', input: 'typed' }] } });
    assert.equal(put.status, 500, put.text);
    assert.match(put.json.message, /草稿/);
    assert.doesNotMatch(put.json.message, /輸出資料夾/);
    assert.match(s.stderr, /存草稿失敗：.*草稿/);
    assert.equal(s.child.exitCode, null, '500 後行程還在');
  } finally {
    try { chmodSync(draftDir(), 0o700); } catch {}
    if (s.child.exitCode === null) s.child.kill('SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  }
});

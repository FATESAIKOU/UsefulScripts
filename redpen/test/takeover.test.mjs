// 同一個 HTML 的素材改到頁面變矮再開（C-94）。會開真的無頭 Chrome，請在 flock 內跑（見 brief-common-redpen.md）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function start(args, env) {
  const child = spawn(process.execPath, [redpen, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const state = { child, stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', c => { state.stdout += c; });
  child.stderr.setEncoding('utf8').on('data', c => { state.stderr += c; });
  state.ready = (async () => {
    while (!/#c=/.test(state.stderr)) {
      if (child.exitCode !== null) assert.fail(`exited early: ${state.stderr}`);
      await sleep(20);
    }
    const url = new URL(state.stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[A-Za-z0-9_-]+/)[0]);
    state.base = url.origin;
    const res = await fetch(`${url.origin}/api/session`, { method: 'POST', headers: { origin: url.origin, 'content-type': 'application/json' }, body: JSON.stringify({ code: new URLSearchParams(url.hash.slice(1)).get('c') }) });
    state.token = (await res.json()).token;
    return state;
  })();
  return state;
}
async function api(state, route, { method = 'GET', body } = {}) {
  const headers = { origin: state.base, 'x-redpen-token': state.token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(state.base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

test('C-94 素材改到頁面變矮後再開：意見全部帶回、文字一字不差、PUT 200、stderr 有則數；送出後 warnings 含 marks_moved', async () => {
  const d = mkdtempSync(path.join(tmpdir(), 'redpen-takeover-'));
  try {
    const page = path.join(d, 'page.html');
    const css = path.join(d, 'style.css');
    writeFileSync(page, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><p id="main">內容</p>');
    writeFileSync(css, 'body{height:3000px;margin:0}');
    const env = { ...process.env, REDPEN_NO_SANDBOX: '1', REDPEN_STATE_DIR: path.join(d, 'state') };
    // 第一次：靠近底部的一則意見（頁高 6000 像素，框在 5800 附近）存下來
    const first = start(['--no-open', '--out', path.join(d, 'o1'), page], env);
    await first.ready;
    const doc1 = (await api(first, '/api/doc')).json;
    const saved = await api(first, '/api/draft/0', { method: 'PUT', body: { baseRev: doc1.files[0].rev, marks: [{ page: 1, box: [100, 5800, 200, 150], itemId: null, label: '底部', comment: '靠近底部的字', input: 'typed' }] } });
    assert.equal(saved.status, 200);
    first.child.kill('SIGTERM');
    await once(first.child, 'exit');
    // 素材改掉：頁面變矮（1000 像素），框超出頁面
    writeFileSync(css, 'body{height:500px;margin:0}');
    const second = start(['--no-open', '--out', path.join(d, 'o2'), page], env);
    await second.ready;
    assert.match(second.stderr, /1 則意見超出現在的頁面，已調整/);
    const doc2 = (await api(second, '/api/doc')).json;
    const restored = doc2.files[0].marks[0];
    assert.equal(restored.comment, '靠近底部的字', '意見文字一字不差');
    assert.equal(restored.label, '底部', '名稱不動');
    assert.equal(doc2.files[0].restored, true);
    const put = await api(second, '/api/draft/0', { method: 'PUT', body: { baseRev: doc2.files[0].rev, marks: doc2.files[0].marks } });
    assert.equal(put.status, 200, JSON.stringify(put.json));
    const plan = (await api(second, '/api/plan', { method: 'POST', body: { revs: [put.json.rev] } })).json;
    for (const shot of plan.files[0].shots) {
      const up = await fetch(`${second.base}/api/shot/${plan.planId}/${shot.name}`, { method: 'PUT', headers: { origin: second.base, 'x-redpen-token': second.token }, body: pngOf(shot.width, shot.height) });
      assert.equal(up.status, 204, await up.text());
    }
    const exited = once(second.child, 'exit');   // 先掛監聽：送件後行程會結束，之後才掛會漏事件
    assert.equal((await api(second, '/api/submit', { method: 'POST', body: { planId: plan.planId } })).status, 204);
    const [code] = await exited;
    assert.equal(code, 0, second.stderr);
    const feedback = JSON.parse(second.stdout);
    assert.ok(feedback.files[0].warnings.includes('marks_moved'), JSON.stringify(feedback.files[0].warnings));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('C-94 只接回、沒存檔就結束；素材還原後再開 → 框在原位、沒有該警告', async () => {
  const d = mkdtempSync(path.join(tmpdir(), 'redpen-takeover2-'));
  try {
    const page = path.join(d, 'page.html');
    const css = path.join(d, 'style.css');
    writeFileSync(page, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><p id="main">內容</p>');
    writeFileSync(css, 'body{height:3000px;margin:0}');
    const env = { ...process.env, REDPEN_NO_SANDBOX: '1', REDPEN_STATE_DIR: path.join(d, 'state') };
    const first = start(['--no-open', '--out', path.join(d, 'o1'), page], env);
    await first.ready;
    const doc1 = (await api(first, '/api/doc')).json;
    await api(first, '/api/draft/0', { method: 'PUT', body: { baseRev: doc1.files[0].rev, marks: [{ page: 1, box: [100, 5800, 200, 150], itemId: null, label: '底部', comment: '靠近底部的字', input: 'typed' }] } });
    first.child.kill('SIGTERM');
    await once(first.child, 'exit');
    writeFileSync(css, 'body{height:500px;margin:0}');
    const shrunk = start(['--no-open', '--out', path.join(d, 'o2'), page], env);
    await shrunk.ready;
    shrunk.child.kill('SIGTERM');
    await once(shrunk.child, 'exit');
    writeFileSync(css, 'body{height:3000px;margin:0}');
    const back = start(['--no-open', '--out', path.join(d, 'o3'), page], env);
    await back.ready;
    assert.doesNotMatch(back.stderr, /已調整/);
    const doc3 = (await api(back, '/api/doc')).json;
    assert.deepEqual(doc3.files[0].marks[0].box, [100, 5800, 200, 150], '框在原位');
    back.child.kill('SIGTERM');
    await once(back.child, 'exit');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// 測試用的 PNG（單色，尺寸照計畫）
function pngOf(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'ascii'); const t = Buffer.alloc(4); t.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0); return Buffer.concat([h, data, t]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(width, 0); ih.writeUInt32BE(height, 4); ih[8] = 8; ih[9] = 2;
  const stride = width * 3 + 1; const raw = Buffer.alloc(stride * height, 200);
  for (let y = 0; y < height; y++) raw[y * stride] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// 守護條件：審查者改壞後整組仍綠的那幾條（M7、M8、M10、M11），以及 C-71、C-11（kill -9）。
// 假 Chrome，不開瀏覽器，不需要 flock。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../lib/server.mjs';
import { openDraft, saveDraft, takeoverDraft } from '../lib/store.mjs';
import { PNG, json, request, startRedpen, fakeChrome } from './helpers.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const mark = comment => ({ page: 1, box: null, itemId: null, label: '整頁', comment, input: 'typed' });
const tempDir = t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
// 這個行程的 API 呼叫（帶 token 與 Origin）。
const api = (rp, token) => (method, route, value, headers = {}) => request(rp.port, method, route, {
  body: value === undefined ? undefined : Buffer.isBuffer(value) ? value : json(value),
  headers: { origin: rp.base, 'content-type': 'application/json', 'x-redpen-token': token, ...headers },
});
async function session(rp) {
  const res = await request(rp.port, 'POST', '/api/session', { body: json({ code: rp.code }), headers: { origin: rp.base, 'content-type': 'application/json' } });
  return JSON.parse(res.body).token;
}

test('C-31 回應帶 CSP 與 no-referrer，內容與 DESIGN.md 第 11 節相同', async () => {
  const server = await createServer({ doc: () => ({ files: [] }) });
  try {
    const port = Number(new URL(server.url).port);
    // ui/ 還沒有，改用 401 的回應看標頭；CSP 是每個回應都帶的。
    const res = await request(port, 'GET', '/api/doc');
    assert.equal(res.status, 401);
    const design = readFileSync(fileURLToPath(new URL('../DESIGN.md', import.meta.url)), 'utf8');
    const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    assert.ok(design.includes(csp), 'DESIGN.md 裡要有這條 CSP');
    assert.equal(res.headers['content-security-policy'], csp);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
  } finally { await server.close(); }
});

test('C-6 兩條存活連線斷一條，寬限期不開始倒數；全斷才開始', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let disconnects = 0;
  const server = await createServer({ doc: () => ({ files: [] }), onDisconnect: () => { disconnects++; } }, { graceMs: 1000 });
  const url = new URL(server.url);
  const port = Number(url.port);
  try {
    const token = JSON.parse((await request(port, 'POST', '/api/session', { body: json({ code: new URLSearchParams(url.hash.slice(1)).get('c') }), headers: { origin: url.origin, 'content-type': 'application/json' } })).body).token;
    // 開一條存活連線，等回應標頭送出（伺服器已登記）後回傳 req。
    const openAlive = () => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/alive', headers: { 'x-redpen-token': token } }, res => resolve({ req, res }));
      req.on('error', reject);
      req.end();
    });
    // 客戶端斷線後等它的 socket 真的關掉，再讓出幾個事件迴圈，讓伺服器處理 close。
    const drop = async ({ req }) => {
      const closed = new Promise(resolve => req.once('close', resolve));
      req.destroy();
      await closed;
      for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
    };
    const a = await openAlive();
    const b = await openAlive();
    await drop(a);
    t.mock.timers.tick(1000);
    assert.equal(disconnects, 0, '還有一條連線，不該倒數結束');
    await drop(b);
    t.mock.timers.tick(1000);
    assert.equal(disconnects, 1, '全斷且寬限期過了，才結束');
  } finally { await server.close(); }
});

test('C-11 C-52 重開後草稿的元素指向對應到目前頁面，對不上就清成 null', async t => {
  const dir = tempDir(t);
  const stateDir = path.join(dir, 'state');
  writeFileSync(path.join(dir, 'a.png'), PNG);
  const draft = openDraft(stateDir, realpathSync.native(path.join(dir, 'a.png')), sha(PNG));
  takeoverDraft(draft);
  saveDraft(draft, draft.rev, [{ page: 1, box: [0, 0, 1, 1], itemId: 'gone', label: '位置', comment: '舊意見', input: 'typed' }]);
  const rp = await startRedpen([['a.png', PNG]], { dir, env: { CHROME: await fakeChrome(dir), REDPEN_STATE_DIR: stateDir } });
  t.after(() => rp.close());
  const call = api(rp, await session(rp));
  const doc = JSON.parse((await call('GET', '/api/doc')).body);
  assert.equal(doc.files[0].restored, true);
  assert.equal(doc.files[0].marks[0].comment, '舊意見');
  assert.equal(doc.files[0].marks[0].itemId, null, '頁面沒有這個元素，要清成 null');
});

test('C-13 發布前被別的行程接手 → 409 taken_over，不發布', async t => {
  const dir = tempDir(t);
  const rp = await startRedpen([['a.png', PNG]], { dir, env: { CHROME: await fakeChrome(dir), REDPEN_TEST_HOLD: 'pre_publish' } });
  t.after(() => rp.close());
  const call = api(rp, await session(rp));
  const doc = JSON.parse((await call('GET', '/api/doc')).body);
  await call('PUT', '/api/draft/0', { baseRev: doc.files[0].rev, marks: [mark('要送出的意見')] });
  const plan = JSON.parse((await call('POST', '/api/plan', { revs: [doc.files[0].rev + 1] })).body);
  assert.equal((await call('PUT', `/api/shot/${plan.planId}/${plan.files[0].shots[0].name}`, PNG, { 'content-type': 'image/png' })).status, 204);
  const submitting = call('POST', '/api/submit', { planId: plan.planId });
  await rp.waitFor(/redpen: hold pre_publish/);
  // 另一個行程接手同一份草稿（這裡直接用 store，走同一個草稿資料夾）。
  const other = openDraft(path.join(dir, 'state'), realpathSync.native(rp.inputs[0]), sha(PNG));
  takeoverDraft(other);
  rp.child.stdin.end();
  const res = await submitting;
  assert.equal(res.status, 409);
  assert.equal(JSON.parse(res.body).error, 'taken_over');
  rp.child.kill('SIGTERM');
  assert.equal(await rp.exit, 2);
  assert.equal(existsSync(path.join(dir, 'out', 'feedback.json')), false);
});

test('C-71 23 個檔只有第 1、12、23 個有意見 → 23 筆、其他 screenshots 為空、輸出的 PNG 恰為這三張', async t => {
  const dir = tempDir(t);
  const files = Array.from({ length: 23 }, (_, i) => [`slide-${String(i + 1).padStart(2, '0')}.png`, PNG]);
  const rp = await startRedpen(files, { dir, env: { CHROME: await fakeChrome(dir) } });
  t.after(() => rp.close());
  const call = api(rp, await session(rp));
  const doc = JSON.parse((await call('GET', '/api/doc')).body);
  const marked = [0, 11, 22];
  for (const i of marked) assert.equal((await call('PUT', `/api/draft/${i}`, { baseRev: doc.files[i].rev, marks: [mark(`第 ${i + 1} 張`)] })).status, 200);
  const revs = (JSON.parse((await call('GET', '/api/doc')).body)).files.map(f => f.rev);
  const plan = JSON.parse((await call('POST', '/api/plan', { revs })).body);
  for (const i of marked) {
    for (const shot of plan.files[i].shots) assert.equal((await call('PUT', `/api/shot/${plan.planId}/${shot.name}`, PNG, { 'content-type': 'image/png' })).status, 204);
  }
  assert.equal((await call('POST', '/api/submit', { planId: plan.planId })).status, 204);
  assert.equal(await rp.exit, 0, rp.stderr());
  const result = JSON.parse(rp.stdout());
  assert.equal(result.files.length, 23);
  result.files.forEach((file, i) => {
    if (marked.includes(i)) {
      assert.equal(file.comments.length, 1);
      assert.ok(file.screenshots.length >= 1);
    } else {
      assert.deepEqual(file.screenshots, [], `第 ${i + 1} 個檔不該有截圖`);
      assert.deepEqual(file.comments, []);
    }
  });
  const expected = marked.map(i => result.files[i].screenshots.map(s => s.file)).flat().sort();
  assert.deepEqual(expected, ['f01-p001-01.png', 'f12-p001-01.png', 'f23-p001-01.png']);
  assert.deepEqual(readdirSync(path.join(dir, 'out')).filter(n => n.endsWith('.png')).sort(), expected);
});

test('C-11 PUT 回 200 後 kill -9，再開同一檔（搭配別的檔）→ 那則意見還在', async t => {
  const dir = tempDir(t);
  const chrome = await fakeChrome(dir);
  const files = [['a.png', PNG], ['b.png', PNG]];
  const first = await startRedpen(files, { dir, env: { CHROME: chrome } });
  const call = api(first, await session(first));
  const doc = JSON.parse((await call('GET', '/api/doc')).body);
  assert.equal((await call('PUT', '/api/draft/0', { baseRev: doc.files[0].rev, marks: [mark('kill 前的意見')] })).status, 200);
  first.child.kill('SIGKILL');
  assert.equal(await first.exit, null);
  // kill -9 留下的 .redpen 會讓同一個 --out 被拒（DESIGN 第 4 節，要手動刪）。
  rmSync(path.join(dir, 'out'), { recursive: true, force: true });
  const second = await startRedpen(files, { dir, env: { CHROME: chrome } });
  t.after(() => second.close());
  const again = JSON.parse((await api(second, await session(second))('GET', '/api/doc')).body);
  assert.equal(again.files[0].restored, true);
  assert.equal(again.files[0].marks[0].comment, 'kill 前的意見');
});

test('C-9 寫圖後寫 JSON 失敗 → 500，本次寫的圖清掉、原有的檔不動；排除後再送成功', async t => {
  const dir = tempDir(t);
  const rp = await startRedpen([['a.png', PNG]], { dir, env: { CHROME: await fakeChrome(dir) } });
  t.after(() => rp.close());
  const call = api(rp, await session(rp));
  const doc = JSON.parse((await call('GET', '/api/doc')).body);
  await call('PUT', '/api/draft/0', { baseRev: doc.files[0].rev, marks: [mark('寫 JSON 前失敗')] });
  const plan = JSON.parse((await call('POST', '/api/plan', { revs: [doc.files[0].rev + 1] })).body);
  const out = path.join(dir, 'out');
  // 原有的檔：不是本次寫的，名字跟 JSON 暫存檔一樣，writeOutput 會拒絕。
  writeFileSync(path.join(out, 'feedback.json.tmp'), '原有的');
  assert.equal((await call('PUT', `/api/shot/${plan.planId}/${plan.files[0].shots[0].name}`, PNG, { 'content-type': 'image/png' })).status, 204);
  const failed = await call('POST', '/api/submit', { planId: plan.planId });
  assert.equal(failed.status, 500);
  assert.equal(JSON.parse(failed.body).error, 'internal');
  assert.deepEqual(readdirSync(out).sort(), ['.redpen', 'feedback.json.tmp']);
  assert.equal(readFileSync(path.join(out, 'feedback.json.tmp'), 'utf8'), '原有的');
  rmSync(path.join(out, 'feedback.json.tmp'));
  assert.equal((await call('POST', '/api/submit', { planId: plan.planId })).status, 204);
  assert.equal(await rp.exit, 0, rp.stderr());
});

test('C-69 送出過的意見不進下一次計畫，新增的才進', async t => {
  const dir = tempDir(t);
  const env = { CHROME: await fakeChrome(dir), REDPEN_STATE_DIR: path.join(dir, 'state') };
  const first = await startRedpen([['a.png', PNG]], { dir, env });
  const callFirst = api(first, await session(first));
  const doc = JSON.parse((await callFirst('GET', '/api/doc')).body);
  await callFirst('PUT', '/api/draft/0', { baseRev: doc.files[0].rev, marks: [mark('已送出')] });
  const plan = JSON.parse((await callFirst('POST', '/api/plan', { revs: [doc.files[0].rev + 1] })).body);
  assert.equal((await callFirst('PUT', `/api/shot/${plan.planId}/${plan.files[0].shots[0].name}`, PNG, { 'content-type': 'image/png' })).status, 204);
  assert.equal((await callFirst('POST', '/api/submit', { planId: plan.planId })).status, 204);
  assert.equal(await first.exit, 0, first.stderr());
  // 同一檔再開；發布後的 out 會擋下新的 --out，先移走（測試用，已有 stdout 結果）。
  rmSync(path.join(dir, 'out'), { recursive: true, force: true });
  const second = await startRedpen([['a.png', PNG]], { dir, env });
  t.after(() => second.close());
  const callSecond = api(second, await session(second));
  const reopened = JSON.parse((await callSecond('GET', '/api/doc')).body);
  assert.equal(reopened.files[0].marks[0].sent, true);
  await callSecond('PUT', '/api/draft/0', { baseRev: reopened.files[0].rev, marks: [{ ...reopened.files[0].marks[0] }, mark('新的')] });
  const next = JSON.parse((await callSecond('POST', '/api/plan', { revs: [reopened.files[0].rev + 1] })).body);
  assert.deepEqual(next.files[0].marks.map(m => m.comment), ['新的']);
});

// #99 PPTX 的失敗路徑（C-46、C-153、C-154 的 101 張、C-155）。用假 Chrome（test/fake-chrome.mjs）與假 officecli，不開真瀏覽器、不拿瀏覽器鎖。
// 要拍圖才會碰到的失敗（缺 .slide、邊長）在 pptx-fake.test.mjs，用真的 Chrome。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renderPptx, slideCount } from '../lib/render/pptx.mjs';
import { REDPEN, officecliEnv, runRedpen, sandbox, solidSlides } from './pptx-helpers.mjs';

const CANARY = 'CANARY-FROM-OFFICECLI-OUTPUT';

// 共用的環境：假 Chrome、TMPDIR 指到自己的資料夾、假 officecli 的規格。
function env(box, behavior, extra = {}) {
  return { ...process.env, CHROME: box.chrome, TMPDIR: box.tmp, REDPEN_STATE_DIR: path.join(box.dir, 'state'), REDPEN_NO_SANDBOX: '1', ...officecliEnv(box, behavior), ...extra };
}
function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
}
async function until(check, ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return check();
}
const leftovers = box => readdirSync(box.tmp).filter(name => name.startsWith('redpen-work-'));

// 失敗的共同檢查：結束碼 1、stdout 空、不開埠、不留輸出與工作資料夾、訊息不含工具印的字。
async function expectFailure(behavior, message, { extra = {}, code = 1 } = {}) {
  const box = sandbox();
  try {
    writeFileSync(box.pptx, 'fake pptx bytes');
    const result = await runRedpen(['--no-open', '--out', box.out, box.pptx], env(box, behavior, extra));
    assert.equal(result.code, code, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
    assert.equal(result.stderr.includes('redpen: http'), false, '不開埠');
    assert.equal(result.stderr.includes(CANARY), false, '訊息不含工具的輸出');
    assert.equal(existsSync(box.out), false, '輸出資料夾已清');
    assert.deepEqual(leftovers(box), [], '工作資料夾已刪');
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
}

test('C-46 officecli 指向不存在的路徑 → 1，指出工具名與裝法（brew、npm、REDPEN_OFFICECLI）；輸出與工作資料夾都清掉', async () => {
  await expectFailure({ mode: 'ok', slides: solidSlides(['#c8102e']) }, /找不到 officecli/, { extra: { REDPEN_OFFICECLI: '/nonexistent/officecli' } });
  const box = sandbox();
  try {
    writeFileSync(box.pptx, 'fake pptx bytes');
    const result = await runRedpen(['--no-open', '--out', box.out, box.pptx], env(box, { mode: 'ok', slides: [] }, { REDPEN_OFFICECLI: '/nonexistent/officecli' }));
    assert.match(result.stderr, /brew install officecli/);
    assert.match(result.stderr, /npm install -g @officecli\/officecli/);
    assert.match(result.stderr, /REDPEN_OFFICECLI/);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-153 officecli 結束碼非 0 → 1，指出結束碼（可能有密碼或損壞；可匯出 PDF）', async () => {
  await expectFailure({ mode: 'exit', code: 3 }, /officecli 讀不了這個 PPTX（結束碼 3）（可能有密碼或檔案損壞；也可以匯出成 PDF 再開）/);
});

test('C-153 officecli 被訊號結束 → 1，「被中途結束」', async () => {
  await expectFailure({ mode: 'signal' }, /officecli 被中途結束/);
});

test('C-153 結束碼 0 但沒有輸出 → 1，讀不懂', async () => {
  await expectFailure({ mode: 'silent' }, /officecli 的輸出讀不懂（在 officecli 1\.0\.169 測過）/);
});

test('C-153 沒有投影片（沒有任何 slide-container）→ 1，讀不懂，訊息不含輸出的文字', async () => {
  await expectFailure({ mode: 'raw', html: `<!doctype html><html><body><p>${CANARY}</p></body></html>` }, /讀不懂/);
});

test('C-153 data-slide 跳號（1、3）→ 1，讀不懂', async () => {
  const html = `<html><body><div class="main"><div class="slide-container" data-slide="1"><div class="slide-wrapper"><div class="slide"></div></div></div><div class="slide-container" data-slide="3"><div class="slide-wrapper"><div class="slide"></div></div></div></div></body></html>`;
  await expectFailure({ mode: 'raw', html }, /讀不懂/);
});

test('C-153 輸出超過 70 MiB → 1，「太大、請匯出成 PDF」（先看大小、不讀進記憶體）', async () => {
  await expectFailure({ mode: 'sparse', bytes: 71 * 1024 * 1024 }, /這份簡報太大（轉成網頁超過 70 MiB），請匯出成 PDF 再開/);
});

test('C-154 101 張 → 1，一張都沒拍（在開分頁之前就擋）', async () => {
  await expectFailure({ mode: 'ok', slides: solidSlides(Array.from({ length: 101 }, () => '#123456')) }, /投影片最多 100 張/);
});

test('C-154 101 張：renderPptx 不呼叫瀏覽器（沒有任何 CDP 呼叫）', async () => {
  const box = sandbox();
  const work = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-count-'));
  const calls = [];
  const browser = { send: async method => { calls.push(method); throw new Error('不該呼叫'); }, on: () => () => {} };
  const saved = { REDPEN_OFFICECLI: process.env.REDPEN_OFFICECLI, FAKE_OCLI_SPEC: process.env.FAKE_OCLI_SPEC, FAKE_OCLI_RECORD: process.env.FAKE_OCLI_RECORD };
  Object.assign(process.env, officecliEnv(box, { mode: 'ok', slides: solidSlides(Array.from({ length: 101 }, () => '#123456')) }));
  try {
    await assert.rejects(renderPptx(browser, { data: Buffer.from('x') }, { workDir: work }), /投影片最多 100 張/);
    assert.deepEqual(calls, []);
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(work, { recursive: true, force: true });
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test('C-153 slideCount：1～N 依序才收；0 張、跳號讀不懂；100 張照收', () => {
  const block = n => `<div class="slide-container" data-slide="${n}">`;
  assert.equal(slideCount(block(1) + block(2)), 2);
  assert.equal(slideCount(Array.from({ length: 100 }, (_, i) => block(i + 1)).join('')), 100);
  assert.throws(() => slideCount('<p>none</p>'), /讀不懂/);
  assert.throws(() => slideCount(block(2) + block(1)), /讀不懂/);
  assert.throws(() => slideCount(block(1) + block(1)), /讀不懂/);
  assert.throws(() => slideCount(Array.from({ length: 101 }, (_, i) => block(i + 1)).join('')), /投影片最多 100 張/);
});

test('C-155 officecli 逾時 → 1；整個行程群組（含它的孫行程）收掉', async () => {
  const box = sandbox();
  const pids = path.join(box.dir, 'pids.json');
  try {
    writeFileSync(box.pptx, 'fake pptx bytes');
    const result = await runRedpen(['--no-open', '--out', box.out, box.pptx], env(box, { mode: 'hang', pidFile: pids }, { REDPEN_RENDER_TIMEOUT_MS: '2000' }));
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /轉檔逾時（超過 2 秒）/);
    const { leader, grandchild } = JSON.parse(readFileSync(pids, 'utf8'));
    assert.equal(alive(leader), false, '主行程已收掉');
    assert.equal(alive(grandchild), false, '孫行程已收掉');
    assert.deepEqual(leftovers(box), []);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-155 officecli 執行中收 SIGINT → 2；不留檔（工作資料夾與輸出已刪）；行程群組收掉', async () => {
  const box = sandbox();
  const pids = path.join(box.dir, 'pids.json');
  writeFileSync(box.pptx, 'fake pptx bytes');
  const child = spawn(process.execPath, [REDPEN, '--no-open', '--out', box.out, box.pptx], { env: env(box, { mode: 'hang', pidFile: pids }), stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  try {
    assert.ok(await until(() => existsSync(pids)), `officecli 沒有起來：${stderr}`);
    const exit = new Promise(resolve => child.once('exit', code => resolve(code)));
    child.kill('SIGINT');
    assert.equal(await exit, 2, stderr);
    const { leader, grandchild } = JSON.parse(readFileSync(pids, 'utf8'));
    assert.equal(alive(leader), false, '主行程已收掉');
    assert.equal(alive(grandchild), false, '孫行程已收掉');
    assert.equal(existsSync(box.out), false, '輸出資料夾已清');
    assert.deepEqual(leftovers(box), [], '工作資料夾已刪');
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test('C-46 REDPEN_OFFICECLI 是含路徑分隔的相對路徑 → 照執行指令的資料夾解析（起得來，不是「找不到」）；單純的名字照舊走 PATH', async () => {
  const box = sandbox();
  try {
    writeFileSync(box.pptx, 'fake pptx bytes');
    // 假 officecli 的包裝就叫 officecli、放在 box.dir；redpen 在 box.dir 裡以 ./officecli 起它。silent → 有跑到、沒有輸出 → 讀不懂。
    const relative = await runRedpen(['--no-open', '--out', box.out, box.pptx], env(box, { mode: 'silent' }, { REDPEN_OFFICECLI: './officecli' }), { cwd: box.dir });
    assert.equal(relative.code, 1, relative.stderr);
    assert.match(relative.stderr, /officecli 的輸出讀不懂/);
    assert.doesNotMatch(relative.stderr, /找不到 officecli/);
    // 單純的名字：靠 PATH 找到 box.dir 裡的 officecli。
    rmSync(box.out, { recursive: true, force: true });
    const bare = await runRedpen(['--no-open', '--out', box.out, box.pptx], env(box, { mode: 'silent' }, { REDPEN_OFFICECLI: 'officecli', PATH: `${box.dir}:${process.env.PATH}` })); 
    assert.equal(bare.code, 1, bare.stderr);
    assert.match(bare.stderr, /officecli 的輸出讀不懂/);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

// 1×1 的 PNG（和 pdf-cli 測試同一張）：只開圖片時要用。
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
test('C-46 officecli 不存在時只開圖片不受影響：照常開埠（印出網址）；收到 SIGINT → 2', async () => {
  const box = sandbox();
  const image = path.join(box.dir, 'a.png');
  writeFileSync(image, PNG);
  const child = spawn(process.execPath, [REDPEN, '--no-open', '--out', box.out, image], { env: env(box, { mode: 'ok', slides: [] }, { REDPEN_OFFICECLI: '/nonexistent/officecli' }), stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  try {
    assert.ok(await until(() => /redpen: http/.test(stderr)), `沒有開埠：${stderr}`);
    assert.doesNotMatch(stderr, /找不到 officecli/);
    const exit = new Promise(resolve => child.once('exit', code => resolve(code)));
    child.kill('SIGINT');
    assert.equal(await exit, 2, stderr);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(box.dir, { recursive: true, force: true });
  }
});

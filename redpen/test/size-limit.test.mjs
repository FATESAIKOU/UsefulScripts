// 整份 HTML 的大小上限（DESIGN 第 12、13 節，C-159、C-160）。整份 HTML 以 base64 放進一則 CDP 訊息，超過約 75 MiB 會斷線。
// C-159 的 69 MiB 與 C-161 會開真的無頭 Chrome；其餘不開。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../lib/chrome.mjs';
import { check, render } from '../lib/render/index.mjs';
import { snapshot } from '../lib/store.mjs';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const MiB = 1024 * 1024;
const dirs = [];
const dir = () => { const d = mkdtempSync(path.join(tmpdir(), 'redpen-size-')); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// 小頁加一段註解，補到指定的位元組數（假內容）。
function htmlOfSize(bytes) {
  const head = '<!doctype html><meta charset="utf-8"><p>hi</p><!--';
  const tail = '--><p>end</p>';
  return Buffer.from(head + 'a'.repeat(bytes - head.length - tail.length) + tail);
}

test('C-159 主檔 HTML 69 MiB 開得了：拍出一頁、沒有警告', async () => {
  const root = dir();
  const file = path.join(root, 'page.html');
  writeFileSync(file, htmlOfSize(69 * MiB));
  const browser = await launch();
  try {
    const result = await render(browser, snapshot(file), '.html');
    assert.equal(result.kind, 'html');
    assert.equal(result.pages.length, 1);
    assert.deepEqual(result.warnings, []);
  } finally { await browser.close(); }
});

test('C-159 主檔 HTML 以 70 MiB 為界：正好 70 MiB 過、多 1 位元組就拒絕（不開 Chrome）', () => {
  const MAX = 70 * MiB;
  assert.doesNotThrow(() => check({ data: Buffer.alloc(MAX) }, '.html'));
  assert.doesNotThrow(() => check({ data: Buffer.alloc(MAX) }, '.htm'));
  assert.throws(() => check({ data: Buffer.alloc(MAX + 1) }, '.html'), /檔案太大.*70 MiB.*同資料夾/);
});

test('C-159 主檔 HTML 71 MiB → 1、訊息說檔案太大、上限 70 MiB、建議圖片改成同資料夾；開 Chrome 之前就結束，不建輸出資料夾', () => {
  const root = dir();
  const file = path.join(root, 'big.html');
  writeFileSync(file, htmlOfSize(71 * MiB));
  const out = path.join(root, 'out');
  // CHROME 指向不存在的路徑：若檢查沒擋下，會改在啟動 Chrome 時失敗，訊息就不同
  const env = { ...process.env, REDPEN_STATE_DIR: path.join(root, 'state'), CHROME: path.join(root, 'no-such-chrome') };
  const result = spawnSync(process.execPath, [redpen, '--no-open', '--out', out, file], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /檔案太大/);
  assert.match(result.stderr, /70 MiB/);
  assert.match(result.stderr, /同資料夾/);
  assert.doesNotMatch(result.stderr, /redpen: dir/);
  assert.equal(existsSync(out), false);
});

test('C-160 文字檔轉成的網頁超過 70 MiB → check 拒絕（不開 Chrome）；一般大小照過', () => {
  assert.throws(() => check({ data: Buffer.from('a'.repeat(71 * MiB)) }, '.txt'), /文字檔太大.*70 MiB/);
  assert.throws(() => check({ data: Buffer.from('a'.repeat(71 * MiB)) }, '.md'), /文字檔太大.*70 MiB/);
  assert.doesNotThrow(() => check({ data: Buffer.from('hello\n') }, '.txt'));
});

// 網頁用到的素材超過 70 MiB（C-161）：拍圖時立刻失敗，不等逾時。會開真的無頭 Chrome。
function pageWithAsset(root, assetBytes, { sub = '' } = {}) {
  const folder = path.join(root, 'site');
  mkdirSync(path.join(folder, sub), { recursive: true });
  const rel = path.posix.join(sub, 'big.css');
  writeFileSync(path.join(folder, rel), Buffer.concat([Buffer.from('/*'), Buffer.alloc(assetBytes - 4, 'a'), Buffer.from('*/')]));
  const file = path.join(folder, 'page.html');
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="${rel}"><p>hi</p>`);
  return { folder, file, rel };
}

test('C-161 網頁用到的素材 70 MiB 過、拍得出一頁、沒有警告（真的 Chrome）', async () => {
  const root = dir();
  const { file } = pageWithAsset(root, 70 * MiB);
  const browser = await launch();
  try {
    const result = await render(browser, snapshot(file), '.html');
    assert.equal(result.pages.length, 1);
    assert.deepEqual(result.warnings, []);
  } finally { await browser.close(); }
});

test('C-161 資料夾裡沒有被網頁用到的 71 MiB 大檔 → 照常拍、沒有警告（真的 Chrome）', async () => {
  const root = dir();
  const { folder, file } = pageWithAsset(root, 1024);
  writeFileSync(path.join(folder, 'unused.css'), Buffer.alloc(71 * MiB, 'a'));
  const browser = await launch();
  try {
    const result = await render(browser, snapshot(file), '.html');
    assert.equal(result.pages.length, 1);
    assert.deepEqual(result.warnings, []);
  } finally { await browser.close(); }
});

test('C-161 網頁用到的素材 71 MiB → 拍圖立刻失敗（不等 30 秒逾時）、訊息指出相對路徑與 70 MiB（真的 Chrome）', async () => {
  const root = dir();
  const { file } = pageWithAsset(root, 71 * MiB, { sub: 'sub' });
  const browser = await launch();
  const t0 = Date.now();
  try {
    await assert.rejects(render(browser, snapshot(file), '.html'), /素材太大（sub\/big\.css，超過 70 MiB）/);
    assert.ok(Date.now() - t0 < 20000, `拍圖應立刻失敗，實際 ${Date.now() - t0} ms`);
  } finally { await browser.close(); }
});

test('C-161 CLI：網頁用到的素材 71 MiB → 1、stdout 空、不建輸出資料夾、沒有開埠（stderr 沒有 redpen: http）', () => {
  const root = dir();
  const { file } = pageWithAsset(root, 71 * MiB);
  const out = path.join(root, 'out');
  const env = { ...process.env, REDPEN_STATE_DIR: path.join(root, 'state') };
  const result = spawnSync(process.execPath, [redpen, '--no-open', '--out', out, file], { env, encoding: 'utf8', timeout: 60000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /素材太大（big\.css，超過 70 MiB）/);
  assert.doesNotMatch(result.stderr, /redpen: http/);
  assert.equal(existsSync(out), false);
});

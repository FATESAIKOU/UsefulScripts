// 整份 HTML 的大小上限（DESIGN 第 12、13 節，C-159、C-160）。整份 HTML 以 base64 放進一則 CDP 訊息，超過約 75 MiB 會斷線。
// C-159 的 69 MiB 與 C-161 會開真的無頭 Chrome；其餘不開。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../lib/chrome.mjs';
import { check, render } from '../lib/render/index.mjs';
import { renderPage } from '../lib/render/page.mjs';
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

// 圖片檔（DESIGN 第 8、12 節）：Chrome 把整張圖以 base64 放進一則 CDP 訊息，單則超過約 75 MiB 會斷線（EPIPE）。
// 假內容、合法檔：PNG 用一個私有的 ancillary 區塊補位元組；JPEG 用 COM 區段補位元組。1×1 的圖，只有大小是真的。
const JPEG_1X1 = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
function bigPng(bytes) {
  const head = PNG_1X1.subarray(0, 33), tail = PNG_1X1.subarray(33);   // 簽名 + IHDR 之後的部分
  const len = bytes - head.length - tail.length - 12;                   // 區塊外框（長度、型別、CRC）12 位元組
  const type = Buffer.from('zzPa', 'ascii');
  const data = Buffer.alloc(len, 0x61);
  const length = Buffer.alloc(4); length.writeUInt32BE(len);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([head, length, type, data, crc, tail]);
}
function bigJpeg(bytes) {
  const segments = [JPEG_1X1.subarray(0, 2)];
  let remaining = bytes - JPEG_1X1.length;
  while (remaining > 4) {
    const payload = Math.min(65533, remaining - 4);
    const seg = Buffer.alloc(4 + payload, 0x61);
    seg[0] = 0xff; seg[1] = 0xfe; seg.writeUInt16BE(payload + 2, 2);
    segments.push(seg);
    remaining -= 4 + payload;
  }
  segments.push(Buffer.alloc(Math.max(remaining, 0)), JPEG_1X1.subarray(2));
  return Buffer.concat(segments);
}

test('C-162 圖片檔 70 MiB 過、多 1 位元組就拒絕（PNG、JPEG，不開 Chrome）', () => {
  const MAX = 70 * MiB;
  assert.doesNotThrow(() => check({ data: Buffer.alloc(MAX) }, '.png'));
  assert.doesNotThrow(() => check({ data: Buffer.alloc(MAX) }, '.jpg'));
  assert.throws(() => check({ data: Buffer.alloc(MAX + 1) }, '.png'), /檔案太大.*70 MiB.*改小/);
  assert.throws(() => check({ data: Buffer.alloc(MAX + 1) }, '.jpeg'), /檔案太大.*70 MiB.*改小/);
});

test('C-162 圖片檔 69 MiB（PNG、JPEG）開得了：解碼出 1×1、沒有警告（真的 Chrome）', async () => {
  const browser = await launch();
  try {
    for (const [data, ext] of [[bigPng(69 * MiB), '.png'], [bigJpeg(69 * MiB), '.jpg']]) {
      const result = await render(browser, { path: `big${ext}`, realpath: `big${ext}`, data }, ext);
      assert.equal(result.kind, 'image');
      assert.deepEqual([result.pages[0].width, result.pages[0].height], [1, 1]);
    }
  } finally { await browser.close(); }
});

test('C-162 圖片檔 71 MiB → 1、訊息說檔案太大、上限 70 MiB、請把圖改小；開 Chrome 之前就結束，不建輸出資料夾（PNG、JPEG）', () => {
  for (const [data, name] of [[bigPng(71 * MiB), 'big.png'], [bigJpeg(71 * MiB), 'big.jpg']]) {
    const root = dir();
    const file = path.join(root, name);
    writeFileSync(file, data);
    const out = path.join(root, 'out');
    const env = { ...process.env, REDPEN_STATE_DIR: path.join(root, 'state'), CHROME: path.join(root, 'no-such-chrome') };
    const result = spawnSync(process.execPath, [redpen, '--no-open', '--out', out, file], { env, encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, 1, name);
    assert.equal(result.stdout, '', name);
    assert.match(result.stderr, /檔案太大/, name);
    assert.match(result.stderr, /70 MiB/, name);
    assert.match(result.stderr, /改小/, name);
    assert.doesNotMatch(result.stderr, /redpen: dir/, name);
    assert.equal(existsSync(out), false, name);
  }
});

test('C-162 圖片檔 71 MiB 用 redpen render 也拒絕（同樣的訊息，開 Chrome 之前就結束）', () => {
  const root = dir();
  const file = path.join(root, 'big.png');
  writeFileSync(file, bigPng(71 * MiB));
  const reply = path.join(root, 'reply.json');
  // 回覆要是結構合法的（有一則意見）；檢查在讀回覆的 sha256 之前就拒絕
  const mark = { box: { x: 0, y: 0, w: 1, h: 1 }, label: '1', comment: 'x', input: 'x' };
  writeFileSync(reply, JSON.stringify({ v: 1, count: 1, pages: [{ i: 1, sha256: '0'.repeat(64), width: 1, height: 1, marks: [mark] }] }));
  const out = path.join(root, 'out');
  const env = { ...process.env, REDPEN_STATE_DIR: path.join(root, 'state'), CHROME: path.join(root, 'no-such-chrome') };
  const result = spawnSync(process.execPath, [redpen, 'render', '--marks', reply, '--out', out, file], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /檔案太大.*70 MiB.*改小/);
  assert.doesNotMatch(result.stderr, /redpen: dir/);
  assert.equal(existsSync(out), false);
});

// 文字檔上限用位元組算：日文一個字 3 位元組，字數不到 70 MiB 但位元組超過，也要拒絕。
test('C-160 文字檔上限用位元組算：24Mi 個日文字（約 72 MiB 位元組、字數少於 70 MiB）→ check 拒絕', () => {
  const data = Buffer.from('あ'.repeat(24 * MiB));
  assert.ok(data.length > 70 * MiB);
  assert.throws(() => check({ data }, '.txt'), /文字檔太大.*70 MiB/);
});

// 白名單外的大檔（這裡是 71 MiB 的影片）被網頁引用：不是素材，不算超限，頁面照常拍（真的 Chrome）。
test('C-161 白名單外的 71 MiB 檔被網頁引用 → 照常拍、沒有警告、不報素材太大（真的 Chrome）', async () => {
  const root = dir();
  const folder = path.join(root, 'site');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'clip.mp4'), Buffer.alloc(71 * MiB, 'a'));
  const file = path.join(folder, 'page.html');
  writeFileSync(file, '<!doctype html><meta charset="utf-8"><video src="clip.mp4"></video><p>hi</p>');
  const browser = await launch();
  try {
    const result = await render(browser, snapshot(file), '.html');
    assert.equal(result.pages.length, 1);
    assert.deepEqual(result.warnings, []);
  } finally { await browser.close(); }
});

// 素材超限而頁面 load 不觸發：圖用 loading="lazy"、放在很下面，load 事件不等它；捲動時才請求。仍要立刻失敗（真的 Chrome）。
test('C-161 素材超限而 load 不觸發（lazy 圖，捲動時才請求）→ 拍圖立刻失敗、不等 30 秒逾時（真的 Chrome）', async () => {
  const root = dir();
  const folder = path.join(root, 'site');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'big.png'), Buffer.alloc(71 * MiB, 'a'));
  const file = path.join(folder, 'page.html');
  writeFileSync(file, '<!doctype html><meta charset="utf-8"><div style="height:6000px"></div><img src="big.png" loading="lazy"><p>hi</p>');
  const browser = await launch();
  const t0 = Date.now();
  try {
    await assert.rejects(render(browser, snapshot(file), '.html'), /素材太大（big\.png，超過 70 MiB）/);
    assert.ok(Date.now() - t0 < 20000, `拍圖應立刻失敗，實際 ${Date.now() - t0} ms`);
  } finally { await browser.close(); }
});

// 素材超限而頁面 load 不觸發（假的 browser，不開 Chrome）：素材請求在 load 之前就到，拍圖要立刻失敗，
// 而且第一段 30 秒的計時器要清掉（它還掛著的話，行程會多等 30 秒才結束）。
test('C-161 素材超限而 load 不觸發 → 拍圖立刻失敗，第一段的 30 秒計時器也清掉（假的 browser）', async () => {
  const folder = dir();
  writeFileSync(path.join(folder, 'big.css'), Buffer.alloc(71 * MiB, 0x61));
  const listeners = new Set();
  const emit = event => { for (const listener of [...listeners]) listener(event); };
  const browser = {
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async send(method) {
      if (method === 'Target.createTarget') return { targetId: 't' };
      if (method === 'Target.attachToTarget') return { sessionId: 's' };
      // 導航之後素材就來，但 load 事件永遠不來
      if (method === 'Page.navigate') {
        setImmediate(() => emit({ method: 'Fetch.requestPaused', sessionId: 's', params: {
          requestId: 'r1', resourceType: 'Stylesheet', request: { url: 'http://redpen.invalid/big.css', method: 'GET' } } }));
        return {};
      }
      return {};
    },
  };
  const timers = () => process.getActiveResourcesInfo().filter(name => name === 'Timeout').length;
  const before = timers();
  const t0 = Date.now();
  await assert.rejects(renderPage(browser, { main: { name: 'page.html', bytes: Buffer.from('<p>x</p>'), type: 'text/html' }, folder }), /素材太大（big\.css，超過 70 MiB）/);
  assert.ok(Date.now() - t0 < 5000, `應立刻失敗，實際 ${Date.now() - t0} ms`);
  assert.equal(timers(), before, '第一段的計時器要清掉');
});

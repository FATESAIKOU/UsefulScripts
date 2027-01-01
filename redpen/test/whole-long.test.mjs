// 很長的頁做整頁意見（C-127）：真的圈選送出一次、真的 render 一次，各取樣 PNG。會開真的無頭 Chrome，請在 flock 內跑。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import { openBrowser, openPage } from './browser.mjs';

const entry = process.env.REDPEN_ENTRY || fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const W = 2560, H = 8000;   // 寬 2560（HTML 的實際寬）、高 8000：H > 2·hmax（hmax = 2560）
const RED = [255, 0, 0], BLUE = [0, 0, 255];

// 上半紅、下半藍的 RGB PNG
function tallPng(width, height) {
  const top = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) top.set(RED, 1 + x * 3);
  const bottom = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) bottom.set(BLUE, 1 + x * 3);
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) (y < height / 2 ? top : bottom).copy(raw, y * (1 + width * 3));
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'ascii'); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0); return Buffer.concat([h, data, crc]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(width, 0); ih.writeUInt32BE(height, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

// 讀 8 位元、顏色型別 2（RGB）或 6（RGBA）、非交錯的 PNG；回傳 (x,y) 的 RGB
function decodeRgb(buf) {
  let pos = 8, width = 0, height = 0, colorType = 0, idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('ascii', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); colorType = data[9]; }
    if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  assert.ok(colorType === 2 || colorType === 6, `顏色型別 ${colorType} 不在預期內`);
  const bpp = colorType === 6 ? 4 : 3, stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? out[y * stride + i - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= bpp ? out[(y - 1) * stride + i - bpp] : 0;
      const v = f === 0 ? x : f === 1 ? x + a : f === 2 ? x + b : f === 3 ? x + ((a + b) >> 1) : x + paeth(a, b, c);
      out[y * stride + i] = v & 0xff;
    }
  }
  return { width, height, at: (x, y) => [out[y * stride + x * bpp], out[y * stride + x * bpp + 1], out[y * stride + x * bpp + 2]] };
}

const isRed = ([r, g, b]) => r > 200 && g < 60 && b < 60;
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

// 整頁意見的截圖：寬 min(W,1600)、region [0,0,W,hmax]，頂端那段是紅的（下半部取樣點仍是頂端的顏色）
function assertWholeShot(png, region, label) {
  const img = decodeRgb(png);
  assert.equal(img.width, 1600, `${label}：截圖寬要是 1600（實際 ${img.width}）`);
  assert.deepEqual(region, [0, 0, W, W], `${label}：region 要是頂端 W×hmax`);
  assert.ok(isRed(img.at(800, Math.floor(img.height / 2))), `${label}：截圖的下半部中間要是頂端的紅（實際 ${img.at(800, Math.floor(img.height / 2))}）`);
  assert.ok(isRed(img.at(800, img.height - 1)), `${label}：截圖的最底下一列還是頂端的紅（實際 ${img.at(800, img.height - 1)}）`);
}

const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });
function tempDir() { const d = mkdtempSync(path.join(tmpdir(), 'redpen-whole-long-')); dirs.push(d); return d; }

// 路線一：render（reply 的 marks 是整頁意見）
test('C-127 render：H > 2·hmax 的頁的整頁意見，截圖只有最上面一段（寬 1600、region 頂端、取樣點是紅）', async () => {
  const d = tempDir();
  const image = path.join(d, 'tall.png');
  writeFileSync(image, tallPng(W, H));
  const reply = { v: 1, count: 1, pages: [{ i: 1, sha256: sha256(readFileSync(image)), width: W, height: H, marks: [{ box: null, itemId: null, label: '整頁', comment: '整頁意見', input: 'typed' }] }] };
  const marksFile = path.join(d, 'reply.json');
  writeFileSync(marksFile, JSON.stringify(reply));
  const out = path.join(d, 'out');
  const env = { ...process.env, REDPEN_NO_SANDBOX: '1', REDPEN_STATE_DIR: path.join(d, 'state') };
  const r = spawnSync(process.execPath, [entry, 'render', '--marks', marksFile, '--out', out, image], { env, encoding: 'utf8', timeout: 300000 });
  assert.equal(r.status, 0, `render 要成功：${r.stderr}`);
  const feedback = JSON.parse(readFileSync(path.join(out, 'feedback.json'), 'utf8'));
  const file = feedback.files[0];
  const [comment] = file.comments;
  assert.equal(comment.box_px, null, '整頁意見 box_px 是 null');
  const shot = file.screenshots.find(s => s.file === comment.screenshot);
  assert.ok(shot, '整頁意見要有截圖');
  assertWholeShot(readFileSync(path.join(out, comment.screenshot)), shot.region, 'render');
});

// 路線二：畫面上圈選送出（整頁意見、按送出）：上傳的截圖 blob 取回來取樣
test('C-127 畫面送出：整頁意見的截圖只有最上面一段（寬 1600、region 頂端、取樣點是紅）', async t => {
  const d = tempDir();
  const image = path.join(d, 'tall.png');
  writeFileSync(image, tallPng(W, H));
  const child = spawn(process.execPath, [entry, '--no-open', '--out', path.join(d, 'out'), image], {
    env: { ...process.env, REDPEN_NO_SANDBOX: '1', REDPEN_STATE_DIR: path.join(d, 'state') }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  // 收尾在開瀏覽器之前就掛好：瀏覽器開不起來、中間失敗，子行程都會收掉（不然測試行程不會結束）
  const exited = new Promise(resolve => child.once('close', code => resolve(code)));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); await exited; });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', c => { stderr += c; });
  const url = await new Promise((resolve, reject) => {
    const look = () => { const m = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[^\s]+/); if (m) resolve(m[0]); };
    child.stderr.on('data', look);
    child.once('close', () => reject(new Error(`服務提前結束：${stderr}`)));
  });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await openPage(browser, url);
  try {
    await page.waitFor("document.querySelectorAll('#files button').length > 0 && document.querySelector('#status').textContent === '已存'");
    await page.waitFor("document.querySelector('#canvas').width > 0");
    // 記下上傳的截圖（upload 用 PUT /api/shot/ 送 PNG 的 Blob）
    await page.evaluate(`(() => { window.__shots = []; const f = window.fetch; window.fetch = (u, o) => { if (String(u).includes('/api/shot/') && o && o.body instanceof Blob) window.__shots.push(o.body); return f(u, o); }; })()`);
    await page.evaluate("document.getElementById('whole').click()");
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('整頁意見');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('整頁意見')");
    await page.evaluate("document.getElementById('send').click()");
    await page.waitFor("document.querySelector('#confirm:not([hidden])') !== null");
    await page.evaluate("[...document.querySelectorAll('#confirm:not([hidden]) button')].find(b => b.textContent.trim() === '送出').click()");
    await page.waitFor("document.querySelector('#status').textContent.includes('已送出')", 60000);
    const b64 = await page.evaluate(`new Promise(resolve => { const r = new FileReader(); r.onload = () => resolve(r.result.split(',')[1]); r.readAsDataURL(window.__shots[0]); })`);
    const feedback = JSON.parse(await readFile(path.join(d, 'out', 'feedback.json'), 'utf8'));
    const file = feedback.files[0];
    const [comment] = file.comments;
    assert.equal(comment.box_px, null, '整頁意見 box_px 是 null');
    const shot = file.screenshots.find(s => s.file === comment.screenshot);
    assert.ok(shot, '整頁意見要有截圖');
    assertWholeShot(Buffer.from(b64, 'base64'), shot.region, '畫面送出');
  } finally { await page.close(); }
});

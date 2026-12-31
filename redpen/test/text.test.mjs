// 純文字（C-96）與圖片大小上限（C-98）。C-96 的非 UTF-8 拒收不開 Chrome；BOM 與 C-98 的解碼會開真的無頭 Chrome（請在 flock 內跑）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../lib/chrome.mjs';
import { render } from '../lib/render/index.mjs';
import { snapshot } from '../lib/store.mjs';
import { textPage } from '../lib/render/page.mjs';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const dirs = [];
const dir = () => { const d = mkdtempSync(path.join(tmpdir(), 'redpen-text-')); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// 只有寬 w、高 h 的單色 PNG（C-98 用）；w 很大時也不會佔太多記憶體。
function png(width, height, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'ascii'); const t = Buffer.alloc(4); t.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0); return Buffer.concat([h, data, t]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(width, 0); ih.writeUInt32BE(height, 4); ih[8] = 8; ih[9] = 2;
  const stride = width * 3 + 1; const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) { for (let x = 0; x < width; x++) { raw[y * stride + 1 + x * 3] = r; raw[y * stride + 2 + x * 3] = g; raw[y * stride + 3 + x * 3] = b; } }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---- C-96 ----

test('C-96 .txt／.md 不是合法 UTF-8（含 UTF-16）→ 拒收，訊息說要 UTF-8', () => {
  const utf16 = Buffer.from('第一行\n第二行', 'utf16le');
  const withBom16 = Buffer.concat([Buffer.from([0xff, 0xfe]), utf16]);
  const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]);   // café（Latin-1）
  for (const bytes of [utf16, withBom16, latin1]) {
    assert.throws(() => textPage(bytes), error => error.code === 'not_utf8' && /UTF-8/.test(error.message));
  }
});

test('C-96 帶 BOM 的 UTF-8 照收，BOM 不出現在圖上與 element_text', async () => {
  const d = dir();
  const file = path.join(d, 'bom.txt');
  writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('開頭有 BOM\n第二行', 'utf8')]));
  const browser = await launch();
  try {
    const result = await render(browser, snapshot(file), '.txt');
    const first = result.pages[0].items.find(i => i.id === 'L1');
    assert.equal(first.text, '開頭有 BOM');
    assert.doesNotMatch(JSON.stringify(result.pages[0].items), /\\ufeff|﻿/i);
  } finally { await browser.close(); }
});

test('C-96 整條指令：非 UTF-8 的 .txt → 1、指出哪個檔、不開埠、不留任何檔', async () => {
  const d = dir();
  const file = path.join(d, 'utf16.txt');
  writeFileSync(file, Buffer.from('第一行\n第二行', 'utf16le'));
  const out = path.join(d, 'out');
  const child = spawn(process.execPath, [redpen, '--no-open', '--out', out, file], { env: { ...process.env, REDPEN_NO_SANDBOX: '1', REDPEN_STATE_DIR: path.join(d, 'state'), CHROME: path.join(d, 'no-chrome') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  let stdout = '';
  child.stderr.setEncoding('utf8').on('data', c => { stderr += c; });
  child.stdout.setEncoding('utf8').on('data', c => { stdout += c; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 1, stderr);
  assert.match(stderr, /utf16\.txt/);
  assert.match(stderr, /UTF-8/);
  assert.doesNotMatch(stderr, /redpen: http/);
  assert.equal(stdout, '');
  assert.equal(existsSync(out), false, '不留任何檔');
});

// ---- C-98 ----

test('C-98 圖片寬或高超過 65535 px → 1（不留任何檔）；剛好 65535 照收', async () => {
  const d = dir();
  const browser = await launch();
  try {
    const tooWide = path.join(d, 'wide.png');
    writeFileSync(tooWide, png(65536, 1, [200, 0, 0]));
    await assert.rejects(render(browser, snapshot(tooWide), '.png'), /65535/);
    const exact = path.join(d, 'exact.png');
    writeFileSync(exact, png(65535, 1, [0, 200, 0]));
    const result = await render(browser, snapshot(exact), '.png');
    assert.equal(result.pages[0].width, 65535);
  } finally { await browser.close(); }
});

test('C-98 render 子指令：回覆宣告的寬或高超過 65535 → 1、指出第幾張，不啟動 Chrome', async () => {
  const d = dir();
  const file = path.join(d, 'a.png');
  const data = png(4, 4, [1, 2, 3]);
  writeFileSync(file, data);
  const reply = { v: 1, count: 1, pages: [{ i: 1, sha256: createHash('sha256').update(data).digest('hex'), width: 65536, height: 4, marks: [{ box: [0, 0, 1, 1], itemId: null, label: 'x', comment: 'y', input: 'typed' }] }] };
  const rfile = path.join(d, 'r.json');
  writeFileSync(rfile, JSON.stringify(reply));
  const child = spawn(process.execPath, [redpen, 'render', '--marks', rfile, '--out', path.join(d, 'out'), file], { env: { ...process.env, CHROME: path.join(d, 'no-chrome') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', c => { stderr += c; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 1, stderr);
  assert.match(stderr, /第 1 張的寬或高超過 65535 px/);
  assert.doesNotMatch(stderr, /Chrome/);
});

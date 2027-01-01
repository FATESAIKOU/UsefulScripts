// #99 PPTX 測試共用：假 officecli 的包裝與規格、暫存環境、PNG 解碼與取色。全部假內容；不讀憑證與真資料。
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';

export const REDPEN = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
export const FAKE_OFFICECLI = fileURLToPath(new URL('./pptx-fake-officecli.mjs', import.meta.url));
const FAKE_CHROME = fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url));

// 一個測試用的暫存環境：TMPDIR 指到自己的資料夾（工作資料夾是否刪掉看得到）、假工具的包裝與紀錄檔。
export function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-'));
  const tmp = path.join(dir, 'tmp');
  mkdirSync(tmp, { mode: 0o700 });
  const wrapper = path.join(dir, 'officecli');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_OFFICECLI}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const chrome = path.join(dir, 'chrome');
  writeFileSync(chrome, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CHROME}" "$@"\n`);
  chmodSync(chrome, 0o755);
  const spec = path.join(dir, 'spec.json');
  const record = path.join(dir, 'record.json');
  return { dir, tmp, wrapper, chrome, spec, record, out: path.join(dir, 'out'), pptx: path.join(dir, 'deck.pptx') };
}

// 寫假 officecli 的行為規格，並回傳給 redpen 用的環境變數（指向假工具、紀錄檔、暫存）。
export function officecliEnv(box, behavior = {}) {
  writeFileSync(box.spec, JSON.stringify(behavior));
  return { REDPEN_OFFICECLI: box.wrapper, FAKE_OCLI_SPEC: box.spec, FAKE_OCLI_RECORD: box.record };
}

// 測試用的投影片：n 張、每張有底色與一塊文字；尺寸可給。
export function solidSlides(colors, { w = 1280, h = 720 } = {}) {
  return colors.map((color, i) => ({
    w, h, bg: color, notes: `NOTE-${i + 1}`,
    elements: [{ x: 0, y: 0, w: 40, h: 40, bg: color, text: `S${i + 1}` }],
  }));
}

// 在 node:test 的 spawn 外層用：執行檔在 PATH 上嗎（async，不擋住同行程的假伺服器）。
export function onPath(bin) {
  return new Promise(resolve => {
    execFile('sh', ['-c', `command -v "$1" >/dev/null 2>&1`, 'sh', bin], err => resolve(!err));
  });
}

// 解 8 bit RGB／RGBA、非交錯的 PNG（Chrome 的截圖與測試的純色圖）。回傳寬、高、每像素位元組數、像素。
export function decodePng(buf) {
  let p = 8, w = 0, h = 0, ct = 0, bd = 0, interlace = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; interlace = data[12]; }
    else if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const bpp = { 2: 3, 6: 4 }[ct];
  if (!bpp || bd !== 8 || interlace !== 0) throw new Error('png 格式不支援');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  const paeth = (a, b, c) => { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0, x = line[i];
      cur[i] = f === 0 ? x : f === 1 ? x + a : f === 2 ? x + b : f === 3 ? x + ((a + b) >> 1) : x + paeth(a, b, c);
    }
    out.set(cur, y * stride);
    prev = cur;
  }
  return { w, h, bpp, px: out };
}

// 像素取色：rgbAt(img, x, y) 回傳 [r, g, b]；countPixels(img, pred) 數符合條件的像素（pred 收 [r, g, b]）。
export function rgbAt(img, x, y) {
  const i = (y * img.w + x) * img.bpp;
  return [img.px[i], img.px[i + 1], img.px[i + 2]];
}
export function countPixels(img, pred) {
  let n = 0;
  for (let i = 0; i < img.px.length; i += img.bpp) if (pred([img.px[i], img.px[i + 1], img.px[i + 2]])) n++;
  return n;
}
export const near = (target, tol = 12) => ([r, g, b]) => Math.abs(r - target[0]) <= tol && Math.abs(g - target[1]) <= tol && Math.abs(b - target[2]) <= tol;
export const hex = value => [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16)];

// 跑 redpen 到結束（或逾時強殺）；回傳結束碼與兩個串流。
export function runRedpen(args, env, { input, timeoutMs = 60000, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [REDPEN, ...args], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const killer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`redpen 還沒結束（${timeoutMs} ms）：${stderr}`)); }, timeoutMs);
    child.on('exit', code => { clearTimeout(killer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input ?? '');
  });
}

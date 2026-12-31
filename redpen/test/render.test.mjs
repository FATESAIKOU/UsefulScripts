// 會開瀏覽器：一次只准一個，請用 flock 包起來跑（見 brief-common-redpen.md）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { deflateSync } from 'node:zlib';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../lib/chrome.mjs';
import { renderImage } from '../lib/render/image.mjs';
import { snapshot, openDraft, saveDraft, readDraft } from '../lib/store.mjs';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));

// 純 Node 寫的 PNG，內容是單色加一塊色塊，不靠外部工具。
function makePng(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2; header[10] = 0; header[11] = 0; header[12] = 0;
  const raw = Buffer.alloc((width * 3 + 1) * height, 0xf0);
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// 在 Chrome 產的 JPEG 的 SOI 後面插入 EXIF（方向 6＝順時針轉 90 度）。
function withOrientation(jpeg, orientation) {
  const tiff = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2, 0);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, payload, jpeg.subarray(2)]);
}

test('C-21 EXIF 轉向 6 的 JPEG → 頁寬高是轉正後的', async () => {
  const browser = await launch();
  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const dataUrl = (await browser.send('Runtime.evaluate', {
      expression: `(() => { const c = document.createElement('canvas'); c.width = 40; c.height = 20; c.getContext('2d').fillRect(0, 0, 40, 20); return c.toDataURL('image/jpeg'); })()`,
      returnByValue: true,
    }, sessionId)).result.value;
    await browser.send('Target.closeTarget', { targetId }).catch(() => {});
    const jpeg = Buffer.from(dataUrl.split(',')[1], 'base64');
    const rotated = await renderImage(browser, withOrientation(jpeg, 6), '.jpg');
    assert.equal(rotated.pages[0].width, 20);
    assert.equal(rotated.pages[0].height, 40);
    const plain = await renderImage(browser, jpeg, '.jpg');
    assert.equal(plain.pages[0].width, 40);
    assert.equal(plain.pages[0].height, 20);
  } finally { await browser.close(); }
});

test('C-70 23 張 1600×900 的圖：啟動到印出網址 ≤10 秒', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-c70-'));
  try {
    const files = [];
    const png = makePng(1600, 900);
    for (let i = 1; i <= 23; i++) {
      const file = path.join(dir, `slide-${String(i).padStart(2, '0')}.png`);
      writeFileSync(file, png);
      files.push(file);
    }
    const child = spawn(process.execPath, [redpen, '--no-open', ...files], { env: { ...process.env, REDPEN_STATE_DIR: path.join(dir, 'state') }, stdio: ['ignore', 'pipe', 'pipe'] });
    const started = Date.now();
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    while (!/http:\/\/127\.0\.0\.1:\d+\/#c=/.test(stderr)) {
      if (child.exitCode !== null) assert.fail(`exited early: ${stderr}`);
      if (Date.now() - started > 10000) assert.fail(`no URL within 10 s: ${stderr}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const elapsed = Date.now() - started;
    assert.ok(elapsed <= 10000, `took ${elapsed} ms`);
    child.kill('SIGTERM');
    await once(child, 'exit');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-62 第二個檔轉換失敗 → 1，第一個檔的草稿版號沒變', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-c62-'));
  try {
    const good = path.join(dir, 'good.png');
    const bad = path.join(dir, 'bad.png');
    writeFileSync(good, makePng(8, 8));
    writeFileSync(bad, Buffer.from('not a png at all'));
    const stateDir = path.join(dir, 'state');
    // 先放一版草稿，之後檢查版號沒有被接手改動。
    const snap = snapshot(good);
    const draft = openDraft(stateDir, snap.realpath, snap.sha256);
    saveDraft(draft, 0, [{ page: 1, box: null, itemId: null, label: '整頁', comment: '保留', input: 'typed' }]);
    const before = readDraft(openDraft(stateDir, snap.realpath, snap.sha256));
    const child = spawn(process.execPath, [redpen, '--no-open', good, bad], { env: { ...process.env, REDPEN_STATE_DIR: stateDir }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'exit');
    assert.equal(code, 1, stderr);
    assert.equal(stdout, '');
    assert.match(stderr, /bad\.png/, '要指出是哪個檔');
    const after = readDraft(openDraft(stateDir, snap.realpath, snap.sha256));
    assert.equal(after.rev, before.rev, '草稿版號不應變');
    assert.equal(after.marks[0].comment, '保留');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-25 合計超過 100 塊 → 1，沒有開埠', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-c25-'));
  try {
    const png = makePng(4, 4);
    const files = [];
    for (let i = 1; i <= 101; i++) {
      const file = path.join(dir, `p-${String(i).padStart(3, '0')}.png`);
      writeFileSync(file, png);
      files.push(file);
    }
    const child = spawn(process.execPath, [redpen, '--no-open', ...files], { env: { ...process.env, REDPEN_STATE_DIR: path.join(dir, 'state') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'exit');
    assert.equal(code, 1, stderr);
    assert.equal(stdout, '');
    assert.match(stderr, /100/);
    assert.doesNotMatch(stderr, /redpen: http/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

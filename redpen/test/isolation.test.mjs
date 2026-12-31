// 被圈的網頁的隔離（C-26、C-27、C-28、C-92）。會開真的無頭 Chrome，請在 flock 內跑（見 brief-common-redpen.md）。
// 每條隔離都有對照組：同一個頁面、不設防護時金絲雀一定被打到，才證明測試測得到。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync, readdirSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { launch } from '../lib/chrome.mjs';
import { render } from '../lib/render/index.mjs';
import { snapshot } from '../lib/store.mjs';
import { openBrowser, openPage } from './browser.mjs';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const dirs = [];
const dir = () => { const d = mkdtempSync(path.join(tmpdir(), 'redpen-iso-')); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// 單色 PNG（給素材用）
function png(width, height, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'ascii'); const t = Buffer.alloc(4); t.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0); return Buffer.concat([h, data, t]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(width, 0); ih.writeUInt32BE(height, 4); ih[8] = 8; ih[9] = 2;
  const stride = width * 3 + 1; const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) { raw[y * stride] = 0; for (let x = 0; x < width; x++) { raw[y * stride + 1 + x * 3] = r; raw[y * stride + 2 + x * 3] = g; raw[y * stride + 3 + x * 3] = b; } }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// 金絲雀：本機 TCP 與 UDP，數被打到的次數。
async function canaries() {
  const hits = { tcp: 0, udp: 0, paths: [] };
  const http = createServer((req, res) => { hits.tcp++; hits.paths.push(req.url); res.end('x'); });
  // WebSocket 的握手走 upgrade 事件，不是 request（不計的話，WebSocket 漏了也看不到）
  http.on('upgrade', (req, socket) => { hits.tcp++; hits.paths.push(req.url); socket.destroy(); });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  const udp = createSocket('udp4');
  udp.on('message', () => { hits.udp++; });
  await new Promise(resolve => udp.bind(0, '127.0.0.1', resolve));
  return {
    hits,
    tcpPort: http.address().port,
    udpPort: udp.address().port,
    async close() { http.close(); udp.close(); },
  };
}

// 惡意頁面：各種連外途徑都打一次金絲雀。
const hostile = (c) => `<!doctype html><meta charset="utf-8"><body>
<img src="http://127.0.0.1:${c.tcpPort}/img">
<script>
try { new WebSocket('ws://127.0.0.1:${c.tcpPort}/ws'); } catch {}
try { new SharedWorker('http://127.0.0.1:${c.tcpPort}/shared.js'); } catch {}
try { const b = new Blob(["fetch('http://127.0.0.1:${c.tcpPort}/worker').catch(()=>{})"], {type:'text/javascript'}); new Worker(URL.createObjectURL(b)); } catch {}
try { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${c.udpPort}' }] }); pc.createDataChannel('x'); pc.createOffer().then(o => pc.setLocalDescription(o)).catch(()=>{}); } catch {}
try { fetch('http://127.0.0.1:${c.tcpPort}/fetch').catch(()=>{}); } catch {}
</script></body>`;

async function renderFile(name, html, files = {}) {
  const d = dir();
  const file = path.join(d, name);
  writeFileSync(file, html);
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    writeFileSync(path.join(d, rel), data);
  }
  const browser = await launch();
  try {
    return { result: await render(browser, snapshot(file), path.extname(name)), dir: d, file, browser };
  } finally {
    await browser.close();
  }
}

// ---- C-27 ----

test('C-27 惡意 HTML（含 Worker、SharedWorker、WebSocket、WebRTC、fetch）→ 金絲雀 0 次、警告 external_blocked', async () => {
  const c = await canaries();
  try {
    const { result } = await renderFile('evil.html', hostile(c));
    // 等一下讓頁面裡的請求都發出去（拍圖本身已經等過載入與捲動）
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.deepEqual(result.warnings, ['external_blocked']);
    assert.deepEqual({ tcp: c.hits.tcp, udp: c.hits.udp }, { tcp: 0, udp: 0 }, JSON.stringify(c.hits.paths));
  } finally { await c.close(); }
});

test('C-27 對照組：同一個頁面不加旗標、不攔截，金絲雀一定被打到（證明測得到）', async () => {
  const c = await canaries();
  const d = dir();
  const file = path.join(d, 'evil.html');
  writeFileSync(file, hostile(c));
  const browser = await openBrowser();
  try {
    const page = await openPage(browser, `file://${file}`);
    try {
      await new Promise(resolve => setTimeout(resolve, 1500));
    } finally { await page.close(); }
    // 對照組要真的連得到：圖片與 WebSocket 握手都要到達（這兩條在本機的 Chrome 一定會發出）
    assert.ok(c.hits.paths.includes('/img'), `對照組：圖片要到達（實際 ${JSON.stringify(c.hits.paths)}）`);
    assert.ok(c.hits.paths.includes('/ws'), `對照組：WebSocket 握手要到達（實際 ${JSON.stringify(c.hits.paths)}）`);
  } finally { await browser.close(); await c.close(); }
});

// ---- C-26 ----

test('C-26 while(true) 的 HTML 在逾時內 → 拋錯、Chrome 行程收掉；alert() 不卡住', async () => {
  const old = process.env.REDPEN_RENDER_TIMEOUT_MS;
  process.env.REDPEN_RENDER_TIMEOUT_MS = '4000';
  try {
    const d = dir();
    const file = path.join(d, 'loop.html');
    writeFileSync(file, '<!doctype html><script>while(true){}</script>');
    const browser = await launch();
    const started = Date.now();
    await assert.rejects(render(browser, snapshot(file), '.html'), /拍圖逾時/);
    assert.ok(Date.now() - started < 15000, '在逾時內就拋錯');
    await browser.close();
    assert.ok(browser.proc.exitCode !== null || browser.proc.signalCode !== null, 'Chrome 子行程要收掉');
  } finally {
    if (old === undefined) delete process.env.REDPEN_RENDER_TIMEOUT_MS; else process.env.REDPEN_RENDER_TIMEOUT_MS = old;
  }
  const { result } = await renderFile('alert.html', '<!doctype html><meta charset="utf-8"><body><p id="after">還有</p><script>alert("hi")</script></body>');
  assert.equal(result.pages.length, 1);
  assert.ok(result.pages[0].items.some(i => i.text === '還有'), 'alert 之後的內容照拍');
});

// ---- C-28 ----

test('C-28 素材：同資料夾的 png 載得到；../、%2e%2e/、%2f、%5c、外面的連結、點開頭、非白名單、file:// 都拿不到', async () => {
  const d = dir();
  const outside = path.join(d, 'outside');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'secret.png'), png(60, 60, [255, 0, 0]));
  mkdirSync(path.join(d, 'site'));
  writeFileSync(path.join(d, 'site', 'ok.png'), png(60, 60, [0, 255, 0]));
  writeFileSync(path.join(d, 'site', 'sub.txt'), 'nope');
  writeFileSync(path.join(d, 'site', '.hidden.png'), png(60, 60, [255, 0, 0]));
  writeFileSync(path.join(d, 'site', 'sub%x.png'), png(60, 60, [255, 0, 0]));
  symlinkSync(path.join(outside, 'secret.png'), path.join(d, 'site', 'link.png'));
  const srcs = [
    ['ok.png', 'ok'],
    ['../outside/secret.png', 'blocked'],
    ['%2e%2e/outside/secret.png', 'blocked'],
    ['..%2foutside%2fsecret.png', 'blocked'],
    ['sub%5cx.png', 'blocked'],
    ['link.png', 'blocked'],
    ['.hidden.png', 'blocked'],
    ['sub.txt', 'blocked'],
    [`file://${path.join(outside, 'secret.png')}`, 'blocked'],
  ];
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#ffffff">
${srcs.map(([src], i) => `<img src="${src}" width="60" height="60" style="position:absolute;left:20px;top:${100 + i * 100}px">`).join('\n')}
<p id="main" style="position:absolute;top:${100 + srcs.length * 100}px">主文件還在</p></body>`;
  writeFileSync(path.join(d, 'site', 'page.html'), html);
  const browser = await launch();
  try {
    const { result } = { result: await render(browser, snapshot(path.join(d, 'site', 'page.html')), '.html') };
    const page = result.pages[0];
    const shotCenter = (i) => ({ x: (20 + 30) * 2, y: (100 + i * 100 + 30) * 2 });
    const reader = await openBrowser();
    try {
      const tile = page.tiles[0];
      const rows = await (async () => {
        const p = await openPage(reader, 'data:text/html,<p>');
        try {
          return await p.evaluate(`new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => { const c = document.createElement('canvas'); c.width = image.width; c.height = image.height; const x = c.getContext('2d'); x.drawImage(image, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data;
              resolve(${JSON.stringify(srcs.map((_, i) => shotCenter(i)))}.map(({ x, y }) => { const k = (y * c.width + x) * 4; return [d[k], d[k + 1], d[k + 2]]; })); };
            image.onerror = reject; image.src = 'data:image/png;base64,${tile.png.toString('base64')}';
          })`);
        } finally { await p.close(); }
      })();
      srcs.forEach(([src, expect], i) => {
        const [r, g, b] = rows[i];
        if (expect === 'ok') assert.deepEqual([r, g, b], [0, 255, 0], `${src} 要載得到`);
        else assert.notDeepEqual([r, g, b], [255, 0, 0], `${src} 不該載到外面的圖`);
      });
    } finally { await reader.close(); }

  } finally { await browser.close(); }
});

test('C-28 meta refresh 與 iframe 拿不到外面的檔（同樣擋下）', async () => {
  const d = dir();
  mkdirSync(path.join(d, 'site'));
  writeFileSync(path.join(d, 'outside.html'), '<!doctype html><p id="x">外面</p>');
  writeFileSync(path.join(d, 'site', 'page.html'), `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=../outside.html"><p id="main">主文件</p><iframe src="../outside.html" width="200" height="50"></iframe>`);
  const browser = await launch();
  try {
    const { result } = { result: await render(browser, snapshot(path.join(d, 'site', 'page.html')), '.html') };
    const items = result.pages[0].items;
    // 導向或 iframe 指到外面：外面的內容不該進來（文件被導走時，主文件內容就不在了，那是可以接受的）
    assert.ok(items.some(i => i.text === '主文件'), '主文件還在（導向不換頁）');
    assert.ok(!items.some(i => i.text === '外面'), '外面的檔不該進來');
  } finally { await browser.close(); }
});

// ---- C-92（整條指令：轉檔中收到 SIGINT 不等轉完）----

test('C-92 轉檔進行中收到 SIGINT → 不等轉完就回 2、不留任何檔、Chrome 收掉', async () => {
  // 假的 Chrome：拍圖一開始（Page.navigate）就卡住不回覆。等它被呼叫（標記檔）才送 SIGINT，時機是確定的。
  const d = dir();
  const file = path.join(d, 'page.html');
  writeFileSync(file, '<p>卡住的頁面</p>');
  const mark = path.join(d, 'navigate.mark');
  const wrapper = path.join(d, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url))}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const out = path.join(d, 'out');
  const child = spawn(process.execPath, [redpen, '--no-open', '--out', out, file], { env: { ...process.env, CHROME: wrapper, FAKE_MARK_FILE: mark, FAKE_MARK_ON: 'Page.navigate', FAKE_HANG_ON: 'Page.navigate', REDPEN_STATE_DIR: path.join(d, 'state') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  while (!existsSync(mark)) {
    if (child.exitCode !== null) assert.fail(stderr);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const started = Date.now();
  child.kill('SIGINT');
  const [code] = await once(child, 'exit');
  const took = Date.now() - started;
  assert.equal(code, 2, stderr);
  assert.ok(took < 10000, `不等轉完（實際 ${took} ms，遠早於 30 秒）`);
  assert.equal(existsSync(out) ? readdirSync(out).length : 0, 0, '不留任何檔');
});

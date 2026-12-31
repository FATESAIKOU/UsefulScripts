// 畫面（architect-final 第 1～6 點、C-125）：透明圖的清空、換到沒快取的頁、點意見文字捲到框、只有一頁的檔不抓縮圖、警告列在縮放之前、縮圖失敗後會再試。會開真的無頭 Chrome，請在 flock 內跑。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { openBrowser, openPage } from './browser.mjs';
import { grayPng, fakeServer } from './fake-server.mjs';

// 可視範圍（用 #stage 的框）裡至少一塊、而且每一塊都畫好（visibleReady 的條件；只等一塊不夠，鄰塊晚畫好就收不到點擊）
const ALL_VISIBLE_DRAWN = "(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const vis = [...document.querySelectorAll('#sheet canvas')].filter(c => { const r = c.getBoundingClientRect(); return r.bottom > sr.top && r.top < sr.bottom; }); return vis.length > 0 && vis.every(c => c.dataset.drawn !== undefined); })()";

const entry = process.env.REDPEN_ENTRY || fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const browser = await openBrowser();
after(() => browser.close());
const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

// 起真的服務，等網址（和 ui-v86e.test.mjs 相同）
async function start(files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-ui-fix5-'));
  dirs.push(dir);
  const paths = [];
  for (const f of files) { const p = path.join(dir, f.name); await writeFile(p, f.bytes); paths.push(p); }
  const child = spawn(process.execPath, [entry, '--no-open', '--out', path.join(dir, 'out'), ...paths], {
    env: { ...process.env, REDPEN_NO_SANDBOX: '1', REDPEN_STATE_DIR: path.join(dir, 'state') }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', c => { stderr += c; });
  const url = await new Promise((resolve, reject) => {
    const look = () => { const m = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[^\s]+/); if (m) resolve(m[0]); };
    child.stderr.on('data', look);
    child.once('close', () => reject(new Error(`服務提前結束：${stderr}`)));
  });
  const exited = new Promise(resolve => child.once('close', code => resolve(code)));
  return { url, async stop() { if (child.exitCode === null) child.kill('SIGTERM'); await exited; } };
}

async function openUi(url) {
  const page = await openPage(browser, url);
  await page.waitFor("document.querySelectorAll('#files button').length > 0 && document.querySelector('#status').textContent === '已存'");
  await page.waitFor(ALL_VISIBLE_DRAWN);
  return page;
}

// 等兩個畫格：排程中的重畫都做完
const frames = page => page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');

const DOC = "fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json())";

// 有透明度的 PNG（RGBA）；fn(x, y) 回 [r, g, b, a]
function rgbaPng(width, height, fn) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'ascii'); const t = Buffer.alloc(4); t.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0); return Buffer.concat([h, data, t]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(width, 0); ih.writeUInt32BE(height, 4); ih[8] = 8; ih[9] = 6;
  const stride = width * 4 + 1; const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b, a] = fn(x, y);
    const o = y * stride + 1 + x * 4;
    raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// 第一頁：左上角 40×40 不透明紅，其他透明；第二頁：全部透明
const withBlock = (x, y) => (x < 40 && y < 40 ? [255, 0, 0, 255] : [0, 0, 0, 0]);
const allClear = () => [0, 0, 0, 0];

// 讀畫布上一個像素的 alpha（畫布是第一張）
// 右邊線附近（虛線，所以掃一段）的最大 alpha
const EDGE_JS = "Math.max(...document.querySelector('#sheet canvas').getContext('2d').getImageData(147, 30, 7, 80).data.filter((_, i) => i % 4 === 3))";
const edgeAlpha = page => page.evaluate(EDGE_JS);
const alphaAt = (page, x, y) => page.evaluate(`document.querySelector('#sheet canvas').getContext('2d').getImageData(${x}, ${y}, 1, 1).data[3]`);

// ---- C-125 透明的圖 ----

test('C-125 換到同尺寸的透明頁：透明處沒有前一頁的像素', async () => {
  const service = await start([
    { name: 'a.png', bytes: rgbaPng(200, 200, withBlock) },
    { name: 'b.png', bytes: rgbaPng(200, 200, allClear) },
  ]);
  const page = await openUi(service.url);
  try {
    await page.waitFor("document.querySelector('#sheet canvas').dataset.drawn === '0/0'");
    assert.equal(await alphaAt(page, 10, 10), 255, '第一頁的紅塊要先畫出來');
    await page.evaluate("document.querySelectorAll('#files button')[1].click()");
    await page.waitFor("document.querySelector('#sheet canvas').dataset.drawn === '1/0'");
    await frames(page);
    assert.equal(await alphaAt(page, 10, 10), 0, '換到透明頁，原來紅塊的位置要是透明的');
  } finally { await page.close(); await service.stop(); }
});

test('C-125 拖框移動後：舊的框線位置沒有殘留的像素（透明處）', async () => {
  const service = await start([{ name: 'clear.png', bytes: rgbaPng(200, 200, allClear) }]);
  const page = await openUi(service.url);
  try {
    const css = await page.evaluate(`(() => { const r = document.querySelector('#sheet canvas').getBoundingClientRect(); const k = r.width / 200; return { left: r.left, top: r.top, k }; })()`);
    const toCss = (x, y) => [css.left + x * css.k, css.top + y * css.k];
    // 從頁面座標 (20,20) 按下，先拖到 (150,120)，再拖到 (90,90)：舊的右邊線 x＝150 應該被清掉
    const [sx, sy] = toCss(20, 20);
    await page.mouse('mouseMoved', sx, sy, 0);
    await page.mouse('mousePressed', sx, sy);
    const [ax, ay] = toCss(150, 120);
    await page.mouse('mouseMoved', ax, ay);
    // 前置條件：拖到 (150,120) 時，右邊線要真的畫出來（等它畫出來；不然下面的 0 沒有意義）
    await page.waitFor(`${EDGE_JS} > 0`);
    const [bx, by] = toCss(90, 90);
    await page.mouse('mouseMoved', bx, by);
    // 等舊的線被清掉（新的框畫出來之後，舊位置應該透明）
    await page.waitFor(`${EDGE_JS} === 0`);
    await page.mouse('mouseReleased', bx, by);
  } finally { await page.close(); await service.stop(); }
});

test('C-125 閃爍結束後：框的中間（透明處）沒有閃爍的顏色', async () => {
  const service = await start([{ name: 'flash.png', bytes: rgbaPng(200, 200, allClear) }]);
  const page = await openUi(service.url);
  try {
    const css = await page.evaluate(`(() => { const r = document.querySelector('#sheet canvas').getBoundingClientRect(); return { left: r.left, top: r.top, k: r.width / 200 }; })()`);
    const toCss = (x, y) => [css.left + x * css.k, css.top + y * css.k];
    const [sx, sy] = toCss(20, 20);
    await page.mouse('mouseMoved', sx, sy, 0);
    await page.mouse('mousePressed', sx, sy);
    const [ex, ey] = toCss(180, 160);
    await page.mouse('mouseMoved', ex, ey);
    await page.mouse('mouseReleased', ex, ey);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('閃');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('閃')");
    // 清單的「跳到」：框閃一下（約 700 毫秒）
    await page.evaluate("document.querySelector('#list .note button.where').click()");
    await page.waitFor("document.querySelector('#sheet canvas').getContext('2d').getImageData(100, 90, 1, 1).data[3] > 0");
    // 閃爍結束之後，框的中間應該是透明的（閃爍的顏色不留）
    await page.waitFor("document.querySelector('#sheet canvas').getContext('2d').getImageData(100, 90, 1, 1).data[3] === 0");
  } finally { await page.close(); await service.stop(); }
});

// ---- C-123 換到沒快取的頁 ----

test('C-123 換到還沒載好的頁：第一個畫格，畫布上沒有上一頁的內容（下一頁的圖先停住）', async () => {
  const server = await fakeServer({ count: 2, kind: 'image', pages: 1 });
  const page = await openUi(server.url);
  try {
    await page.waitFor("document.querySelector('#sheet canvas').dataset.drawn === '0/0'");
    const before = await page.evaluate("document.querySelector('#sheet canvas').toDataURL()");
    // 之後的頁面圖全部停住，直到放行（第二個檔的圖還沒載好）
    let release;
    server.state.pageHold = new Promise(r => { release = r; });
    const seen = await page.evaluate(`new Promise(resolve => {
      document.querySelectorAll('#files button')[1].click();
      requestAnimationFrame(() => {
        const c = document.querySelector('#sheet canvas');
        resolve({ cleared: c.width === 0, same: c.toDataURL() === ${JSON.stringify(before)} });
      });
    })`);
    assert.ok(seen.cleared || !seen.same, '第一個畫格的畫布不該還是上一頁的內容');
    release();
    server.state.pageHold = null;
  } finally { await page.close(); await server.close(); }
});

// ---- C-120 點意見文字 ----

test('C-120 點清單的意見文字（button.say）：捲到框、小框開在框旁（框在可視範圍內）', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'say.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    await page.mouse('mouseMoved', at[0] + 40, at[1] + 60);
    await page.mouse('mouseReleased', at[0] + 40, at[1] + 60);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('點文字');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('點文字')");
    await page.evaluate("document.getElementById('stage').scrollTop = document.getElementById('stage').scrollHeight");
    await page.waitFor("document.getElementById('stage').scrollTop > 1000");
    await page.evaluate("document.querySelector('#list .note button.say').click()");
    await page.waitFor("!document.querySelector('#editor').hidden");
    const box = (await page.evaluate(DOC)).files[0].marks.find(m => m.comment === '點文字').box;
    // 小框同步打開，捲動要在下一個畫格才做：等條件成立再量（不是量到還沒捲的位置）
    const geo = `(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); const k = r.width / 2560; const e = document.querySelector('#editor').getBoundingClientRect(); return { top: r.top + ${box[1]} * k, bottom: r.top + (${box[1]} + ${box[3]}) * k, left: r.left + ${box[0]} * k, right: r.left + (${box[0]} + ${box[2]}) * k, stTop: sr.top, stBottom: sr.bottom, eLeft: e.left, eTop: e.top }; })()`;
    await page.waitFor(`(() => { const g = ${geo}; return g.top >= g.stTop && g.top <= g.stBottom; })()`);
    // 框在可視範圍內，小框開在框旁（右邊 12px；右邊放不下就左邊 12px，或貼視窗邊）
    await page.waitFor(`(() => { const g = ${geo}; return Math.abs(g.eLeft - g.right - 12) <= 1 || Math.abs(g.eLeft - (g.left - document.querySelector('#editor').offsetWidth - 12)) <= 1 || Math.abs(g.eLeft - g.left) <= 1 || g.eLeft < 8; })()`);
    const g = await page.evaluate(geo);
    assert.ok(g.top >= g.stTop && g.top <= g.stBottom, `框的上緣要在可視範圍內（實際 ${JSON.stringify(g)}）`);
    assert.ok(Math.abs(g.eLeft - g.right - 12) <= 1 || Math.abs(g.eLeft - g.left) <= 1 || g.eLeft < 8, `小框要開在框旁（實際 eLeft ${g.eLeft}、框右 ${g.right}）`);
  } finally { await page.close(); await service.stop(); }
});

// ---- C-124 縮圖 ----

test('C-124 只有一頁的檔不為縮圖抓圖（頁籤沒有縮圖元素，不另外抓）', async () => {
  // 單頁的網頁，有 6 塊：縮圖若照樣畫，就會把 6 塊再抓一次
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:24000px"></div><p>底</p></body>';
  const service = await start([{ name: 'single.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    assert.equal(await page.evaluate("document.querySelectorAll('#pages canvas').length"), 0, '只有一頁，不該畫縮圖');
  } finally { await page.close(); await service.stop(); }
});

test('C-124 縮圖抓取失敗後，下次重建清單會再試（不會一直空著）', async () => {
  const server = await fakeServer({ count: 1, kind: 'image', pages: 2 });
  // 第二頁的縮圖第一次抓會失敗（只這一次）
  server.state.failOnce = '/api/page/0/1/0';
  const page = await openUi(server.url);
  try {
    await page.evaluate("document.querySelectorAll('#pages button')[1].click()");
    await page.evaluate("document.querySelectorAll('#pages button')[0].click()");
    await page.waitFor("document.querySelectorAll('#pages canvas[data-done]').length === 2");
  } finally { await page.close(); await server.close(); }
});

// ---- C-117 警告列與縮放 ----

test('C-117 有警告的一般頁：換走再換回（圖已在快取），第一次畫就整張在畫面內', async () => {
  const server = await fakeServer({ count: 2, kind: 'image', pages: 1 });
  // 第二個檔：高的一般頁（不是長頁），而且有警告
  server.state.files[1].warnings = ['external_blocked'];
  server.state.files[1].pages[0] = { width: 1000, height: 1200, items: [], tiles: [{ y: 0, height: 1200 }] };
  const page = await openUi(server.url);
  try {
    await page.waitFor("document.querySelector('#sheet canvas').dataset.drawn === '0/0'");
    await page.evaluate("document.querySelectorAll('#files button')[1].click()");
    await page.waitFor("document.querySelector('#sheet canvas').dataset.drawn === '1/0'");
    await page.evaluate("document.querySelectorAll('#files button')[0].click()");
    await page.waitFor("document.querySelector('#sheet canvas').dataset.drawn === '0/0'");
    // 換回第二個檔（圖已在快取）：量第一個畫格的結果
    const got = await page.evaluate(`new Promise(resolve => {
      document.querySelectorAll('#files button')[1].click();
      requestAnimationFrame(() => {
        const st = document.getElementById('stage');
        const c = document.querySelector('#sheet canvas');
        const cssH = c.getBoundingClientRect().height;
        const wv = st.clientWidth - 48;
        const hv = st.clientHeight - document.getElementById('sheet').offsetTop - 24;
        resolve({ cssH, want: 1200 * Math.min(1, wv / 1000, hv / 1200), warned: !document.querySelector('#warnings').hidden });
      });
    })`);
    assert.equal(got.warned, true, '第二個檔要顯示警告列');
    assert.ok(Math.abs(got.cssH - got.want) <= 1.5, `第一次畫的高度要照有警告列的視窗算（實際 ${got.cssH}，應為 ${got.want.toFixed(1)}）`);
  } finally { await page.close(); await server.close(); }
});

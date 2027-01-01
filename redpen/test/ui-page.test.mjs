// 畫面：一般頁（單塊）的縮放與警告（C-117）、換頁與快取（C-123）、縮圖（C-124）、透明圖（C-125）。會開真的無頭 Chrome，請在 flock 內跑。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { openPage } from './browser.mjs';
import { grayPng, fakeServer } from './fake-server.mjs';
import { setupUi, LAYOUT } from './ui-helpers.mjs';

const { browser, start, openUi } = await setupUi('redpen-ui-page-');
// 假伺服器：測試中途失敗（例如開頁面逾時）時在檔案結束前收掉，不讓行程留住測試行程（close 重複呼叫是安全的）
const fakes = [];
after(() => Promise.all(fakes.map(s => s.close())));
async function fake(options) { const s = await fakeServer(options); fakes.push(s); return s; }

// 等兩個畫格：排程中的重畫都做完
const frames = page => page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');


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


// ---- C-117 ----

test('C-117 html（不到一個畫面高）→ 顯示寬＝min(頁寬, Wv)（±1px），長頁按寬縮；1280×800 視窗', async () => {
  const service = await start([{ name: 'short.html', bytes: Buffer.from('<!doctype html><meta charset="utf-8"><p>短</p>') }]);
  const page = await openUi(service.url);
  try {
    const l = await page.evaluate(LAYOUT);
    assert.ok(Math.abs(l.cw - Math.min(2560, l.wv)) <= 1, `顯示寬 ${l.cw}，應為 min(2560, ${l.wv})`);
  } finally { await page.close(); await service.stop(); }
});

test('C-117 高大於寬 3 倍的圖 → 顯示寬＝min(頁寬, Wv)、超出畫面高就能上下捲', async () => {
  const service = await start([{ name: 'tall.png', bytes: grayPng(1000, 3100, 120) }]);
  const page = await openUi(service.url);
  try {
    const l = await page.evaluate(LAYOUT);
    assert.ok(Math.abs(l.cw - Math.min(1000, l.wv)) <= 1, `顯示寬 ${l.cw}，應為 min(1000, ${l.wv})`);
    assert.ok(l.scrollable, '高圖要能上下捲');
  } finally { await page.close(); await service.stop(); }
});

test('C-117 高不超過寬 3 倍的大圖整張在可視範圍內（不用捲）；小圖不放大超過 1 倍', async () => {
  const big = await start([{ name: 'wide.png', bytes: grayPng(900, 800, 150) }]);
  const page = await openUi(big.url);
  try {
    const l = await page.evaluate(LAYOUT);
    assert.ok(l.cTop >= l.stTop - 1 && l.cBottom <= l.stBottom + 1, `整張要在視窗裡（畫布 ${l.cTop}～${l.cBottom}，舞台 ${l.stTop}～${l.stBottom}）`);
    assert.equal(l.scrollable, false, '整張在視窗裡，不該能捲');
  } finally { await page.close(); await big.stop(); }
  const small = await start([{ name: 'small.png', bytes: grayPng(100, 100, 150) }]);
  const again = await openUi(small.url);
  try {
    const l = await again.evaluate(LAYOUT);
    assert.ok(Math.abs(l.cw - 100) < 0.5, `小圖不放大：顯示寬 ${l.cw}，應為 100`);
  } finally { await again.close(); await small.stop(); }
});

test('C-123 快取命中的換頁：清舊畫面與畫新內容在同一個畫格做完（換回來的那一刻就是內容，不是白的）', async () => {
  const a = await start([{ name: 'a.png', bytes: grayPng(100, 100, 100) }, { name: 'b.png', bytes: grayPng(100, 100, 200) }]);
  const page = await openUi(a.url);
  try {
    // 先切到第二個檔並等它畫好（第一個檔的解碼圖是一般頁，留在快取裡）
    await page.evaluate("document.querySelectorAll('#files button')[1].click()");
    await page.waitFor("document.querySelector('#sheet canvas').dataset.drawn === '1/0'");
    // 再切回第一個檔：同一個 tick 裡切回、排一個 rAF，量畫面時已經是第一個檔的內容（不是第二個檔的，也不是白的）
    const seen = await page.evaluate(`new Promise(resolve => {
      document.querySelectorAll('#files button')[0].click();
      requestAnimationFrame(() => {
        const c = document.querySelector('#sheet canvas');
        const px = c.getContext('2d').getImageData(10, 10, 1, 1).data[0];
        resolve({ drawn: c.dataset.drawn, red: px });
      });
    })`);
    assert.equal(seen.drawn, '0/0', '同一個畫格就要畫好第一個檔');
    assert.equal(seen.red, 100, `畫面的像素要是第一個檔的內容（實際 ${seen.red}）`);
  } finally { await page.close(); await a.stop(); }
});

// ---- C-124 ----

test('C-124 縮圖依檔、頁留在畫面之外：換頁、清單重建時不重新抓圖，同一頁的縮圖元素不換', async () => {
  const server = await fake({ count: 1, kind: 'image', pages: 3 });
  const page = await openPage(browser, server.url);
  try {
    await page.waitFor("document.querySelectorAll('#pages button').length === 3 && document.querySelectorAll('#pages canvas[data-done]').length === 3");
    // 先把三頁都看過一遍（第一次看的頁本來就要抓圖），之後再計數
    for (const i of [1, 2, 0]) {
      await page.evaluate(`document.querySelectorAll('#pages button')[${i}].click()`);
      await page.waitFor(`document.querySelector('#page-number').textContent.startsWith('${i + 1} /') && document.querySelector('#sheet canvas').dataset.drawn === '0/${i}'`);
    }
    await page.evaluate(`(() => {
      window.__fetchCount = 0;
      const f = window.fetch;
      window.fetch = (...a) => { if (String(a[0]).includes('/api/page/')) window.__fetchCount++; return f(...a); };
      window.__thumb0 = document.querySelectorAll('#pages canvas')[0];
    })()`);
    await page.evaluate("document.querySelectorAll('#pages button')[1].click()");
    await page.waitFor("document.querySelector('#page-number').textContent.startsWith('2 /')");
    await page.evaluate("document.querySelectorAll('#pages button')[2].click()");
    await page.waitFor("document.querySelector('#page-number').textContent.startsWith('3 /')");
    await page.evaluate("document.querySelectorAll('#pages button')[0].click()");
    await page.waitFor("document.querySelector('#page-number').textContent.startsWith('1 /')");
    const { fetches, same } = await page.evaluate("({ fetches: window.__fetchCount, same: document.querySelectorAll('#pages canvas')[0] === window.__thumb0 })");
    assert.equal(fetches, 0, `換頁與重建清單不該再抓圖（實際 ${fetches} 次）`);
    assert.equal(same, true, '第 1 頁的縮圖元素應該還是同一個');
  } finally { await page.close(); await server.close(); }
});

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

test('C-120 整頁意見（沒有框）的小框開著，點同一則的意見文字 → 沒有頁面錯誤、打到一半的字還在、焦點在小框裡', async () => {
  const service = await start([{ name: 'whole.html', bytes: Buffer.from('<!doctype html><meta charset="utf-8"><p>整頁</p>') }]);
  const page = await openUi(service.url);
  try {
    await page.evaluate("window.__errs = []; window.addEventListener('error', e => __errs.push(String(e.message)))");
    await page.evaluate("document.getElementById('whole').click()");
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('整頁意見');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('整頁意見')");
    // 點清單的意見文字：小框開在整頁意見上（沒有框）
    await page.evaluate("document.querySelector('#list .note button.say').click()");
    await page.waitFor("!document.querySelector('#editor').hidden && document.getElementById('comment').value === '整頁意見'");
    await page.type('打到一半');
    // 再點同一則的意見文字：小框已開著，只聚焦、不捲動（沒有框）
    await page.evaluate("document.querySelector('#list .note button.say').click()");
    assert.deepEqual(await page.evaluate('window.__errs'), [], '不該有頁面錯誤');
    assert.equal(await page.evaluate("document.getElementById('comment').value"), '整頁意見打到一半', '打到一半的字還在');
    assert.equal(await page.evaluate("document.activeElement.id"), 'comment', '焦點在小框的輸入框裡');
  } finally { await page.close(); await service.stop(); }
});

test('C-120 小框開著點同一則：焦點在小框的輸入框裡；按 Esc 不存打到一半的字（意見仍是舊字）', async () => {
  const service = await start([{ name: 'whole-esc.html', bytes: Buffer.from('<!doctype html><meta charset="utf-8"><p>整頁</p>') }]);
  const page = await openUi(service.url);
  try {
    await page.evaluate("document.getElementById('whole').click()");
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('整頁意見');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('整頁意見')");
    await page.evaluate("document.querySelector('#list .note button.say').click()");
    await page.waitFor("!document.querySelector('#editor').hidden && document.getElementById('comment').value === '整頁意見'");
    await page.type('打到一半');
    // 用真的滑鼠點同一則：點下去焦點會先到按鈕上，要靠處理函式的 .focus() 把它拉回輸入框
    const [x, y] = await page.evaluate("(() => { const r = document.querySelector('#list .note button.say').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()");
    await page.mouse('mouseMoved', x, y, 0);
    await page.mouse('mousePressed', x, y);
    await page.mouse('mouseReleased', x, y);
    assert.equal(await page.evaluate("document.activeElement.id"), 'comment', '焦點在小框的輸入框裡');
    await page.press('Escape');
    await page.waitFor("document.querySelector('#editor').hidden");
    await page.waitFor("document.querySelector('#status').textContent === '已存'");
    const marks = (await page.evaluate("fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json())")).files[0].marks;
    assert.equal(marks[0].comment, '整頁意見', 'Esc 不存打到一半的字');
  } finally { await page.close(); await service.stop(); }
});

test('C-123 換到還沒載好的頁：第一個畫格，畫布上沒有上一頁的內容（下一頁的圖先停住）', async () => {
  const server = await fake({ count: 2, kind: 'image', pages: 1 });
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
  const server = await fake({ count: 1, kind: 'image', pages: 2 });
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
  const server = await fake({ count: 2, kind: 'image', pages: 1 });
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

// 畫面：版面縮放（C-117）、分塊幾何（C-118）、長頁拖框（C-119）、清單跳轉與 ⌘Z 的捲動（C-120）、同一畫格換頁（C-123）、縮圖留在畫面之外（C-124）。會開真的無頭 Chrome，請在 flock 內跑。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openBrowser, openPage } from './browser.mjs';
import { grayPng, fakeServer } from './fake-server.mjs';

// 可視範圍（用 #stage 的框）裡至少一塊、而且每一塊都畫好（visibleReady 的條件；只等一塊不夠，鄰塊晚畫好就收不到點擊）
const ALL_VISIBLE_DRAWN = "(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const vis = [...document.querySelectorAll('#sheet canvas')].filter(c => { const r = c.getBoundingClientRect(); return r.bottom > sr.top && r.top < sr.bottom; }); return vis.length > 0 && vis.every(c => c.dataset.drawn !== undefined); })()";

const entry = process.env.REDPEN_ENTRY || fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const browser = await openBrowser();
after(() => browser.close());
const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

// 起真的服務，等網址（和 ui-long.test.mjs 相同）
async function start(files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-ui-v86e-'));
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

const DOC = "fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json())";

// 版面的數字：畫布的顯示寬、捲動能力、舞台的可視寬高（都是畫面上的 CSS 像素）
const LAYOUT = `(() => {
  const st = document.getElementById('stage');
  const sr = st.getBoundingClientRect();
  const c = document.querySelector('#sheet canvas');
  const r = c.getBoundingClientRect();
  return { wv: st.clientWidth - 48, cw: r.width, ch: r.height, cTop: r.top, cBottom: r.bottom, stTop: sr.top, stBottom: sr.bottom, scrollable: st.scrollHeight > st.clientHeight };
})()`;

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

// ---- C-118 ----

test('C-118 三塊以上的頁：相鄰兩塊前一張下緣＝後一張上緣（±1px）、左緣與寬相同；每一張的游標是十字、touch-action 是 none', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'three.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const doc = await page.evaluate(DOC);
    const n = doc.files[0].pages[0].tiles.length;
    assert.ok(n >= 3, `要有三塊以上（實際 ${n}）`);
    await page.waitFor(ALL_VISIBLE_DRAWN);
    const rects = await page.evaluate(`[...document.querySelectorAll('#sheet canvas')].map(c => { const r = c.getBoundingClientRect(); const s = getComputedStyle(c); return { top: r.top, bottom: r.bottom, left: r.left, width: r.width, cursor: s.cursor, touch: s.touchAction }; })`);
    assert.equal(rects.length, n);
    rects.forEach((r, i) => {
      assert.equal(r.cursor, 'crosshair', `第 ${i + 1} 張游標`);
      assert.equal(r.touch, 'none', `第 ${i + 1} 張 touch-action`);
      assert.ok(Math.abs(r.left - rects[0].left) <= 1 && Math.abs(r.width - rects[0].width) <= 1, `第 ${i + 1} 張左緣與寬要同第 1 張`);
      if (i > 0) assert.ok(Math.abs(r.top - rects[i - 1].bottom) <= 1, `第 ${i} 張與第 ${i + 1} 張要相接`);
    });
    // 長頁（html）按寬縮：寬＝min(頁寬, 視窗寬−48)，而且可以上下捲
    const st = await page.evaluate("(() => { const s = document.getElementById('stage'); return { wv: s.clientWidth - 48, sh: s.scrollHeight, ch: s.clientHeight }; })()");
    assert.ok(Math.abs(rects[0].width - Math.min(2560, st.wv)) <= 1, `長頁寬 ${rects[0].width}，應為 min(2560, ${st.wv})`);
    assert.ok(st.sh > st.ch, '長頁要能上下捲動');
  } finally { await page.close(); await service.stop(); }
});

// ---- C-119 ----

test('C-119 在長頁上按下、指標不動、捲超過 5px、放開 → 成一個框，框高＝捲動距離換回頁面像素（誤差 2 個畫面像素內）', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'hold.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    // 指標不動，只捲動 150 畫面像素
    await page.evaluate("document.getElementById('stage').scrollTop += 150");
    await page.waitFor("document.getElementById('stage').scrollTop >= 150");
    // 捲動之後的重畫做完（不用 sleep）
    await page.waitFor(ALL_VISIBLE_DRAWN);
    await page.mouse('mouseReleased', at[0], at[1]);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('捲動框');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('捲動框')");
    const saved = (await page.evaluate(DOC)).files[0].marks.find(m => m.comment === '捲動框');
    assert.ok(saved, '要成一則');
    const { cw } = await page.evaluate(LAYOUT);
    const s = cw / 2560;
    const want = 150 / s;
    assert.ok(Math.abs(saved.box[3] - want) <= 2 / s + 1, `框高 ${saved.box[3]}，應約為 ${want.toFixed(1)}（±${(2 / s + 1).toFixed(1)}）`);
  } finally { await page.close(); await service.stop(); }
});

test('C-119 追加：拖框中只捲動、還沒放開，畫面上的框底邊就跟著指標在頁面上的位置變（不是停在按下時的位置）', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'hold.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, sr.top) + 40]; })()`);
    // 頁面座標：縮放比、框左邊的欄（畫布像素）、按下時指標的頁面高度
    const geo = await page.evaluate(`(() => { const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); const s = r.width / 2560; return { s, x: Math.round((${at[0]} - r.left) / s), y0: (${at[1]} - r.top) / s }; })()`);
    // 框底邊：紅色的線在框左邊那一欄裡最下面的像素（虛線有空隙，但底邊的橫線也在這欄上）
    const bottom = `(() => { const c = document.querySelector('#sheet canvas'); const d = c.getContext('2d').getImageData(${geo.x}, 0, 1, c.height).data; let mx = -1; for (let y = 0; y < c.height; y++) { const i = y * 4; if (d[i] > 180 && d[i + 1] < 120 && d[i + 2] < 120) mx = y; } return mx; })()`;
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    // 指標不動，只捲動；框要跟著變高（底邊移到 按下時的頁面高度 + 捲動距離 換回頁面像素）
    await page.evaluate("document.getElementById('stage').scrollTop += 150");
    const want = geo.y0 + 150 / geo.s;
    await page.waitFor(`Math.abs((${bottom}) - ${want}) <= 15`);
    const got = await page.evaluate(bottom);
    assert.ok(got - geo.y0 > 100, `框底邊應跟著捲動往下（底 ${got}，按下時 ${geo.y0.toFixed(1)}）`);
    assert.ok(Math.abs(got - want) <= 15, `框底邊 ${got}，應約為 ${want.toFixed(1)}（±15）`);
    await page.mouse('mouseReleased', at[0], at[1]);
  } finally { await page.close(); await service.stop(); }
});

// ---- C-120 ----

test('C-120 目標框在可視範圍外，按清單的意見 → 框進到可視範圍', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'jump.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    // 先在最上面圈一個框（拖曳）
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    await page.mouse('mouseMoved', at[0] + 40, at[1] + 60);
    await page.mouse('mouseReleased', at[0] + 40, at[1] + 60);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('上面的框');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('上面的框')");
    // 捲到最底，然後從清單點它
    await page.evaluate("document.getElementById('stage').scrollTop = document.getElementById('stage').scrollHeight");
    await page.waitFor("document.getElementById('stage').scrollTop > 1000");
    await page.evaluate("document.querySelector('#list .note button.where').click()");
    const box = (await page.evaluate(DOC)).files[0].marks.find(m => m.comment === '上面的框').box;
    await page.waitFor(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); const top = r.top + ${box[1]} * r.width / 2560; return top >= sr.top && top <= sr.bottom; })()`);
    const top = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return { top: r.top + ${box[1]} * r.width / 2560, stTop: sr.top, stBottom: sr.bottom }; })()`);
    assert.ok(top.top >= top.stTop && top.top <= top.stBottom, `框的上緣要在可視範圍內（實際 ${JSON.stringify(top)}）`);
  } finally { await page.close(); await service.stop(); }
});

test('C-120 用 ⌘Z 撤掉可視範圍外的一則 → 捲動位置不變', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'undo.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    await page.mouse('mouseMoved', at[0] + 40, at[1] + 60);
    await page.mouse('mouseReleased', at[0] + 40, at[1] + 60);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('會撤掉');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('會撤掉')");
    await page.evaluate("document.getElementById('stage').scrollTop = document.getElementById('stage').scrollHeight");
    // 捲到底才讀（捲動與重畫在下一個畫格，之前讀到的是還沒停的位置）
    await page.waitFor("(() => { const st = document.getElementById('stage'); return st.scrollTop + st.clientHeight >= st.scrollHeight - 1; })()");
    await page.waitFor(ALL_VISIBLE_DRAWN);
    const before = await page.evaluate("document.getElementById('stage').scrollTop");
    // 按鍵的目標是元素（真實的按鍵也是），不是 document
    await page.evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }))");
    await page.waitFor("!document.querySelector('#list').textContent.includes('會撤掉')");
    const after = await page.evaluate("document.getElementById('stage').scrollTop");
    assert.equal(after, before, '撤銷不該改變捲動位置');
  } finally { await page.close(); await service.stop(); }
});

// ---- C-123 ----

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
  const server = await fakeServer({ count: 1, kind: 'image', pages: 3 });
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

// ---- C-116 點陣範圍（畫布點陣的數量與位置）----

test('C-116 點陣：11 塊的頁只有可視的塊和前後各一塊有點陣，最後一塊 0×0；捲到底最後一塊有點陣、第一塊 0×0；捲回頂端第一塊重新畫出、框還在', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'bitmap.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const n = (await page.evaluate(DOC)).files[0].pages[0].tiles.length;
    assert.equal(n, 11);
    const widths = () => page.evaluate("[...document.querySelectorAll('#sheet canvas')].map(c => c.width)");
    // 先在最上面圈一個框，之後捲回來要還在
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    await page.mouse('mouseMoved', at[0] + 40, at[1] + 60);
    await page.mouse('mouseReleased', at[0] + 40, at[1] + 60);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('點陣框');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('點陣框')");
    // 相鄰的第 2 塊（鄰塊）也要有點陣；等它畫好再讀
    await page.waitFor("[...document.querySelectorAll('#sheet canvas')][1].width > 0");
    const top = await widths();
    assert.equal(top[0], 2560, '最上面的塊有點陣');
    assert.equal(top[1], 2560, '相鄰的第 2 塊有點陣（鄰塊保留）');
    assert.equal(top[n - 1], 0, '最後一塊不在可視範圍：0×0');
    const drawnTop = top.filter(w => w > 0).length;
    assert.ok(drawnTop < n && drawnTop <= 3, `有點陣的只能是可視的與前後各一（實際 ${drawnTop} 塊）`);
    await page.evaluate("document.getElementById('stage').scrollTop = document.getElementById('stage').scrollHeight");
    await page.waitFor(`[...document.querySelectorAll('#sheet canvas')][${n - 1}].width > 0`);
    const bottom = await widths();
    assert.equal(bottom[0], 0, '捲到底後第一塊是 0×0');
    assert.equal(bottom[n - 1], 2560, '捲到底後最後一塊有點陣');
    await page.evaluate("document.getElementById('stage').scrollTop = 0");
    await page.waitFor("[...document.querySelectorAll('#sheet canvas')][0].width > 0");
    const again = (await page.evaluate(DOC)).files[0].marks;
    assert.equal(again.filter(m => m.comment === '點陣框').length, 1, '捲回來框還在，意見則數不變');
  } finally { await page.close(); await service.stop(); }
});

test('C-116 小框打了字後捲到另一端：字還在、Enter 成在原框的一則（框的位置不跟著捲動走）', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'typed.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, sr.top) + 40]; })()`);
    const y0 = await page.evaluate(`(() => { const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return (${at[1]} - r.top) * 2560 / r.width; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    await page.mouse('mouseMoved', at[0] + 40, at[1] + 60);
    await page.mouse('mouseReleased', at[0] + 40, at[1] + 60);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('原框字');
    // 捲到另一端（小框還開著）
    await page.evaluate("document.getElementById('stage').scrollTop = document.getElementById('stage').scrollHeight");
    await page.waitFor(ALL_VISIBLE_DRAWN);
    assert.equal(await page.evaluate("document.getElementById('comment').value"), '原框字', '捲動之後字還在');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('原框字')");
    const marks = (await page.evaluate(DOC)).files[0].marks.filter(m => m.comment === '原框字');
    assert.equal(marks.length, 1, '只成一則');
    assert.ok(Math.abs(marks[0].box[1] - y0) <= 3, `框的頂要在按下的位置 ${y0.toFixed(1)}，實際 ${marks[0].box[1]}`);
  } finally { await page.close(); await service.stop(); }
});

test('C-116 送出後：跨塊的框，截圖的取樣點顏色對（灰底 200）、框是紅的（整頁截圖不測）', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0;background:rgb(200,200,200)"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'cross.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    // 記下上傳的截圖（upload 用 PUT /api/shot/ 送 PNG 的 Blob）
    await page.evaluate(`(() => { window.__shots = []; const f = window.fetch; window.fetch = (u, o) => { if (String(u).includes('/api/shot/') && o && o.body instanceof Blob) window.__shots.push(o.body); return f(u, o); }; })()`);
    const tiles = (await page.evaluate(DOC)).files[0].pages[0].tiles;
    assert.ok(tiles.length >= 2, `要有兩塊以上（實際 ${tiles.length}）`);
    // 捲到第 2 塊的起點在畫面中間：兩塊的交界在畫面中央
    await page.evaluate(`(() => { const st = document.getElementById('stage'); const s = document.querySelector('#sheet canvas').getBoundingClientRect().width / 2560; st.scrollTop = document.getElementById('sheet').offsetTop + ${tiles[1].y} * s - st.clientHeight / 2; })()`);
    await page.waitFor(ALL_VISIBLE_DRAWN);
    const pt = await page.evaluate(`(() => { const cs = [...document.querySelectorAll('#sheet canvas')]; const a = cs[0].getBoundingClientRect(); const b = cs[1].getBoundingClientRect(); return { x: a.left + a.width * 0.3, mid: b.top, top: b.top - 60, bottom: b.top + 60 }; })()`);
    await page.mouse('mouseMoved', pt.x, pt.top, 0);
    await page.mouse('mousePressed', pt.x, pt.top);
    await page.mouse('mouseMoved', pt.x + 80, pt.bottom);
    await page.mouse('mouseReleased', pt.x + 80, pt.bottom);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('跨塊框');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#list').textContent.includes('跨塊框')");
    await page.evaluate("document.getElementById('send').click()");
    await page.waitFor("document.querySelector('#confirm:not([hidden])') !== null");
    await page.evaluate("[...document.querySelectorAll('#confirm:not([hidden]) button')].find(b => b.textContent.trim() === '送出').click()");
    await page.waitFor("document.querySelector('#status').textContent.includes('已送出')", 30000);
    // 截圖裡找紅框（四邊都在圖內的那張）；取樣框的內側點
    const res = await page.evaluate(`(async () => {
      const out = { found: false, red: 0, sample: null };
      for (const b of window.__shots) {
        const bmp = await createImageBitmap(b);
        const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
        const x = c.getContext('2d'); x.drawImage(bmp, 0, 0); bmp.close();
        const d = x.getImageData(0, 0, c.width, c.height).data;
        let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1, n = 0;
        for (let y = 0; y < c.height; y++) for (let xx = 0; xx < c.width; xx++) {
          const i = (y * c.width + xx) * 4;
          if (d[i] > 180 && d[i + 1] < 120 && d[i + 2] < 120) { n++; if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        }
        out.red += n;
        if (n && y0 > 0 && y1 < c.height - 1 && x0 > 0 && x1 < c.width - 1) {
          const mx = Math.round((x0 + x1) / 2), my = Math.round((y0 + y1) / 2);
          const i = (my * c.width + mx) * 4;
          out.found = true; out.sample = [d[i], d[i + 1], d[i + 2]];
        }
      }
      return out;
    })()`);
    assert.ok(res.found, `截圖裡找不到四邊都在圖內的紅框（紅色像素 ${res.red}）`);
    assert.ok(res.red > 100, `框要是紅的（紅色像素 ${res.red}）`);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(res.sample[k] - 200) <= 3, `框內取樣點要是灰底 200（實際 ${res.sample}）`);
  } finally { await page.close(); await service.stop(); }
});

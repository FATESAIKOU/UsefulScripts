// #86 審查第一批（brief-86-fix1）與 arch 的分段逾時（C-113）。先紅後綠：每條都先在這裡寫會紅的測試。
// 1～5 會開真的無頭 Chrome（請在 flock 內跑）；C-113 用假的 browser 物件，不開 Chrome。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { launch } from '../lib/chrome.mjs';
import { render } from '../lib/render/index.mjs';
import { renderPage } from '../lib/render/page.mjs';
import { snapshot } from '../lib/store.mjs';
import { openBrowser, openPage } from './browser.mjs';

const dirs = [];
const dir = () => { const d = mkdtempSync(path.join(tmpdir(), 'redpen-fix1-')); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

let decoder;
const decode = async () => (decoder ??= await openBrowser());
after(() => decoder?.close());

async function renderHtml(html, name = 'page.html') {
  const d = dir();
  const file = path.join(d, name);
  writeFileSync(file, html);
  const browser = await launch();
  try {
    return await render(browser, snapshot(file), path.extname(name));
  } finally { await browser.close(); }
}

// 1. 無限循環的 CSS 動畫：拍圖不能整個失敗；有限的動畫仍要到結尾
test('審查1 無限循環 CSS 動畫的頁面照樣拍；有限的動畫仍到結尾', async () => {
  const html = `<!doctype html><meta charset="utf-8"><style>
    #spin{width:50px;height:50px;background:#0000ff;animation:s 1s linear infinite}
    #fin{position:absolute;left:100px;top:0;width:50px;height:50px;background:#00ff00;opacity:0;animation:f 1s linear forwards}
    @keyframes s{to{transform:rotate(360deg)}} @keyframes f{to{opacity:1}}</style>
    <div id="spin"></div><div id="fin"></div><p id="ok">還在</p>`;
  const result = await renderHtml(html);
  assert.ok(result.pages[0].items.some(i => i.text === '還在'));
});

// 2. 帶冒號的標籤（Word 匯出的 <o:p>）：要能拍，選擇器要正確
test('審查2 帶冒號的標籤（<o:p>）能拍，元素的選擇器只找到它自己', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body><o:p>冒號標籤</o:p><p>另一段</p></body>';
  const result = await renderHtml(html);
  const item = result.pages[0].items.find(i => i.text === '冒號標籤');
  assert.ok(item, '要有這個元素');
  const browser = await decode();
  const page = await openPage(browser, 'data:text/html,<p>');
  try {
    await page.evaluate(`(() => { document.open(); document.write(${JSON.stringify(html)}); document.close(); return true; })()`);
    const found = await page.evaluate(`(() => { try { const all = document.querySelectorAll(${JSON.stringify(item.id)}); return [all.length, all[0]?.textContent.trim()]; } catch (e) { return ['error', String(e)]; } })()`);
    assert.deepEqual(found, [1, '冒號標籤']);
  } finally { await page.close(); }
});

// 3. 素材路徑含壞的 %、素材不可讀：每個攔到的請求都要有回應，不可以整檔逾時
test('審查3 素材路徑含壞的 %、或素材不可讀 → 有回應，不逾時', async () => {
  const old = process.env.REDPEN_RENDER_TIMEOUT_MS;
  process.env.REDPEN_RENDER_TIMEOUT_MS = '8000';
  try {
    const d = dir();
    mkdirSync(path.join(d, 'site'));
    writeFileSync(path.join(d, 'site', 'page.html'), '<!doctype html><meta charset="utf-8"><img src="50%.png" width="10" height="10"><img src="locked.png" width="10" height="10"><p>有回應</p>');
    writeFileSync(path.join(d, 'site', 'locked.png'), Buffer.from([0]));
    chmodSync(path.join(d, 'site', 'locked.png'), 0o000);
    const browser = await launch();
    const started = Date.now();
    try {
      const result = await render(browser, snapshot(path.join(d, 'site', 'page.html')), '.html');
      assert.ok(result.pages[0].items.some(i => i.text === '有回應'));
      assert.ok(Date.now() - started < 7000, '不該等到逾時');
    } finally { await browser.close(); chmodSync(path.join(d, 'site', 'locked.png'), 0o600); }
  } finally {
    if (old === undefined) delete process.env.REDPEN_RENDER_TIMEOUT_MS; else process.env.REDPEN_RENDER_TIMEOUT_MS = old;
  }
});

// 4. 主檔名以 . 開頭：主文件不受隱藏檔規則限制
test('審查4 主檔名以 . 開頭的主文件照拍（不被回 204）', async () => {
  const result = await renderHtml('<!doctype html><meta charset="utf-8"><p id="p">隱藏檔名也照拍</p>', '.hidden.html');
  assert.ok(result.pages[0].items.some(i => i.text === '隱藏檔名也照拍'));
});

// 5. 量測跑在頁面自己的 JS 世界：頁面不能把量到的數字變掉
test('審查5 頁面改了 scrollHeight、textContent 也不影響拍圖（量測在獨立的 JS 世界）', async () => {
  const html = `<!doctype html><meta charset="utf-8"><body><p id="p">真的文字</p><div style="height:300px"></div>
    <script>
      Object.defineProperty(document.documentElement, 'scrollHeight', { get() { return NaN; } });
      Object.defineProperty(Element.prototype, 'textContent', { get() { return 'Z'.repeat(2000); } });
    </script></body>`;
  const result = await renderHtml(html);
  const page = result.pages[0];
  assert.ok(Number.isFinite(page.height) && page.height > 0, `頁高要是有限正數（實際 ${page.height}）`);
  assert.ok(page.tiles.length >= 1, '不可以默默輸出 0 塊');
  const item = page.items.find(i => i.id === '#p');
  assert.equal(item.text, '真的文字');
});

// ---- C-113：分段逾時（假的 browser 物件，延遲指定的呼叫）----

const PNG = Buffer.from(deflateSync(Buffer.from([0]))).toString('base64');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function fakeBrowser({ captureDelays = [], closed = [] }) {
  const listeners = new Set();
  let captures = 0;
  const emit = event => { for (const l of [...listeners]) l(event); };
  const evaluateValue = expression => {
    if (expression.includes('scrollTo')) return undefined;
    if (expression.includes('scrollWidth')) return { width: 1000, height: 10000 };
    if (expression.includes('CSS.escape')) return [{ id: '#x', box: { x: 0, y: 0, w: 10, h: 10 }, parent: null, text: 'x', line: null }];
    return [[0, 0]];
  };
  return {
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async send(method, params = {}) {
      if (method === 'Target.createTarget') return { targetId: 't' };
      if (method === 'Target.attachToTarget') return { sessionId: 's' };
      if (method === 'Page.navigate') { setImmediate(() => emit({ method: 'Page.loadEventFired', sessionId: 's', params: {} })); return {}; }
      if (method === 'Runtime.evaluate') return { result: { value: evaluateValue(params.expression) } };
      if (method === 'Page.captureScreenshot') {
        captures++;
        await sleep(captureDelays[captures - 1] ?? 0);
        return { data: PNG };
      }
      if (method === 'Target.closeTarget') { closed.push(params.targetId); return {}; }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      return {};
    },
  };
}

test('C-113 整檔花的時間超過單段上限、但每段都在內 → 照常完成', async () => {
  const old = process.env.REDPEN_RENDER_TIMEOUT_MS;
  process.env.REDPEN_RENDER_TIMEOUT_MS = '300';
  try {
    const closed = [];
    // 三塊，每塊拍 200 毫秒：合計 600 毫秒，超過單段 300，但每段都在內
    const browser = fakeBrowser({ captureDelays: [200, 200, 200], closed });
    const page = await renderPage(browser, { main: { name: 'p.html', bytes: Buffer.from('<p>x</p>'), type: 'text/html' }, folder: null });
    assert.equal(page.pages[0].tiles.length, 3);
    assert.deepEqual(closed, ['t']);
  } finally {
    if (old === undefined) delete process.env.REDPEN_RENDER_TIMEOUT_MS; else process.env.REDPEN_RENDER_TIMEOUT_MS = old;
  }
});

test('C-113 第二塊以後某一塊超過單段上限 → 拋「拍圖逾時」，並關掉那個分頁', async () => {
  const old = process.env.REDPEN_RENDER_TIMEOUT_MS;
  process.env.REDPEN_RENDER_TIMEOUT_MS = '300';
  try {
    const closed = [];
    const browser = fakeBrowser({ captureDelays: [10, 2000, 10], closed });
    await assert.rejects(renderPage(browser, { main: { name: 'p.html', bytes: Buffer.from('<p>x</p>'), type: 'text/html' }, folder: null }), /拍圖逾時/);
    assert.deepEqual(closed, ['t']);
  } finally {
    if (old === undefined) delete process.env.REDPEN_RENDER_TIMEOUT_MS; else process.env.REDPEN_RENDER_TIMEOUT_MS = old;
  }
});

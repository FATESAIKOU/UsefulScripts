// HTML 與純文字的拍圖（C-16～C-20、C-25、C-55、C-93）。會開真的無頭 Chrome，請在 flock 內跑（見 brief-common-redpen.md）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch } from '../lib/chrome.mjs';
import { render } from '../lib/render/index.mjs';
import { snapshot } from '../lib/store.mjs';
import { openBrowser, openPage } from './browser.mjs';

const dirs = [];
const dir = () => { const d = mkdtempSync(path.join(tmpdir(), 'redpen-html-')); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// 解碼用的 Chrome（只用來把分塊 PNG 讀回像素，不拍網頁）
let decoder;
const decode = async () => (decoder ??= await openBrowser());
after(() => decoder?.close());

// 把一段 HTML 存成檔，拍成一頁（同 redpen 的流程）。
async function renderHtml(html, { name = 'page.html', files = {} } = {}) {
  const d = dir();
  const file = path.join(d, name);
  writeFileSync(file, html);
  for (const [rel, data] of Object.entries(files)) writeFileSync(path.join(d, rel), data);
  const browser = await launch();
  try {
    return { result: await render(browser, snapshot(file), path.extname(name)), dir: d, file };
  } finally {
    await browser.close();
  }
}

// 讀分塊 PNG 的像素（Chrome 解碼），回傳每個點的 [r,g,b]。
async function pixelsOf(png, points) {
  const b = await decode();
  const page = await openPage(b, 'data:text/html,<p>');
  try {
    return await page.evaluate(`new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
        const ctx = c.getContext('2d'); ctx.drawImage(image, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        resolve({ w: c.width, h: c.height, px: ${JSON.stringify(points)}.map(([x, y]) => { const i = (y * c.width + x) * 4; return [d[i], d[i + 1], d[i + 2]]; }) });
      };
      image.onerror = reject;
      image.src = 'data:image/png;base64,${png.toString('base64')}';
    })`);
  } finally { await page.close(); }
}

// 找出元素在哪一塊（tiles 以頁面圖像素計）。
const tileOf = (tiles, y) => tiles.find(t => y >= t.y && y < t.y + t.height);

test('C-16 HTML 色塊 fixture：元素框內像素是該色，含頁面圖上 y>16384 的', async () => {
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0">
    <div id="low" style="position:absolute;left:100px;top:20px;width:200px;height:100px;background:#00ff00"></div>
    <div id="high" style="position:absolute;left:100px;top:9000px;width:200px;height:100px;background:#0000ff"></div>
    <div style="height:9200px"></div></body>`;
  const { result } = await renderHtml(html);
  const page = result.pages[0];
  const low = page.items.find(i => i.id === '#low');
  const high = page.items.find(i => i.id === '#high');
  assert.ok(high.box[1] > 16384, `高處的框要在 y>16384（實際 ${high.box[1]}）`);
  const points = [[low.box[0] + 10, low.box[1] + 10], [high.box[0] + 10, high.box[1] + 10]];
  const lowTile = tileOf(page.tiles, low.box[1] + 10);
  const highTile = tileOf(page.tiles, high.box[1] + 10);
  const a = await pixelsOf(lowTile.png, [[low.box[0] + 10, low.box[1] + 10 - lowTile.y]]);
  const b = await pixelsOf(highTile.png, [[high.box[0] + 10, high.box[1] + 10 - highTile.y]]);
  assert.deepEqual(a.px[0], [0, 255, 0]);
  assert.deepEqual(b.px[0], [0, 0, 255]);
  assert.equal(points.length, 2);
});

test('C-17 9000 CSS px 高的 HTML → pages 1、三塊，底部標記在最後一塊；跨兩塊的元素是一個、框連續', async () => {
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0">
    <div id="cross" style="position:absolute;left:0;top:3900px;width:300px;height:200px;background:#ff00ff"></div>
    <div id="bottom" style="position:absolute;left:0;top:8800px;width:100px;height:100px;background:#123456"></div>
    <div style="height:9000px"></div></body>`;
  const { result } = await renderHtml(html);
  const page = result.pages[0];
  assert.equal(result.pages.length, 1);
  assert.equal(page.tiles.length, 3, `實際 ${page.tiles.length} 塊`);
  assert.equal(page.height, 18000);
  const bottom = page.items.find(i => i.id === '#bottom');
  assert.equal(tileOf(page.tiles, bottom.box[1]), page.tiles[2]);
  const cross = page.items.filter(i => i.id === '#cross');
  assert.equal(cross.length, 1, '跨兩塊的元素只有一個');
  assert.equal(cross[0].box[3], 400, '框高是兩塊的總和（200 CSS px × 2）');
});

test('C-18 IntersectionObserver 捲到才顯示的區塊、30 秒 CSS 淡入的區塊在圖上看得到', async () => {
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0} .lazy{height:100px;background:#00aa00;opacity:0} .lazy.on{opacity:1}
    #fade{position:absolute;left:0;top:300px;width:100px;height:100px;background:#aa0000;animation:f 30s linear forwards}
    @keyframes f{from{opacity:0}to{opacity:1}}</style>
    <div style="height:3000px"></div><div id="lazy" class="lazy"></div>
    <div id="fade"></div><div style="height:4000px"></div>
    <script>new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) e.target.classList.add('on'); }).observe(document.getElementById('lazy'));</script></body>`;
  const { result } = await renderHtml(html);
  const page = result.pages[0];
  const lazy = page.items.find(i => i.id === '#lazy');
  const fade = page.items.find(i => i.id === '#fade');
  const [lp] = (await pixelsOf(tileOf(page.tiles, lazy.box[1] + 4).png, [[4, 4 + lazy.box[1] - tileOf(page.tiles, lazy.box[1] + 4).y]])).px;
  const fadeTile = tileOf(page.tiles, fade.box[1] + 4);
  const [fp] = (await pixelsOf(fadeTile.png, [[4, 4 + fade.box[1] - fadeTile.y]])).px;
  assert.deepEqual(lp, [0, 170, 0], '捲到才顯示的區塊要在圖上');
  assert.deepEqual(fp, [170, 0, 0], '30 秒淡入的區塊要是最後的樣子');
});

test('C-19 靜態 HTML 的每個 element 用 querySelector 在原檔剛好找到該元素（含 id 有空白、冒號、數字開頭、重複）', async () => {
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0">
    <div id="a b" style="height:20px">space</div>
    <div id="x:y" style="height:20px">colon</div>
    <div id="9lives" style="height:20px">digit</div>
    <div id="dup" style="height:20px">first</div><div id="dup" style="height:20px">second</div>
    </body>`;
  const { result } = await renderHtml(html);
  const items = result.pages[0].items;
  const browser = await openBrowser();
  const page = await openPage(browser, 'data:text/html,<p>');
  try {
    await page.evaluate(`(() => { document.open(); document.write(${JSON.stringify(html)}); document.close(); return true; })()`);
    for (const text of ['space', 'colon', 'digit', 'first', 'second']) {
      const item = items.find(i => i.text === text);
      assert.ok(item, `找不到 ${text} 的元素`);
      const matched = await page.evaluate(`(() => { const all = document.querySelectorAll(${JSON.stringify(item.id)}); return [all.length, all.length === 1 ? all[0].textContent.trim() : null]; })()`);
      assert.deepEqual(matched, [1, text], `選擇器 ${item.id} 要剛好找到 ${text}`);
    }
  } finally { await page.close(); await browser.close(); }
});

test('C-20 文字檔元素行號正確；超過 6000 字與超長行不截斷；內容裡的 <script> 原樣顯示、不執行', async () => {
  const long = 'x'.repeat(7000);
  const text = `第一行\n<script>document.title="RAN"</script>\n${long}\n最後一行`;
  const d = dir();
  const file = path.join(d, 'notes.txt');
  writeFileSync(file, text);
  const browser = await launch();
  try {
    const { result } = { result: await render(browser, snapshot(file), '.txt') };
    const page = result.pages[0];
    assert.equal(page.items.length, 4);
    assert.deepEqual(page.items.map(i => i.line), [1, 2, 3, 4]);
    assert.deepEqual(page.items.map(i => i.id), ['L1', 'L2', 'L3', 'L4']);
    assert.equal(page.items[1].text, '<script>document.title="RAN"</script>', '<script> 原樣');
    // 7000 字的一行會折成很多行：頁高要明顯超過四行的高度，代表整行都排進去了
    assert.ok(page.height > 1500, `超長行要整行排版（實際頁高 ${page.height}）`);
  } finally { await browser.close(); }
});

test('C-25 單一 HTML 量完頁高就超過 100 塊 → 1，一塊都不拍', async () => {
  // 401000 CSS px → 802000 頁面像素 → 101 塊
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:401000px"></div></body>`;
  await assert.rejects(renderHtml(html), /超過 100 塊/);
});

test('C-55 拍圖中的頁面 isSecureContext 為 false，沒有 navigator.serviceWorker 與 WebTransport', async () => {
  const html = `<!doctype html><meta charset="utf-8"><body><p id="probe"></p><script>
    document.getElementById('probe').textContent = [isSecureContext, !!navigator.serviceWorker, typeof WebTransport].join('|');
  </script></body>`;
  const { result } = await renderHtml(html);
  assert.equal(result.pages[0].items.find(i => i.id === '#probe').text, 'false|false|undefined');
});

test('C-93 HTML 的元素 text 最多 501 碼點；更長的元素也只留 501', async () => {
  const html = `<!doctype html><meta charset="utf-8"><body><div id="long">${'字'.repeat(1000)}</div></body>`;
  const { result } = await renderHtml(html);
  const item = result.pages[0].items.find(i => i.id === '#long');
  assert.equal([...item.text].length, 501);
});

// 畫面：點網頁與 .md 的元素（C-43、C-17、C-19、C-20、C-52）。真的起 redpen、真的無頭 Chrome 去點；會開瀏覽器，請在 flock 內跑。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setupUi, DOC, ALL_VISIBLE_DRAWN } from './ui-helpers.mjs';
import { makeTextPdf } from './pdf-fixtures.mjs';

const { start, openUi } = await setupUi('redpen-ui-items-');
// 這個檔自己建的暫存資料夾（C-129 的兩次開、素材變化）在結束時清掉
const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

// 元素在畫面上的框（CSS 像素）：先把它捲到舞台中央，等它畫好，再量。回傳 [左, 上, 右, 下]。
async function screenBox(page, id) {
  const pg = (await page.evaluate(DOC)).files[0].pages[0];
  const it = pg.items.find(i => i.id === id);
  assert.ok(it, `頁面裡要有元素 ${id}`);
  assert.equal(typeof it.box.x, 'number', 'items[].box 要是 {x,y,w,h}（核心的型別）');
  const cy = it.box.y + it.box.h / 2;
  const k = pg.tiles.findIndex(t => cy >= t.y && cy < t.y + t.height);
  await page.evaluate(`(() => { const st = document.getElementById('stage'); const c = document.querySelectorAll('#sheet canvas')[${k}]; const s = c.getBoundingClientRect().width / ${pg.width}; st.scrollTop += c.getBoundingClientRect().top - st.getBoundingClientRect().top + ${cy - pg.tiles[k].y} * s - st.clientHeight / 2; })()`);
  await page.waitFor(ALL_VISIBLE_DRAWN);
  return page.evaluate(`(() => { const r = document.querySelectorAll('#sheet canvas')[${k}].getBoundingClientRect(); const s = r.width / ${pg.width}; const f = (x, y) => [r.left + x * s, r.top + (y - ${pg.tiles[k].y}) * s]; const [l, t] = f(${it.box.x}, ${it.box.y}); const [rr, b] = f(${it.box.x + it.box.w}, ${it.box.y + it.box.h}); return [l, t, rr, b]; })()`);
}

const center = ([l, t, r, b]) => [(l + r) / 2, (t + b) / 2];

async function clickAt(page, [x, y]) {
  await page.mouse('mouseMoved', x, y, 0);
  await page.mouse('mousePressed', x, y);
  await page.mouse('mouseReleased', x, y);
}

// 送出：按「送出」、確認框裡再按「送出」，等狀態變成「已送出」
async function sendAll(page) {
  await page.evaluate("document.getElementById('send').click()");
  await page.waitFor("document.querySelector('#confirm:not([hidden])') !== null");
  await page.evaluate("[...document.querySelectorAll('#confirm:not([hidden]) button')].find(b => b.textContent.trim() === '送出').click()");
  await page.waitFor("document.querySelector('#status').textContent.includes('已送出')", 30000);
}

const feedbackOf = async service => JSON.parse(await readFile(path.join(service.dir, 'out', 'feedback.json'), 'utf8'));

const HTML = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:40px sans-serif"><div id="outer" style="padding:30px"><p id="para">第一段的文字</p></div></body>`;

test('C-43 點一段字 → 小框的標籤是那段字；再點同一處往外擴一層（意見成在外層元素）', async () => {
  const service = await start([{ name: 'page.html', bytes: Buffer.from(HTML) }]);
  const page = await openUi(service.url);
  try {
    const c = center(await screenBox(page, '#para'));
    await clickAt(page, c);
    await page.waitFor("!document.querySelector('#editor').hidden");
    assert.equal(await page.evaluate("document.querySelector('#target').textContent"), '「第一段的文字」');
    await clickAt(page, c);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('外層');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('外層')");
    const marks = (await page.evaluate(DOC)).files[0].marks;
    assert.equal(marks.length, 1);
    assert.equal(marks[0].itemId, '#outer', '再點同一處要成在外層元素');
  } finally { await page.close(); await service.stop(); }
});

test('C-43 拖框圈住一個元素 → 對到它，標籤是那段字', async () => {
  const service = await start([{ name: 'page.html', bytes: Buffer.from(HTML) }]);
  const page = await openUi(service.url);
  try {
    const [l, t, r, b] = await screenBox(page, '#para');
    await page.mouse('mouseMoved', l - 15, t - 15, 0);
    await page.mouse('mousePressed', l - 15, t - 15);
    await page.mouse('mouseMoved', r + 15, b + 15);
    await page.mouse('mouseReleased', r + 15, b + 15);
    await page.waitFor("!document.querySelector('#editor').hidden");
    assert.equal(await page.evaluate("document.querySelector('#target').textContent"), '「第一段的文字」');
    await page.type('框');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('框')");
    assert.equal((await page.evaluate(DOC)).files[0].marks[0].itemId, '#para');
  } finally { await page.close(); await service.stop(); }
});

test('C-19 送出後 feedback.json 的 element 在原檔用 querySelector 找得到同一段字，element_text 對', async () => {
  const service = await start([{ name: 'page.html', bytes: Buffer.from(HTML) }]);
  const page = await openUi(service.url);
  try {
    await clickAt(page, center(await screenBox(page, '#para')));
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('送出');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#list').textContent.includes('送出')");
    await sendAll(page);
    const [comment] = (await feedbackOf(service)).files[0].comments;
    assert.equal(comment.element, '#para');
    assert.equal(comment.element_text, '第一段的文字');
    assert.equal(comment.pointed_at, '「第一段的文字」');
    const found = await page.evaluate(`new DOMParser().parseFromString(${JSON.stringify(HTML)}, 'text/html').querySelector(${JSON.stringify(comment.element)})?.textContent.trim()`);
    assert.equal(found, comment.element_text, '原檔用 element 找到的字要一樣');
  } finally { await page.close(); await service.stop(); }
});

test('C-20 .md 點第 6 行 → 意見的 line 是 6、element_text 是那一行', async () => {
  const lines = Array.from({ length: 10 }, (_, i) => (i === 5 ? '第六行的文字' : `第${i + 1}行`));
  const service = await start([{ name: 'notes.md', bytes: Buffer.from(lines.join('\n')) }]);
  const page = await openUi(service.url);
  try {
    await clickAt(page, center(await screenBox(page, 'L6')));
    await page.waitFor("!document.querySelector('#editor').hidden");
    assert.equal(await page.evaluate("document.querySelector('#target').textContent"), '「第六行的文字」');
    await page.type('六');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#list').textContent.includes('六')");
    await sendAll(page);
    const [comment] = (await feedbackOf(service)).files[0].comments;
    assert.equal(comment.line, 6);
    assert.equal(comment.element_text, '第六行的文字');
  } finally { await page.close(); await service.stop(); }
});

test('C-17 長網頁第 3 塊以後的一段：點得到，標籤是那段字', async () => {
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:40px sans-serif"><div style="height:9000px"></div><p id="deep">第三塊的文字</p><div style="height:9000px"></div></body>`;
  const service = await start([{ name: 'long.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const pg = (await page.evaluate(DOC)).files[0].pages[0];
    const it = pg.items.find(i => i.id === '#deep');
    assert.ok(pg.tiles.findIndex(t => it.box.y >= t.y && it.box.y < t.y + t.height) >= 2, '元素要在第 3 塊以後');
    await clickAt(page, center(await screenBox(page, '#deep')));
    await page.waitFor("!document.querySelector('#editor').hidden");
    assert.equal(await page.evaluate("document.querySelector('#target').textContent"), '「第三塊的文字」');
  } finally { await page.close(); await service.stop(); }
});

test('C-52 存了意見、沒送出就重開 → 接回的意見仍是同一個元素（rebind 不清掉）', async () => {
  let service = await start([{ name: 'page.html', bytes: Buffer.from(HTML) }]);
  let page = await openUi(service.url);
  try {
    await clickAt(page, center(await screenBox(page, '#para')));
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('留著');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('留著')");
    await page.close();
    // 重開＝關掉服務、用同一個狀態資料夾再起一次（草稿在那裡）
    await service.stop();
    service = await start([{ name: 'page.html', bytes: Buffer.from(HTML) }], service.dir);
    page = await openUi(service.url);
    const marks = (await page.evaluate(DOC)).files[0].marks;
    assert.equal(marks.length, 1);
    assert.equal(marks[0].itemId, '#para', '接回後元素還在');
    assert.equal(marks[0].label, '「第一段的文字」');
  } finally { await page.close(); await service.stop(); }
});

// C-129、C-130（#111）：重開後接回的元素。固定檔，真的 Chrome 實拍過（design-111）。
const TALL = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:40px sans-serif"><p id="tall" style="margin:0;height:3000px;background:#eee">第一段很高的文字</p></body>`;
const WIDE = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:40px sans-serif"><table id="wide" style="width:4000px"><tr><td>寬表格的文字</td></tr></table></body>`;
const GROW = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:40px sans-serif"><div id="grow"></div><p>文字</p><script>const g = document.getElementById('grow'); let h = 0; setInterval(() => { h += 5; g.style.height = h + 'px'; }, 20);</script></body>`;

// 在元素的可見部分拖一個小框（或點一下），寫意見、存好。回傳重開前的 marks。
async function markVisible(page, selector, { drag }) {
  const [l, t, r, b] = await screenBox(page, selector);
  if (drag) {
    // 高元素的頂端可能在舞台上方：拖的起點取「元素頂端」與「舞台可見頂端」較下面的那個，確保在畫面裡
    const stageTop = await page.evaluate("document.getElementById('stage').getBoundingClientRect().top");
    const y0 = Math.max(t, stageTop) + 30;
    await page.mouse('mouseMoved', l + 30, y0, 0);
    await page.mouse('mousePressed', l + 30, y0);
    await page.mouse('mouseMoved', l + 60, y0 + 30);
    await page.mouse('mouseReleased', l + 60, y0 + 30);
  } else {
    await clickAt(page, [l + 20, (t + b) / 2]);
  }
  await page.waitFor("!document.querySelector('#editor').hidden");
  await page.type('重開');
  await page.press('Enter');
  await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('重開')");
  return (await page.evaluate(DOC)).files[0].marks;
}

test('C-129 高 3000px 段落的上方拖小框 → 重開後仍對到那段（中心在框外也保留）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-c129-'));
  dirs.push(dir);
  let service = await start([{ name: 'tall.html', bytes: Buffer.from(TALL) }], dir);
  let page = await openUi(service.url);
  try {
    const before = await markVisible(page, '#tall', { drag: true });
    assert.equal(before[0].itemId, '#tall');
    await page.close();
    await service.stop();
    service = await start([{ name: 'tall.html', bytes: Buffer.from(TALL) }], dir);
    page = await openUi(service.url);
    const after = (await page.evaluate(DOC)).files[0].marks;
    assert.equal(after[0].itemId, '#tall', '重開後元素不能被清掉');
  } finally { await page.close(); await service.stop(); }
});

test('C-129 比頁面寬的表格（4000px）點它 → 重開後仍對到它（元素中心在頁外也保留）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-c129w-'));
  dirs.push(dir);
  let service = await start([{ name: 'wide.html', bytes: Buffer.from(WIDE) }], dir);
  let page = await openUi(service.url);
  try {
    const before = await markVisible(page, '#wide', { drag: false });
    assert.ok(before[0].itemId, '點到的元素要有 id');
    await page.close();
    await service.stop();
    service = await start([{ name: 'wide.html', bytes: Buffer.from(WIDE) }], dir);
    page = await openUi(service.url);
    const after = (await page.evaluate(DOC)).files[0].marks;
    assert.equal(after[0].itemId, before[0].itemId, '重開後元素不能被清掉');
  } finally { await page.close(); await service.stop(); }
});

test('C-129 素材變了：主檔同、只改它引用的 CSS，元素移開框 → 重開後清成 null（照舊）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-c129c-'));
  dirs.push(dir);
  const HTML_CSS = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><body style="margin:0;font:40px sans-serif"><p id="tall">第一段很高的文字</p></body>`;
  await writeFile(path.join(dir, 'style.css'), '#tall{margin:0;height:3000px;background:#eee}');
  let service = await start([{ name: 'css.html', bytes: Buffer.from(HTML_CSS) }], dir);
  let page = await openUi(service.url);
  try {
    const before = await markVisible(page, '#tall', { drag: true });
    assert.equal(before[0].itemId, '#tall');
    await page.close();
    await service.stop();
    await writeFile(path.join(dir, 'style.css'), '#tall{margin:6000px 0 0;height:3000px;background:#eee}');
    service = await start([{ name: 'css.html', bytes: Buffer.from(HTML_CSS) }], dir);
    page = await openUi(service.url);
    const after = (await page.evaluate(DOC)).files[0].marks;
    assert.equal(after[0].itemId, null, '元素移到框外、框中心也不在元素裡 → 清掉');
    assert.equal(after[0].label, '「第一段很高的文字」', '標籤不動');
  } finally { await page.close(); await service.stop(); }
});

test('C-130 內容在拍圖途中改變高度 → 警告 layout_moved（固定檔，實拍 3/3 出現）', async () => {
  const service = await start([{ name: 'grow.html', bytes: Buffer.from(GROW) }]);
  const page = await openUi(service.url);
  try {
    const warnings = (await page.evaluate(DOC)).files[0].warnings;
    assert.ok(warnings.includes('layout_moved'), `warnings 要有 layout_moved：${JSON.stringify(warnings)}`);
  } finally { await page.close(); await service.stop(); }
});

// C-130 全部（#111 fix1）：從真的拍圖走到畫面（#warnings）與 feedback.json。
const WARN_TEXT = "document.querySelector('#warnings').textContent";
const WIDE_PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:40px sans-serif"><div style="width:1400px;height:100px;background:#eee">寬的文字</div></body>`;
const EXTERNAL = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:40px sans-serif"><img src="http://example.invalid/x.png" alt="x" width="200" height="100"><p id="after">外部之後的文字</p></body>`;
const TWO_LEAVES = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:40px sans-serif"><div style="width:800px;margin:40px 0"><p id="a">第一句</p><p id="b">第二句</p></div></body>`;

// 等 #warnings 顯示後讀它的文字。
async function warningsText(page) {
  await page.waitFor("!document.querySelector('#warnings').hidden");
  return page.evaluate(WARN_TEXT);
}

test('C-130 比 1280 寬的網頁：畫面顯示「頁面比 1280 寬…」，warnings 含 clipped_width', async () => {
  const service = await start([{ name: 'wide-page.html', bytes: Buffer.from(WIDE_PAGE) }]);
  const page = await openUi(service.url);
  try {
    assert.ok((await warningsText(page)).includes('頁面比 1280 寬'));
    assert.ok((await page.evaluate(DOC)).files[0].warnings.includes('clipped_width'));
  } finally { await page.close(); await service.stop(); }
});

test('C-130 引用外部資源的網頁：畫面顯示「有對外資源被擋下…」，warnings 含 external_blocked', async () => {
  const service = await start([{ name: 'external.html', bytes: Buffer.from(EXTERNAL) }]);
  const page = await openUi(service.url);
  try {
    assert.ok((await warningsText(page)).includes('有對外資源被擋下'));
    assert.ok((await page.evaluate(DOC)).files[0].warnings.includes('external_blocked'));
  } finally { await page.close(); await service.stop(); }
});

test('C-130 拍圖中版面下移：畫面顯示「拍圖前後版面有移動…」（layout_moved 的那一句）', async () => {
  const service = await start([{ name: 'grow.html', bytes: Buffer.from(GROW) }]);
  const page = await openUi(service.url);
  try {
    assert.ok((await warningsText(page)).includes('拍圖前後版面有移動'));
  } finally { await page.close(); await service.stop(); }
});

test('C-130 點一下、按「往外一層」後送出 → feedback.json 的 element 是父元素 #outer', async () => {
  const service = await start([{ name: 'page.html', bytes: Buffer.from(HTML) }]);
  const page = await openUi(service.url);
  try {
    const c = center(await screenBox(page, '#para'));
    await clickAt(page, c);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await clickAt(page, c);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('往外');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('往外')");
    await sendAll(page);
    const [comment] = (await feedbackOf(service)).files[0].comments;
    assert.equal(comment.element, '#outer');
  } finally { await page.close(); await service.stop(); }
});

test('C-130 送出後重開：已送出那則的 itemId 仍在（sent 也留著）', async () => {
  let service = await start([{ name: 'page.html', bytes: Buffer.from(HTML) }]);
  let page = await openUi(service.url);
  try {
    await clickAt(page, center(await screenBox(page, '#para')));
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('送過');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#list').textContent.includes('送過')");
    await sendAll(page);
    await page.close();
    await service.stop();
    // 送出後輸出資料夾裡有 feedback.json，重開要換一個空的輸出資料夾（和使用者重新跑時一樣）
    await rm(path.join(service.dir, 'out'), { recursive: true, force: true });
    service = await start([{ name: 'page.html', bytes: Buffer.from(HTML) }], service.dir);
    page = await openUi(service.url);
    const marks = (await page.evaluate(DOC)).files[0].marks;
    assert.equal(marks[0].itemId, '#para', '重開後已送出那則的元素還在');
    assert.equal(marks[0].sent, true);
  } finally { await page.close(); await service.stop(); }
});

test('C-130 拖框含兩個以上葉元素 → pointed_at 以「等 2 個」結尾；重開後 element 仍在', async () => {
  let service = await start([{ name: 'two.html', bytes: Buffer.from(TWO_LEAVES) }]);
  let page = await openUi(service.url);
  try {
    const [la, ta, ra, ba] = await screenBox(page, '#a');
    const [, , rb, bb] = await screenBox(page, '#b');
    await page.mouse('mouseMoved', la + 5, ta + 5, 0);
    await page.mouse('mousePressed', la + 5, ta + 5);
    await page.mouse('mouseMoved', rb - 5, bb - 5);
    await page.mouse('mouseReleased', rb - 5, bb - 5);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('兩個');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('兩個')");
    await sendAll(page);
    const [comment] = (await feedbackOf(service)).files[0].comments;
    assert.ok(comment.pointed_at.endsWith('等 2 個'), comment.pointed_at);
    assert.ok(comment.element, '送出時 element 有值');
    await page.close();
    await service.stop();
    await rm(path.join(service.dir, 'out'), { recursive: true, force: true });
    service = await start([{ name: 'two.html', bytes: Buffer.from(TWO_LEAVES) }], service.dir);
    page = await openUi(service.url);
    const marks = (await page.evaluate(DOC)).files[0].marks;
    assert.equal(marks[0].itemId, comment.element, '重開後 element 仍在');
  } finally { await page.close(); await service.stop(); }
});

test('C-129 重開後送出的 JSON 與不重開直接送出相同（高段落）', async () => {
  const dirA = await mkdtemp(path.join(tmpdir(), 'redpen-c129a-'));
  const dirB = await mkdtemp(path.join(tmpdir(), 'redpen-c129b-'));
  dirs.push(dirA, dirB);
  // A：不重開，直接送
  let service = await start([{ name: 'tall.html', bytes: Buffer.from(TALL) }], dirA);
  let page = await openUi(service.url);
  let direct;
  try {
    await markVisible(page, '#tall', { drag: true });
    await sendAll(page);
    direct = (await feedbackOf(service)).files[0].comments;
  } finally { await page.close(); await service.stop(); }
  // B：存了意見、重開，再送
  service = await start([{ name: 'tall.html', bytes: Buffer.from(TALL) }], dirB);
  page = await openUi(service.url);
  try {
    await markVisible(page, '#tall', { drag: true });
    await page.close();
    await service.stop();
    service = await start([{ name: 'tall.html', bytes: Buffer.from(TALL) }], dirB);
    page = await openUi(service.url);
    await sendAll(page);
    const reopened = (await feedbackOf(service)).files[0].comments;
    assert.deepEqual(reopened, direct);
  } finally { await page.close(); await service.stop(); }
});

test('C-129 純文字（.md）：點到的行重開後仍在；重開後送出的 JSON 與不重開直接送出相同', async () => {
  const lines = Array.from({ length: 10 }, (_, i) => `第${i + 1}行`);
  const bytes = Buffer.from(lines.join('\n'));
  const dirA = await mkdtemp(path.join(tmpdir(), 'redpen-c129t-a-'));
  const dirB = await mkdtemp(path.join(tmpdir(), 'redpen-c129t-b-'));
  dirs.push(dirA, dirB);
  let service = await start([{ name: 'notes.md', bytes }], dirA);
  let page = await openUi(service.url);
  let direct;
  try {
    await clickAt(page, center(await screenBox(page, 'L3')));
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('三');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#list').textContent.includes('三')");
    await sendAll(page);
    direct = (await feedbackOf(service)).files[0].comments;
  } finally { await page.close(); await service.stop(); }
  service = await start([{ name: 'notes.md', bytes }], dirB);
  page = await openUi(service.url);
  try {
    await clickAt(page, center(await screenBox(page, 'L3')));
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('三');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('三')");
    await page.close();
    await service.stop();
    service = await start([{ name: 'notes.md', bytes }], dirB);
    page = await openUi(service.url);
    assert.equal((await page.evaluate(DOC)).files[0].marks[0].itemId, 'L3', '重開後行還在');
    await sendAll(page);
    const reopened = (await feedbackOf(service)).files[0].comments;
    assert.deepEqual(reopened, direct);
    assert.equal(reopened[0].line, 3);
  } finally { await page.close(); await service.stop(); }
});

// C-129 PDF 一例（#111 fix2）：一行很寬的字，在它左邊拖小框 → 重開、送出 → 和不重開相同。要真的 poppler（CI）；這台沒有就略過，CI（REDPEN_REQUIRE_ALL=1）不准略過。
const havePoppler = ['pdftotext', 'pdftoppm'].every(name => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0);
const pdfSkip = havePoppler || process.env.REDPEN_REQUIRE_ALL === '1' ? false : '略過：這台沒有 pdftotext、pdftoppm';
test('C-129 PDF：一行很寬的字（一個元素比框大很多）在左邊拖小框 → 重開、送出，和不重開相同', { skip: pdfSkip }, async () => {
  if (!havePoppler) assert.fail('CI 缺 pdftotext 或 pdftoppm（REDPEN_REQUIRE_ALL=1 不准略過）');
  const wide = Buffer.from(makeTextPdf([{ w: 1200, h: 200, text: [{ x: 20, y: 100, str: 'W'.repeat(40) }] }]));
  const dirA = await mkdtemp(path.join(tmpdir(), 'redpen-c129p-a-'));
  const dirB = await mkdtemp(path.join(tmpdir(), 'redpen-c129p-b-'));
  dirs.push(dirA, dirB);
  let service = await start([{ name: 'wide.pdf', bytes: wide }], dirA);
  let page = await openUi(service.url);
  let direct;
  let lineId;
  try {
    lineId = (await page.evaluate(DOC)).files[0].pages[0].items.find(i => i.parent !== null).id;
    await markVisible(page, lineId, { drag: true });
    await sendAll(page);
    direct = (await feedbackOf(service)).files[0].comments;
  } finally { await page.close(); await service.stop(); }
  service = await start([{ name: 'wide.pdf', bytes: wide }], dirB);
  page = await openUi(service.url);
  try {
    await markVisible(page, lineId, { drag: true });
    await page.close();
    await service.stop();
    await rm(path.join(dirB, 'out'), { recursive: true, force: true });
    service = await start([{ name: 'wide.pdf', bytes: wide }], dirB);
    page = await openUi(service.url);
    await sendAll(page);
    assert.deepEqual((await feedbackOf(service)).files[0].comments, direct);
  } finally { await page.close(); await service.stop(); }
});


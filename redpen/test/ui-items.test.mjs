// 畫面：點網頁與 .md 的元素（C-43、C-17、C-19、C-20、C-52）。真的起 redpen、真的無頭 Chrome 去點；會開瀏覽器，請在 flock 內跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setupUi, DOC, ALL_VISIBLE_DRAWN } from './ui-helpers.mjs';

const { start, openUi } = await setupUi('redpen-ui-items-');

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

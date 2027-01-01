// #116 C-136～C-138：小框開著時的 ⌘Z 只復原小框裡打的字。用真的頁面、真的按鍵與真的滑鼠點擊。
// 會開瀏覽器，請在 flock 內跑（見 brief-common-redpen.md）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer } from './fake-server.mjs';
import { openBrowser, openPage, withTimeout } from './browser.mjs';

// 每一條測試的時限：卡住就在 60 秒內失敗，不掛住整組
const t = (name, fn) => test(name, { timeout: 60000 }, fn);

const browser = await openBrowser();
after(() => withTimeout(browser.close(), 15000, '關閉 Chrome').catch(error => console.error(error.message)));

// 一組假服務與一個新分頁；等頁面畫好。測完收掉。
async function scene() {
  const server = await fakeServer({ count: 1 });
  let page;
  try {
    page = await openPage(browser, server.url);
    await page.waitFor("document.querySelectorAll('#files button').length > 0 && document.querySelector('#canvas').dataset.drawn !== undefined");
  } catch (error) {
    await page?.close();
    await server.close();
    throw error;
  }
  return { ...server, page, async done() { await page.close(); await server.close(); } };
}

// 按 Enter 開整頁意見的小框，等它真的顯示出來
async function openBox(page) {
  await page.press('Enter');
  await page.waitFor("document.querySelector('#editor').hidden === false");
}

// 在整頁意見裡打一則字並按 Enter（成一則）
async function addWhole(page, text) {
  await openBox(page);
  await page.type(text);
  await page.press('Enter');
}

// 真的滑鼠點擊：量元素的位置，再送按下與放開
async function clickReal(page, expr) {
  const [x, y] = await page.evaluate(`(() => { const r = (${expr}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  await page.mouse('mouseMoved', x, y, 0);
  await page.mouse('mousePressed', x, y);
  await page.mouse('mouseReleased', x, y);
}

// 送出一個按鍵後，用一次往返確保瀏覽器已處理完（預設動作也在同一個畫格裡做完）。
// 「沒有變化」沒有條件可等，只能這樣定住，再讀狀態。
async function settle(page) {
  await page.evaluate('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
}

const BOX = "document.querySelector('#comment').value";
const CTRL_Z = { modifiers: 2 };
const CTRL_SHIFT_Z = { modifiers: 10 };
const savedWith = text => `document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes(${JSON.stringify(text)})`;

t('C-136 小框開著，焦點在框內：⌘Z 只復原打的字，⌘⇧Z 重做；框與已存意見不變', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '甲');
    await s.page.waitFor(savedWith('甲'));
    await openBox(s.page);
    await s.page.type('乙丙');
    await s.page.waitFor(`${BOX} === '乙丙'`);
    await s.page.press('z', CTRL_Z);
    await s.page.waitFor(`${BOX} === ''`);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), false, '小框不該關');
    await s.page.press('z', CTRL_SHIFT_Z);
    await s.page.waitFor(`${BOX} === '乙丙'`);
    assert.deepEqual(s.state.files[0].marks.map(m => m.comment), ['甲'], '已存的意見不動');
  } finally { await s.done(); }
});

t('C-136 小框開著，焦點在框外（按鈕）：⌘Z 照樣只復原框裡的字，焦點回到框內', async () => {
  const s = await scene();
  try {
    await openBox(s.page);
    await s.page.type('乙丙');
    await s.page.waitFor(`${BOX} === '乙丙'`);
    await s.page.evaluate("document.querySelector('#phrases button').focus()");
    await s.page.press('z', CTRL_Z);
    await s.page.waitFor(`${BOX} === ''`);
    assert.equal(await s.page.evaluate("document.activeElement.id"), 'comment');
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), false);
  } finally { await s.done(); }
});

t('C-136 小框開著，焦點在框外（頁面本體）：⌘Z 不撤銷已存的意見', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '甲');
    await s.page.waitFor(savedWith('甲'));
    await openBox(s.page);
    await s.page.evaluate("document.activeElement && document.activeElement.blur()");
    await s.page.press('z', CTRL_Z);
    assert.deepEqual(s.state.files[0].marks.map(m => m.comment), ['甲'], '已存的意見不動');
  } finally { await s.done(); }
});

t('C-136 空框按 ⌘Z：什麼都不發生（框不關、意見不動）', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '甲');
    await s.page.waitFor(savedWith('甲'));
    await openBox(s.page);
    await s.page.press('z', CTRL_Z);
    await settle(s.page);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), false);
    assert.equal(await s.page.evaluate(BOX), '');
    assert.deepEqual(s.state.files[0].marks.map(m => m.comment), ['甲']);
  } finally { await s.done(); }
});

t('C-137 收掉小框（Esc）後再開，⌘Z 與 ⌘⇧Z 都不出現前一框打過的字', async () => {
  const s = await scene();
  try {
    await openBox(s.page);
    await s.page.type('舊字');
    await s.page.waitFor(`${BOX} === '舊字'`);
    await s.page.press('Escape');
    await s.page.waitFor("document.querySelector('#editor').hidden === true");
    await openBox(s.page);
    assert.equal(await s.page.evaluate(BOX), '');
    await s.page.press('z', CTRL_Z);
    await settle(s.page);
    assert.equal(await s.page.evaluate(BOX), '', '⌘Z 不該把舊字跑出來');
    await s.page.press('z', CTRL_SHIFT_Z);
    await settle(s.page);
    assert.equal(await s.page.evaluate(BOX), '', '⌘⇧Z 也不該把舊字跑出來');
  } finally { await s.done(); }
});

t('C-138 打字後按短語鈕，⌘Z 只拿掉短語、打的字還在；⌘⇧Z 加回，內容與按完短語時相同', async () => {
  const s = await scene();
  try {
    await openBox(s.page);
    await s.page.type('甲');
    await s.page.waitFor(`${BOX} === '甲'`);
    const phrase = await s.page.evaluate("document.querySelectorAll('#phrases button')[0].textContent.slice(2)");
    await clickReal(s.page, "document.querySelectorAll('#phrases button')[0]");
    const withPhrase = `甲，${phrase}`;
    await s.page.waitFor(`${BOX} === ${JSON.stringify(withPhrase)}`);
    await s.page.press('z', CTRL_Z);
    await s.page.waitFor(`${BOX} === '甲'`);
    await s.page.press('z', CTRL_SHIFT_Z);
    await s.page.waitFor(`${BOX} === ${JSON.stringify(withPhrase)}`);
  } finally { await s.done(); }
});

// PR #121 審查補的兩條：存成一則（Enter）後再開、游標在字中間按短語鈕。
t('C-137 存成一則（Enter）後再開的小框，⌘Z 與 ⌘⇧Z 都不出現前一框打過的字', async () => {
  const s = await scene();
  try {
    await openBox(s.page);
    await s.page.type('舊字');
    await s.page.waitFor(`${BOX} === '舊字'`);
    await s.page.press('Enter');
    await s.page.waitFor(savedWith('舊字'));
    await openBox(s.page);
    assert.equal(await s.page.evaluate(BOX), '');
    await s.page.press('z', CTRL_Z);
    await settle(s.page);
    assert.equal(await s.page.evaluate(BOX), '', '⌘Z 不該把存掉的字跑出來');
    await s.page.press('z', CTRL_SHIFT_Z);
    await settle(s.page);
    assert.equal(await s.page.evaluate(BOX), '', '⌘⇧Z 也不該把存掉的字跑出來');
  } finally { await s.done(); }
});

t('C-138 游標在字中間按短語鈕，短語仍接在最後', async () => {
  const s = await scene();
  try {
    await openBox(s.page);
    await s.page.type('甲乙');
    await s.page.waitFor(`${BOX} === '甲乙'`);
    await s.page.evaluate("(() => { const b = document.querySelector('#comment'); b.focus(); b.setSelectionRange(1, 1); })()");
    const phrase = await s.page.evaluate("document.querySelectorAll('#phrases button')[0].textContent.slice(2)");
    await clickReal(s.page, "document.querySelectorAll('#phrases button')[0]");
    await s.page.waitFor(`${BOX} === ${JSON.stringify(`甲乙，${phrase}`)}`);
  } finally { await s.done(); }
});

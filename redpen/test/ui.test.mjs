import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeServer } from './fake-server.mjs';
import { openBrowser, openPage, withTimeout } from './browser.mjs';

// 每一條測試的時限：卡住就在 60 秒內失敗，不掛住整組（整個檔不設時限）
const t = (name, fn) => test(name, { timeout: 60000 }, fn);

const browser = await openBrowser();
after(() => withTimeout(browser.close(), 15000, '關閉 Chrome').catch(error => console.error(error.message)));

const RED = [217, 53, 31];
const GRAY = [136, 136, 136];
const items = [
  { id: 'parent', box: { x: 10, y: 10, w: 80, h: 80 }, parent: null, text: '外層', line: null },
  { id: 'child', box: { x: 35, y: 35, w: 30, h: 30 }, parent: 'parent', text: '內層', line: null },
];

// 每個測試一組假服務與一個新分頁；測完收掉
async function scene({ setup, noWait = false, ...options } = {}) {
  const server = await fakeServer(options);
  let page;
  try {
    setup?.(server.state);
    page = await openPage(browser, server.url);
    if (!noWait) await page.waitFor("document.querySelectorAll('#files button').length > 0 && document.querySelector('#canvas').dataset.drawn !== undefined");
  } catch (error) {
    // 開頁失敗也要收掉假服務，不留下行程
    await page?.close();
    await server.close();
    throw error;
  }
  return {
    ...server,
    page,
    async done() {
      await page.close();
      await server.close();
    },
  };
}

// 在整頁意見裡打一則字並按 Enter
async function addWhole(page, text) {
  await page.press('Enter');
  await page.type(text);
  await page.press('Enter');
}

// 送出：按「送出」，再在確認框按「送出」
async function sendNow(page) {
  await page.evaluate("document.querySelector('#send').click()");
  await page.waitFor("document.querySelector('#confirm').hidden === false");
  await page.evaluate("document.querySelector('#confirm-send').click()");
}

const savedWith = text => `document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes(${JSON.stringify(text)})`;

// ---- C-31 純文字與 CSP ----

t('C-31 回應帶 CSP 與 no-referrer', async () => {
  const s = await scene();
  try {
    const response = await fetch(s.url.split('#')[0]);
    assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(response.headers.get('content-security-policy'), /style-src 'self'/);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  } finally { await s.done(); }
});

t('C-31 檔名、元素文字、意見裡的 <img onerror> 在畫面上是字', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const s = await scene({
    setup: state => {
      state.files[0].name = `${evil}.png`;
      state.files[0].pages[0].items = [{ id: 'evil', box: { x: 10, y: 10, w: 80, h: 80 }, parent: null, text: evil, line: null }];
      state.files[0].marks = [{ page: 1, box: [10, 10, 80, 80], itemId: 'evil', label: evil, comment: evil, input: 'typed' }];
    },
  });
  try {
    await s.page.waitFor("document.querySelector('#list').textContent.includes('<img src=x')");
    assert.equal(await s.page.evaluate("document.querySelectorAll('img').length"), 0);
    assert.equal(await s.page.evaluate("document.querySelector('#files').textContent.includes('<img src=x onerror=alert(1)>.png')"), true);
    assert.equal(await s.page.evaluate("document.querySelector('#list').textContent.includes('<img src=x onerror=alert(1)>')"), true);
  } finally { await s.done(); }
});

t('C-31 ui 原始碼沒有 innerHTML、insertAdjacentHTML、eval', async () => {
  // 畫面的每個檔（含電腦版的傳輸與入口、新拆的 logic、view）；新檔要加進來
  for (const file of ['index.html', 'style.css', 'desktop.js', 'io-http.js', 'app.js', 'logic/state.js', 'logic/sync.js', 'view/deps.js', 'view/dom.js', 'view/canvas.js', 'view/editor.js', 'view/screen.js', 'view/input.js', 'view/submit.js', 'view/drawer.js', 'view/layout.js']) {
    assert.doesNotMatch(await readFile(new URL(`../ui/${file}`, import.meta.url), 'utf8'), /innerHTML|insertAdjacentHTML|\beval\s*\(/);
  }
});

// ---- C-40 截圖含紅框（UI 送出的截圖；真服務的 e2e 另有） ----

t('C-40 假服務截圖含紅框與編號圓點', async () => {
  const s = await scene();
  try {
    await s.page.drag([0.2, 0.2], [0.8, 0.8]);
    await s.page.waitFor("document.querySelector('#editor').hidden === false");
    await s.page.type('圈');
    await s.page.press('Enter');
    await s.page.waitFor(savedWith('圈'));
    await sendNow(s.page);
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    const png = s.state.shots[0].png.toString('base64');
    const result = await s.page.evaluate(`new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const c = document.createElement('canvas');
        c.width = image.width; c.height = image.height;
        const x = c.getContext('2d');
        x.drawImage(image, 0, 0);
        const d = x.getImageData(0, 0, c.width, c.height).data;
        const red = (px, py) => { const i = (py * c.width + px) * 4; return d[i] === 217 && d[i + 1] === 53 && d[i + 2] === 31; };
        const cols = [], rows = [];
        for (let px = 0; px < c.width; px++) { let n = 0; for (let py = 0; py < c.height; py++) if (red(px, py)) n++; cols.push(n); }
        for (let py = 0; py < c.height; py++) { let n = 0; for (let px = 0; px < c.width; px++) if (red(px, py)) n++; rows.push(n); }
        const edges = list => { const top = Math.max(...list); return list.map((n, i) => (n >= top * 0.6 ? i : -1)).filter(i => i >= 0); };
        const xs = edges(cols), ys = edges(rows);
        const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
        const mx = Math.round((left + right) / 2), my = Math.round((top + bottom) / 2);
        const r = Math.max(1, c.width / 640) * 10;
        let dot = false;
        for (let py = Math.max(0, Math.floor(top - r)); py < top - 1; py++) for (let px = Math.max(0, Math.floor(left - r)); px < left - 1; px++) if (red(px, py)) dot = true;
        resolve({ edges: [red(left, my), red(right, my), red(mx, top), red(mx, bottom)], dot, width: right - left, height: bottom - top });
      };
      image.onerror = reject;
      image.src = 'data:image/png;base64,${png}';
    })`);
    assert.deepEqual(result.edges, [true, true, true, true]);
    assert.equal(result.dot, true);
  } finally { await s.done(); }
});

// ---- C-43 點、拖框、短語、擴大、Shift+Enter、Esc、送出鈕、不送了 ----

t('C-43 點元素、打字、Enter 成一則', async () => {
  const s = await scene({ setup: state => { state.files[0].pages[0].items = items; } });
  try {
    await s.page.click(0.5, 0.5);
    assert.match(await s.page.evaluate("document.querySelector('#target').textContent"), /內層/);
    await s.page.type('內層意見');
    await s.page.press('Enter');
    await s.page.waitFor(savedWith('內層意見'));
    assert.equal(s.state.files[0].marks[0].itemId, 'child');
  } finally { await s.done(); }
});

t('C-43 拖出框、打字、Enter 成一則', async () => {
  const s = await scene();
  try {
    await s.page.drag([0.2, 0.2], [0.8, 0.8]);
    await s.page.waitFor("document.querySelector('#editor').hidden === false");
    await s.page.type('拖框');
    await s.page.press('Enter');
    await s.page.waitFor(savedWith('拖框'));
    const [x, y, w, h] = s.state.files[0].marks[0].box;
    assert.ok(w > 40 && h > 40, `box ${[x, y, w, h]}`);
    assert.equal(s.state.files[0].marks[0].itemId, null);
  } finally { await s.done(); }
});

t('C-43 數字 1–6 與短語按鈕都成短語', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.press('2');
    await s.page.waitFor(savedWith('看不懂'));
    assert.equal(s.state.files[0].marks[0].input, 'phrase');
    await s.page.press('Enter');
    await s.page.evaluate("[...document.querySelectorAll('#phrases button')].find(b => b.textContent === '3 刪掉').click()");
    await s.page.waitFor(savedWith('刪掉'));
    assert.equal(s.state.files[0].marks[1].input, 'phrase');
  } finally { await s.done(); }
});

t('C-43 再點同處往外擴一層', async () => {
  const s = await scene({ setup: state => { state.files[0].pages[0].items = items; } });
  try {
    await s.page.click(0.5, 0.5);
    assert.match(await s.page.evaluate("document.querySelector('#target').textContent"), /內層/);
    await s.page.click(0.5, 0.5);
    assert.match(await s.page.evaluate("document.querySelector('#target').textContent"), /外層/);
  } finally { await s.done(); }
});

t('C-43 「選大一塊」按鈕往外擴一層', async () => {
  const s = await scene({ setup: state => { state.files[0].pages[0].items = items; } });
  try {
    await s.page.click(0.5, 0.5);
    await s.page.evaluate("document.querySelector('#parent').click()");
    assert.match(await s.page.evaluate("document.querySelector('#target').textContent"), /外層/);
    await s.page.type('往外');
    await s.page.press('Enter');
    await s.page.waitFor(savedWith('往外'));
    assert.equal(s.state.files[0].marks[0].itemId, 'parent');
  } finally { await s.done(); }
});

t('C-43 Shift+Enter 換行、不成一則', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('第一行');
    await s.page.press('Enter', { modifiers: 8 });
    await s.page.type('第二行');
    assert.match(await s.page.evaluate("document.querySelector('#comment').value"), /第一行\n第二行/);
    assert.equal(s.state.files[0].marks.length, 0);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), false);
  } finally { await s.done(); }
});

t('C-43 Esc 取消小框', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('不要');
    await s.page.press('Escape');
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true);
    assert.equal(s.state.files[0].marks.length, 0);
  } finally { await s.done(); }
});

t('C-43 沒有意見也沒字時送出鈕停用、⌘Enter 無作用', async () => {
  const s = await scene();
  try {
    assert.equal(await s.page.evaluate("document.querySelector('#send').disabled"), true);
    await s.page.press('Enter', { modifiers: 2 });
    await s.page.evaluate('new Promise(r => setTimeout(r, 100))');
    assert.equal(s.state.plan, null);
    assert.equal(s.state.submitted, null);
  } finally { await s.done(); }
});

t('C-43 小框有字時送出先成一則（再經確認才送）', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('最後一則');
    await sendNow(s.page);
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    assert.deepEqual(s.state.submitted[0].marks.map(m => m.comment), ['最後一則']);
  } finally { await s.done(); }
});

t('C-43 小框有字時按送出鈕先成一則再送出', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('按鈕送出');
    assert.equal(await s.page.evaluate("document.querySelector('#send').disabled"), false);
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await s.page.evaluate("document.querySelector('#confirm-send').click()");
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    assert.deepEqual(s.state.submitted[0].marks.map(m => m.comment), ['按鈕送出']);
  } finally { await s.done(); }
});

t('C-43 不送了 → 取消送出並通知服務', async () => {
  const s = await scene();
  try {
    await s.page.evaluate("document.querySelector('#cancel').click()");
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已取消')");
    assert.equal(s.state.cancelled, true);
  } finally { await s.done(); }
});

// ---- C-44 組字中的 Enter 不成一則 ----

t('C-44 組字中 Enter（輸入法事件、keyCode 229）不存', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('組');
    await s.page.send('Input.imeSetComposition', { text: '組', selectionStart: 1, selectionEnd: 1 });
    await s.page.press('Enter', { keyCode: 229 });
    assert.equal(s.state.files[0].marks.length, 0);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), false);
  } finally { await s.done(); }
});

t('C-44 isComposing 的 Enter 不存', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('組字');
    await s.page.evaluate("document.querySelector('#comment').dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', isComposing: true, bubbles: true, cancelable: true}))");
    assert.equal(s.state.files[0].marks.length, 0);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), false);
  } finally { await s.done(); }
});

t('C-44 compositionend 之後 keyCode 229 的 Enter 不存', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('組');
    await s.page.evaluate("document.querySelector('#comment').dispatchEvent(new CompositionEvent('compositionend', {data: '組', bubbles: true}))");
    await s.page.press('Enter', { keyCode: 229 });
    assert.equal(s.state.files[0].marks.length, 0);
  } finally { await s.done(); }
});

// ---- C-47 存檔狀態、失敗重試、接手、離開提醒 ----

t('C-47 「已存」只在伺服器回 200 後出現', async () => {
  let release;
  const s = await scene({ setup: state => { state.hold = new Promise(resolve => { release = resolve; }); } });
  try {
    await addWhole(s.page, '慢存');
    await s.page.waitFor("document.querySelector('#status').textContent === '儲存中'");
    assert.notEqual(await s.page.evaluate("document.querySelector('#status').textContent"), '已存');
    s.state.hold = null;
    release();
    await s.page.waitFor("document.querySelector('#status').textContent === '已存'");
  } finally { await s.done(); }
});

t('C-47 PUT 失敗顯示沒存到、意見還在，恢復後補存', async () => {
  const s = await scene({ setup: state => { state.failures = 1; } });
  try {
    await addWhole(s.page, '會補存');
    await s.page.waitFor("document.querySelector('#status').textContent.includes('沒存到')");
    assert.match(await s.page.evaluate("document.querySelector('#list').textContent"), /會補存/);
    await s.page.waitFor("document.querySelector('#status').textContent === '已存'");
    assert.equal(s.state.files[0].marks[0].comment, '會補存');
  } finally { await s.done(); }
});

t('C-47 收到 taken_over 顯示說明並保留未存文字', async () => {
  const s = await scene({ setup: state => { state.fail = 'taken_over'; } });
  try {
    await addWhole(s.page, '保留意見');
    await s.page.waitFor("document.querySelector('#status').textContent.includes('接手')");
    assert.match(await s.page.evaluate("document.querySelector('#list').textContent"), /保留意見/);
  } finally { await s.done(); }
});

// 四種衝突字句：存草稿收到 stale_page、published；送出收到 stale_plan（taken_over 見上一則）
t('C-167 存草稿收到 stale_page → 顯示「另一個視窗改過這個檔」，意見留著', async () => {
  const s = await scene({ setup: state => { state.fail = 'stale_page'; } });
  try {
    await addWhole(s.page, '保留意見');
    await s.page.waitFor("document.querySelector('#status').textContent.includes('另一個視窗改過這個檔')");
    assert.match(await s.page.evaluate("document.querySelector('#list').textContent"), /保留意見/);
  } finally { await s.done(); }
});

t('C-167 存草稿收到 published → 顯示「已送出，這個畫面不能再改」，意見留著', async () => {
  const s = await scene({ setup: state => { state.fail = 'published'; } });
  try {
    await addWhole(s.page, '保留意見');
    await s.page.waitFor("document.querySelector('#status').textContent.includes('這個畫面不能再改')");
    assert.match(await s.page.evaluate("document.querySelector('#list').textContent"), /保留意見/);
  } finally { await s.done(); }
});

t('C-167 送出收到 stale_plan → 顯示「內容有改動，請再送一次」，沒有發布、意見留著', async () => {
  const s = await scene({ setup: state => { state.failSubmit = 'stale_plan'; } });
  try {
    await addWhole(s.page, '送出前改了');
    await s.page.waitFor(savedWith('送出前改了'));
    await sendNow(s.page);
    await s.page.waitFor("document.querySelector('#status').textContent.includes('內容有改動，請再送一次')");
    assert.equal(s.state.published, false);
    assert.match(await s.page.evaluate("document.querySelector('#list').textContent"), /送出前改了/);
  } finally { await s.done(); }
});

t('C-47 有未存的字時離開頁面會先問', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('還沒按 Enter');
    const prevented = await s.page.evaluate("(() => { const e = new Event('beforeunload', {cancelable: true}); dispatchEvent(e); return e.defaultPrevented; })()");
    assert.equal(prevented, true);
  } finally { await s.done(); }
});

t('C-47 不送了以後離開頁面不再提醒', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('作廢');
    await s.page.evaluate("document.querySelector('#cancel').click()");
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已取消')");
    const prevented = await s.page.evaluate("(() => { const e = new Event('beforeunload', {cancelable: true}); dispatchEvent(e); return e.defaultPrevented; })()");
    assert.equal(prevented, false);
  } finally { await s.done(); }
});

// ---- C-51 延遲存檔時送出會等全部意見 ----

t('C-51 延遲存檔時送出會等全部意見', async () => {
  let release;
  const s = await scene({ setup: state => { state.hold = new Promise(resolve => { release = resolve; }); } });
  try {
    await addWhole(s.page, '第一則');
    await s.page.press('Enter');
    await s.page.type('第二則');
    await sendNow(s.page);
    assert.equal(s.state.submitted, null);
    s.state.hold = null;
    release();
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    assert.deepEqual(s.state.submitted[0].marks.map(m => m.comment), ['第一則', '第二則']);
  } finally { await s.done(); }
});

t('C-51 原本沒有意見、只有小框有字時 ⌘Enter 也會等存好再送', async () => {
  let release;
  const s = await scene({ setup: state => { state.hold = new Promise(resolve => { release = resolve; }); } });
  try {
    await s.page.press('Enter');
    await s.page.type('只有小框');
    await sendNow(s.page);
    assert.equal(s.state.submitted, null);
    s.state.hold = null;
    release();
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    assert.deepEqual(s.state.submitted[0].marks.map(m => m.comment), ['只有小框']);
  } finally { await s.done(); }
});

// ---- C-53 接回與逐則再送 ----

const restoredSetup = state => {
  state.files[0].restored = true;
  state.files[0].marks = [
    { page: 1, box: [10, 10, 20, 20], itemId: null, label: '整頁', comment: '舊的一則', input: 'typed', sent: true },
    { page: 1, box: [50, 50, 20, 20], itemId: null, label: '整頁', comment: '舊的二則', input: 'typed', sent: true },
  ];
};

t('C-53 接回草稿時有提示，送出過的標「已送出過」且是灰色虛線', async () => {
  const s = await scene({ count: 1, setup: restoredSetup });
  try {
    assert.match(await s.page.evaluate("document.querySelector('#restored').textContent"), /上次寫的，請看框的位置/);
    assert.equal(await s.page.evaluate("document.querySelector('#restored').hidden"), false);
    assert.match(await s.page.evaluate("document.querySelector('#list').textContent"), /已送出過/);
    // 框的上緣中段：送出過是灰色虛線（亮段），沒送出過是紅色
    assert.deepEqual((await s.page.pixel(13, 10)).slice(0, 3), GRAY);
  } finally { await s.done(); }
});

t('C-53 未送出的框是紅色', async () => {
  const s = await scene({ setup: state => { state.files[0].marks = [{ page: 1, box: [10, 10, 20, 20], itemId: null, label: '整頁', comment: '新的', input: 'typed' }]; } });
  try {
    await s.page.waitFor("document.querySelector('#list').textContent.includes('新的')");
    assert.deepEqual((await s.page.pixel(13, 10)).slice(0, 3), RED);
  } finally { await s.done(); }
});

t('C-53 可逐則「再送」', async () => {
  const s = await scene({ count: 1, setup: restoredSetup });
  try {
    await s.page.evaluate("[...document.querySelectorAll('#list button')].find(b => b.textContent === '再送').click()");
    await s.page.waitFor("document.querySelectorAll('#list .note.sent').length === 1 && document.querySelector('#status').textContent === '已存'");
    assert.equal(s.state.files[0].marks[0].sent, undefined);
    assert.equal(s.state.files[0].marks[1].sent, true);
  } finally { await s.done(); }
});

t('C-53 可「本檔全部再送」', async () => {
  const s = await scene({ count: 1, setup: restoredSetup });
  try {
    await s.page.evaluate("document.querySelector('#resend').click()");
    await s.page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelectorAll('#list .note.sent').length === 0");
    assert.equal(s.state.files[0].marks.every(m => m.sent === undefined), true);
  } finally { await s.done(); }
});

t('C-53 改它的字後「已送出過」標記消失', async () => {
  const s = await scene({ count: 1, setup: restoredSetup });
  try {
    await s.page.evaluate("[...document.querySelectorAll('#list button.say')][0].click()");
    await s.page.evaluate("document.querySelector('#comment').select()");
    await s.page.type('改過的字');
    await s.page.press('Enter');
    await s.page.waitFor(savedWith('改過的字'));
    assert.equal(s.state.files[0].marks[0].sent, undefined);
    assert.equal(s.state.files[0].marks[1].sent, true);
  } finally { await s.done(); }
});

t('C-53 只有 itemId 被清（rebind）不消失', async () => {
  const s = await scene({ count: 1,
    setup: state => {
      state.files[0].marks = [{ page: 1, box: [10, 10, 20, 20], itemId: null, label: '整頁', comment: '保留', input: 'typed', sent: true }];
    },
  });
  try {
    await s.page.waitFor("document.querySelector('#list').textContent.includes('已送出過')");
    assert.equal(await s.page.evaluate("document.querySelectorAll('#list .note.sent').length"), 1);
  } finally { await s.done(); }
});

// ---- C-59 撤銷、刪、清單跳位、整頁、縮圖換頁 ----

t('C-59 刪一則', async () => {
  const s = await scene({ count: 1, setup: restoredSetup });
  try {
    await s.page.evaluate("[...document.querySelectorAll('#list button.del')][0].click()");
    await s.page.waitFor('document.querySelectorAll("#list .note").length === 1');
    assert.equal(s.state.files[0].marks.length, 1);
  } finally { await s.done(); }
});

t('C-59 點清單跳到該頁並閃一下', async () => {
  const s = await scene({
    setup: state => {
      state.files[22].pages.push({ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] });
      state.files[22].marks = [{ page: 2, box: [40, 40, 20, 20], itemId: null, label: '第二頁', comment: '跳過去', input: 'typed' }];
    },
  });
  try {
    await s.page.evaluate("document.querySelectorAll('#files button')[22].click()");
    await s.page.waitFor("document.querySelector('#title').textContent.includes('23')");
    await s.page.evaluate("document.querySelector('#next').click()");
    await s.page.waitFor("document.querySelector('#page-number').textContent === '24 / 24'");
    // 基準要在第 24 頁畫好之後才讀（還沒畫好時畫布是空的）
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn === '22/1'");
    const base = await s.page.pixel(50, 50);
    await s.page.evaluate("document.querySelector('#previous').click()");
    await s.page.waitFor("document.querySelector('#page-number').textContent === '23 / 24'");
    await s.page.evaluate("document.querySelector('#list button.where').click()");
    await s.page.waitFor("document.querySelector('#page-number').textContent === '24 / 24'");
    await s.page.waitFor(`(() => { const p = document.querySelector('#canvas').getContext('2d').getImageData(50, 50, 1, 1).data; return p[0] !== ${base[0]} || p[1] !== ${base[1]}; })()`);
    await s.page.waitFor(`(() => { const p = document.querySelector('#canvas').getContext('2d').getImageData(50, 50, 1, 1).data; return p[0] === ${base[0]} && p[1] === ${base[1]} && p[2] === ${base[2]}; })()`);
  } finally { await s.done(); }
});

t('C-59 ⌘Z 撤上一則', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '甲');
    await s.page.waitFor(savedWith('甲'));
    await s.page.press('Enter');
    await s.page.type('乙');
    await s.page.press('Enter');
    await s.page.waitFor(savedWith('乙'));
    await s.page.press('z', { modifiers: 2 });
    await s.page.waitFor("document.querySelector('#status').textContent === '已存' && !document.querySelector('#list').textContent.includes('乙')");
    assert.deepEqual(s.state.files[0].marks.map(m => m.comment), ['甲']);
  } finally { await s.done(); }
});

// 小框開著時的 ⌘Z 改成只復原小框裡的字：見 C-136～C-138（test/undo-box.test.mjs）

t('C-59 整頁意見按鈕', async () => {
  const s = await scene();
  try {
    await s.page.evaluate("document.querySelector('#whole').click()");
    assert.equal(await s.page.evaluate("document.querySelector('#target').textContent"), '整頁');
    await s.page.type('整頁的字');
    await s.page.press('Enter');
    await s.page.waitFor(savedWith('整頁的字'));
    assert.equal(s.state.files[0].marks[0].box, null);
  } finally { await s.done(); }
});

t('C-59 Enter 鍵開整頁意見', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), false);
    assert.equal(await s.page.evaluate("document.querySelector('#target').textContent"), '整頁');
  } finally { await s.done(); }
});

t('C-59 點縮圖換頁', async () => {
  const s = await scene({ count: 1, pages: 2 });
  try {
    await s.page.evaluate("document.querySelectorAll('#pages button')[1].click()");
    await s.page.waitFor("document.querySelector('#page-number').textContent === '2 / 2'");
    assert.equal(await s.page.evaluate("document.querySelectorAll('#pages canvas').length"), 2);
  } finally { await s.done(); }
});

t('C-59 換頁或點別處時框裡的字自動成一則', async () => {
  const s = await scene({ count: 1, pages: 2 });
  try {
    await s.page.press('Enter');
    await s.page.type('自動存');
    await s.page.evaluate("document.querySelectorAll('#pages button')[1].click()");
    await s.page.waitFor(savedWith('自動存'));
    assert.equal(s.state.files[0].marks[0].page, 1);
  } finally { await s.done(); }
});

// ---- C-72 方向鍵跨檔、檔案清單 ----

t('C-72 23 檔以方向鍵跨檔', async () => {
  const s = await scene();
  try {
    for (let i = 0; i < 22; i++) await s.page.press('ArrowRight');
    await s.page.waitFor("document.querySelector('#title').textContent.includes('slide-23')");
    await s.page.press('ArrowLeft');
    await s.page.waitFor("document.querySelector('#title').textContent.includes('slide-22')");
  } finally { await s.done(); }
});

t('C-72 ← → 依序走過所有檔的所有頁，頭尾不繞回', async () => {
  const s = await scene({ count: 3, pages: 2 });
  try {
    const seen = [];
    const where = () => s.page.evaluate("document.querySelector('#title').textContent + ' ' + document.querySelector('#page-number').textContent");
    seen.push(await where());
    for (let i = 0; i < 5; i++) {
      await s.page.press('ArrowRight');
      seen.push(await where());
    }
    assert.deepEqual(seen, [
      'slide-01.png 1 / 6', 'slide-01.png 2 / 6', 'slide-02.png 3 / 6', 'slide-02.png 4 / 6', 'slide-03.png 5 / 6', 'slide-03.png 6 / 6',
    ]);
    await s.page.press('ArrowRight');
    assert.equal(await where(), 'slide-03.png 6 / 6');
    for (let i = 0; i < 5; i++) await s.page.press('ArrowLeft');
    assert.equal(await where(), 'slide-01.png 1 / 6');
    await s.page.press('ArrowLeft');
    assert.equal(await where(), 'slide-01.png 1 / 6');
  } finally { await s.done(); }
});

t('C-72 PDF 另有 ↑↓ 換頁；圖片不用', async () => {
  const pdf = await scene({ count: 2, kind: 'pdf' });
  try {
    await pdf.page.press('ArrowDown');
    await pdf.page.waitFor("document.querySelector('#title').textContent.includes('slide-02')");
    await pdf.page.press('ArrowUp');
    await pdf.page.waitFor("document.querySelector('#title').textContent.includes('slide-01')");
  } finally { await pdf.done(); }
  const image = await scene({ count: 2, kind: 'image' });
  try {
    await image.page.press('ArrowDown');
    await image.page.evaluate('new Promise(r => setTimeout(r, 50))');
    assert.match(await image.page.evaluate("document.querySelector('#title').textContent"), /slide-01/);
  } finally { await image.done(); }
});

t('C-72 小框開著時方向鍵只移游標', async () => {
  const s = await scene({ count: 2 });
  try {
    await s.page.press('Enter');
    await s.page.press('ArrowRight');
    assert.match(await s.page.evaluate("document.querySelector('#title').textContent"), /slide-01/);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), false);
  } finally { await s.done(); }
});

t('C-72 檔案清單列出全部檔、有意見的顯示則數、目前檔標示並捲進可視範圍', async () => {
  const s = await scene({
    setup: state => {
      state.files[0].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '一則', input: 'typed' }];
    },
  });
  try {
    assert.equal(await s.page.evaluate("document.querySelectorAll('#files button').length"), 23);
    assert.match(await s.page.evaluate("document.querySelector('#files button').textContent"), /1 則意見/);
    for (let i = 0; i < 22; i++) await s.page.press('ArrowRight');
    await s.page.waitFor("document.querySelector('#files button[aria-current=true]').textContent.includes('slide-23')");
    const visible = await s.page.evaluate(`(() => {
      const list = document.querySelector('#files').getBoundingClientRect();
      const item = document.querySelector('#files button[aria-current=true]').getBoundingClientRect();
      return item.top >= list.top - 1 && item.bottom <= list.bottom + 1;
    })()`);
    assert.equal(visible, true);
  } finally { await s.done(); }
});

// ---- 排版：小框在框旁邊、不蓋到框、不超出視窗 ----

t('小框放在圈的旁邊，不蓋到框、不超出視窗', async () => {
  const s = await scene();
  try {
    await s.page.drag([0.1, 0.1], [0.4, 0.4]);
    await s.page.waitFor("document.querySelector('#editor').hidden === false");
    const rects = await s.page.evaluate(`(() => {
      const e = document.querySelector('#editor').getBoundingClientRect();
      const c = document.querySelector('#canvas').getBoundingClientRect();
      return { editor: [e.left, e.top, e.right, e.bottom], canvas: [c.left, c.top, c.right, c.bottom], view: [innerWidth, innerHeight] };
    })()`);
    const [l, t, r, b] = rects.editor;
    assert.ok(l >= 0 && t >= 0 && r <= rects.view[0] && b <= rects.view[1], 'editor inside viewport');
    // 框在畫布上的範圍（10..40 的 100 px 圖 = 1 倍）
    const [cl, ct] = rects.canvas;
    const frame = [cl + 10, ct + 10, cl + 40, ct + 40];
    const overlaps = l < frame[2] && r > frame[0] && t < frame[3] && b > frame[1];
    assert.equal(overlaps, false, 'editor covers frame');
  } finally { await s.done(); }
});

t('拖框時框會跟著畫，放開前就看得到', async () => {
  const s = await scene();
  try {
    const [x0, y0] = await s.page.canvasXY(0.2, 0.2);
    const [x1, y1] = await s.page.canvasXY(0.6, 0.6);
    await s.page.mouse('mouseMoved', x0, y0, 0);
    await s.page.mouse('mousePressed', x0, y0);
    await s.page.mouse('mouseMoved', x1, y1);
    // 拖曳中的框：上緣（左上角往右 4 px）是虛線的紅色
    await s.page.waitFor('(() => { const p = document.querySelector("#canvas").getContext("2d").getImageData(24, 20, 1, 1).data; return p[0] === 217 && p[1] === 53 && p[2] === 31; })()');
    await s.page.mouse('mouseReleased', x1, y1);
    await s.page.waitFor("document.querySelector('#editor').hidden === false");
  } finally { await s.done(); }
});

// 等假服務收到第 n 條存活連線（事件，不靠時間）
function waitAlive(state, n) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`逾時：存活連線 ${n}`)), 5000);
    const check = () => {
      if (state.aliveConnections < n) return;
      clearTimeout(timer);
      state.onAlive = null;
      resolve();
    };
    state.onAlive = check;
    check();
  });
}

t('存活連線斷了會重連（約 1 秒後）', async () => {
  const s = await scene();
  try {
    await waitAlive(s.state, 1);
    s.state.dropAlive();
    await waitAlive(s.state, 2);
  } finally { await s.done(); }
});

t('送出之後離開頁面不再提醒', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('送完就走');
    await sendNow(s.page);
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    const prevented = await s.page.evaluate("(() => { const e = new Event('beforeunload', {cancelable: true}); dispatchEvent(e); return e.defaultPrevented; })()");
    assert.equal(prevented, false);
  } finally { await s.done(); }
});

// ---- 審查修正：先寫會紅的測試 ----

const threeNotes = state => {
  state.files[0].marks = ['第一則', '第二則', '第三則'].map((comment, i) => ({ page: 1, box: [10 + i * 20, 10, 10, 10], itemId: null, label: '整頁', comment, input: 'typed' }));
};

t('高1 開著小框改第 2 則時刪第 1 則：小框的字存到第 2 則，第 3 則不被蓋掉', async () => {
  const s = await scene({ setup: threeNotes });
  try {
    await s.page.waitFor(savedWith('第三則'));
    await s.page.evaluate("[...document.querySelectorAll('#list button.say')][1].click()");
    await s.page.evaluate("document.querySelector('#comment').select()");
    await s.page.type('改二');
    await s.page.evaluate("[...document.querySelectorAll('#list button.del')][0].click()");
    await s.page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelectorAll('#list .note').length === 2");
    assert.deepEqual(s.state.files[0].marks.map(m => m.comment), ['改二', '第三則']);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true);
    assert.deepEqual(s.page.errors, []);
  } finally { await s.done(); }
});

t('高1 開著小框刪最後一則：不丟例外，之後的字存得進去', async () => {
  const s = await scene({
    setup: state => {
      state.files[0].marks = ['甲', '乙'].map((comment, i) => ({ page: 1, box: [10 + i * 20, 10, 10, 10], itemId: null, label: '整頁', comment, input: 'typed' }));
    },
  });
  try {
    await s.page.waitFor(savedWith('乙'));
    await s.page.evaluate("[...document.querySelectorAll('#list button.say')][1].click()");
    await s.page.evaluate("[...document.querySelectorAll('#list button.del')][1].click()");
    await s.page.waitFor("document.querySelectorAll('#list .note').length === 1 && document.querySelector('#status').textContent === '已存'");
    await s.page.press('Enter');
    await s.page.type('丙');
    await s.page.press('Enter');
    await s.page.waitFor(savedWith('丙'));
    assert.deepEqual(s.state.files[0].marks.map(m => m.comment), ['甲', '丙']);
    assert.deepEqual(s.page.errors, []);
  } finally { await s.done(); }
});

t('中2 失敗後的舊提示不蓋掉「沒存到，重試中」', async () => {
  const s = await scene({ setup: state => { state.failCancel = true; } });
  try {
    await s.page.evaluate("document.querySelector('#cancel').click()");
    await s.page.waitFor("document.querySelector('#status').textContent.includes('沒取消')");
    s.state.failCancel = false;
    s.state.failures = 1;
    await addWhole(s.page, '重試');
    await s.page.waitFor("document.querySelector('#status').textContent.includes('沒存到')");
  } finally { await s.done(); }
});

t('中3 意見超過 2000 字：輸入時就擋、說出字數，字不截掉、不送到服務', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('字'.repeat(2001));
    await s.page.press('Enter');
    await s.page.waitFor("document.querySelector('#status').textContent.includes('2000')");
    assert.equal(await s.page.evaluate("document.querySelector('#comment').value.length"), 2001);
    assert.equal(s.state.files[0].marks.length, 0);
    assert.equal(s.state.draftPuts, 0);
  } finally { await s.done(); }
});

t('中3 服務回 400 不無限重試，一次就停下並說清楚', async () => {
  const s = await scene({ setup: state => { state.fail = 'bad_request'; } });
  try {
    await addWhole(s.page, '被拒');
    await s.page.waitFor("document.querySelector('#status').textContent.includes('沒存進去')");
    const before = s.state.draftPuts;
    // 重試會在 1.5 秒後發生；等過那段時間確認沒有再送
    await new Promise(resolve => setTimeout(resolve, 2000));
    assert.equal(s.state.draftPuts, before);
  } finally { await s.done(); }
});

t('低a 改同一則時再點它，不用舊字開小框', async () => {
  const s = await scene({ setup: threeNotes });
  try {
    await s.page.waitFor(savedWith('第三則'));
    await s.page.evaluate("[...document.querySelectorAll('#list button.say')][0].click()");
    await s.page.evaluate("document.querySelector('#comment').select()");
    await s.page.type('新字');
    await s.page.evaluate("[...document.querySelectorAll('#list button.say')][0].click()");
    assert.equal(await s.page.evaluate("document.querySelector('#comment').value"), '新字');
  } finally { await s.done(); }
});

t('低b 圖片還沒載完時不能圈', async () => {
  let release;
  const s = await scene({ noWait: true, setup: state => { state.pageHold = new Promise(resolve => { release = resolve; }); } });
  try {
    await s.page.waitFor("document.querySelectorAll('#files button').length > 0");
    await s.page.drag([0.2, 0.2], [0.8, 0.8]);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true);
    s.state.pageHold = null;
    release();
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await s.page.drag([0.2, 0.2], [0.8, 0.8]);
    await s.page.waitFor("document.querySelector('#editor').hidden === false");
  } finally { await s.done(); }
});

t('低c ⇧⌘Z 不撤銷；⌘Z 只撤這次新加的，不動送過或接回的', async () => {
  const s = await scene({ count: 1, setup: restoredSetup });
  try {
    await s.page.press('z', { modifiers: 2 });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(s.state.files[0].marks.length, 2);
    await s.page.press('z', { modifiers: 10 });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(s.state.files[0].marks.length, 2);
  } finally { await s.done(); }
});

t('低d 打了字再按短語鈕，打的字不會被換掉', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('我的字');
    await s.page.evaluate("[...document.querySelectorAll('#phrases button')][0].click()");
    assert.match(await s.page.evaluate("document.querySelector('#comment').value"), /我的字/);
    assert.equal(s.state.files[0].marks.length, 0);
  } finally { await s.done(); }
});

// ---- C-78～C-81：送出只能按按鈕、確認框、重開停的頁、送完的說明 ----

const confirmOpen = "document.querySelector('#confirm') && document.querySelector('#confirm').hidden === false";
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

t('C-78 ⌘Enter 與 Ctrl+Enter 不送出（小框沒開）', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '不送');
    await s.page.waitFor(savedWith('不送'));
    await s.page.press('Enter', { modifiers: 2 });
    await s.page.press('Enter', { modifiers: 4 });
    await pause(200);
    assert.equal(s.state.plan, null);
    assert.equal(await s.page.evaluate(confirmOpen), false);
  } finally { await s.done(); }
});

t('C-78 小框開著時 ⌘Enter 也不送出，字也不成一則', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('不成一則');
    await s.page.press('Enter', { modifiers: 2 });
    await pause(200);
    assert.equal(s.state.plan, null);
    assert.equal(s.state.files[0].marks.length, 0);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), false);
  } finally { await s.done(); }
});

t('C-78 畫面上沒有 ⌘Enter 送出的提示', async () => {
  const s = await scene();
  try {
    assert.equal(await s.page.evaluate("document.body.textContent.includes('⌘Enter')"), false);
  } finally { await s.done(); }
});

t('C-79 按送出只出現確認「送出 N 則意見？」，焦點在「再看看」', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '甲');
    await addWhole(s.page, '乙');
    await s.page.waitFor(savedWith('乙'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    assert.equal(await s.page.evaluate("document.querySelector('#confirm-text').textContent"), '送出 2 則意見？');
    assert.equal(await s.page.evaluate("document.activeElement.id"), 'confirm-back');
    assert.equal(s.state.plan, null);
  } finally { await s.done(); }
});

t('C-79 Esc 同「再看看」，意見都在、不送', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '留著');
    await s.page.waitFor(savedWith('留著'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    await s.page.press('Escape');
    await s.page.waitFor(`${confirmOpen} === false`);
    assert.equal(s.state.files[0].marks.length, 1);
    assert.equal(s.state.plan, null);
  } finally { await s.done(); }
});

t('C-79 雙擊送出鈕不會送', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '雙擊');
    await s.page.waitFor(savedWith('雙擊'));
    const [x, y] = await s.page.evaluate(`(() => { const r = document.querySelector('#send').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    for (const clickCount of [1, 2]) {
      await s.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount });
      await s.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount });
    }
    await pause(300);
    assert.equal(s.state.plan, null);
    assert.equal(await s.page.evaluate(confirmOpen), true);
  } finally { await s.done(); }
});

t('C-79 按住 Enter 不會一路送出', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '按住');
    await s.page.waitFor(savedWith('按住'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    for (let i = 0; i < 3; i++) await s.page.press('Enter');
    await pause(200);
    assert.equal(s.state.plan, null);
    assert.equal(s.state.submitted, null);
  } finally { await s.done(); }
});

t('C-79 確認開著時其他快捷鍵不作用', async () => {
  const s = await scene({ count: 2 });
  try {
    await addWhole(s.page, '不動');
    await s.page.waitFor(savedWith('不動'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    await s.page.press('ArrowRight');
    await s.page.press('z', { modifiers: 2 });
    await pause(200);
    assert.match(await s.page.evaluate("document.querySelector('#title').textContent"), /slide-01/);
    assert.equal(s.state.files[0].marks.length, 1);
    assert.equal(await s.page.evaluate(confirmOpen), true);
  } finally { await s.done(); }
});

t('C-79 只有確認框的「送出」會送', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '確認後送');
    await s.page.waitFor(savedWith('確認後送'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    await s.page.evaluate("document.querySelector('#confirm-send').click()");
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    assert.deepEqual(s.state.submitted[0].marks.map(m => m.comment), ['確認後送']);
  } finally { await s.done(); }
});

t('C-79 後面還有沒圈過的頁：第 16～23 張還沒有意見', async () => {
  const s = await scene({ setup: state => { state.files[14].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '第15張', input: 'typed' }]; } });
  try {
    await s.page.waitFor("document.querySelector('#files').textContent.includes('1 則意見')");
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    assert.equal(await s.page.evaluate("document.querySelector('#confirm-rest').textContent"), '第 16～23 張還沒有意見');
  } finally { await s.done(); }
});

t('C-79 只剩一張寫「第 a 張」', async () => {
  const s = await scene({ setup: state => { state.files[21].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '第22張', input: 'typed' }]; } });
  try {
    await s.page.evaluate("document.querySelectorAll('#files button')[21].click()");
    await s.page.waitFor("document.querySelector('#title').textContent.includes('slide-22')");
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    assert.equal(await s.page.evaluate("document.querySelector('#confirm-rest').textContent"), '第 23 張還沒有意見');
  } finally { await s.done(); }
});

t('C-79 小框裡有字時按送出：先存成一則，N 含它', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('小框的字');
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    assert.equal(await s.page.evaluate("document.querySelector('#confirm-text').textContent"), '送出 1 則意見？');
    await s.page.evaluate("document.querySelector('#confirm-back').click()");
    await s.page.waitFor("document.querySelector('#status').textContent === '已存'");
    assert.deepEqual(s.state.files[0].marks.map(m => m.comment), ['小框的字']);
  } finally { await s.done(); }
});

t('C-80 接回已送出過的意見：停在最後一個有意見的頁的下一頁', async () => {
  const s = await scene({
    count: 23,
    setup: state => {
      state.files[4].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '早', input: 'typed', sent: true }];
      state.files[9].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '晚', input: 'typed', sent: true }];
      state.files[4].restored = true;
    },
  });
  try {
    await s.page.waitFor("document.querySelector('#title').textContent.includes('slide-11')");
    assert.equal(await s.page.evaluate("document.querySelector('#page-number').textContent"), '11 / 23');
  } finally { await s.done(); }
});

t('C-80 已是最後一頁就停在最後一頁', async () => {
  const s = await scene({
    count: 1,
    pages: 2,
    setup: state => { state.files[0].marks = [{ page: 2, box: null, itemId: null, label: '整頁', comment: '末頁', input: 'typed', sent: true }]; },
  });
  try {
    await s.page.waitFor("document.querySelector('#page-number').textContent === '2 / 2'");
  } finally { await s.done(); }
});

t('C-80 沒有送出過的意見：照原樣從第一頁開始', async () => {
  const s = await scene({
    count: 23,
    setup: state => { state.files[9].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '未送', input: 'typed' }]; state.files[9].restored = true; },
  });
  try {
    await s.page.waitFor("document.querySelector('#title').textContent.includes('slide-01')");
  } finally { await s.done(); }
});

t('C-81 送完的畫面說明：要接著圈，請 AI 用同樣的檔再開一次', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '送完');
    await s.page.waitFor(savedWith('送完'));
    await sendNow(s.page);
    await s.page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    assert.equal(await s.page.evaluate("document.querySelector('#done').hidden"), false);
    assert.match(await s.page.evaluate("document.querySelector('#done').textContent"), /要接著圈，請 AI 用同樣的檔再開一次/);
  } finally { await s.done(); }
});

t('C-79 按住 Enter 的重複鍵不開出整頁意見；關掉確認框後焦點回到送出鈕', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '重複鍵');
    await s.page.waitFor(savedWith('重複鍵'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    await s.page.press('Enter');
    await s.page.waitFor(`${confirmOpen} === false`);
    assert.equal(await s.page.evaluate("document.activeElement.id"), 'send');
    for (let i = 0; i < 3; i++) await s.page.press('Enter', { repeat: true });
    await pause(200);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true);
    assert.equal(s.state.plan, null);
  } finally { await s.done(); }
});

t('C-79 確認框開著時 Tab 走不到背景的按鈕', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '不跳出');
    await s.page.waitFor(savedWith('不跳出'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    for (let i = 0; i < 4; i++) await s.page.press('Tab');
    assert.notEqual(await s.page.evaluate("document.activeElement.closest('#confirm')"), null);
    assert.equal(await s.page.evaluate("document.querySelector('#side').inert"), true);
  } finally { await s.done(); }
});

// ---- #96：#85 審查補的測試 ----

t('#96-1 點開送過的意見、沒改就換頁：仍是送過，不會因此重送成未送出', async () => {
  const s = await scene({ count: 1, pages: 3, setup: state => { state.files[0].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '送過', input: 'typed', sent: true }]; } });
  try {
    await s.page.waitFor("document.querySelector('#list .say')");
    await s.page.evaluate("document.querySelector('#list .say').click()");
    await s.page.waitFor("document.querySelector('#editor').hidden === false");
    await s.page.evaluate("document.querySelector('#next').click()");
    await s.page.waitFor("document.querySelector('#page-number').textContent === '2 / 3'");
    await s.page.waitFor("document.querySelector('#status').textContent === '已存'");
    assert.equal(s.state.files[0].marks[0].sent, true);
    assert.equal(s.state.plan, null);
  } finally { await s.done(); }
});

t('#96-2 確認框的則數不含送過的：一則送過、一則新的，寫 1 則', async () => {
  const s = await scene({ setup: state => { state.files[0].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '送過', input: 'typed', sent: true }]; } });
  try {
    await addWhole(s.page, '新的');
    await s.page.waitFor(savedWith('新的'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    assert.equal(await s.page.evaluate("document.querySelector('#confirm-text').textContent"), '送出 1 則意見？');
  } finally { await s.done(); }
});

t('#96-3 全部都送過時，「送出」不能按', async () => {
  const s = await scene({ count: 1, setup: state => { state.files[0].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '送過', input: 'typed', sent: true }]; } });
  try {
    await s.page.waitFor("document.querySelector('#list .say')");
    assert.equal(await s.page.evaluate("document.querySelector('#send').disabled"), true);
    await s.page.evaluate("document.querySelector('#send').click()");
    await pause(200);
    assert.equal(await s.page.evaluate(confirmOpen), false);
  } finally { await s.done(); }
});

t('#96-4 按住 Enter 的重複鍵不會讓確認框開開關關', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '開關');
    await s.page.waitFor(savedWith('開關'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    await s.page.press('Enter');
    await s.page.waitFor(`${confirmOpen} === false`);
    for (let i = 0; i < 5; i++) await s.page.press('Enter', { repeat: true });
    await pause(200);
    assert.equal(await s.page.evaluate(confirmOpen), false);
    assert.equal(s.state.plan, null);
  } finally { await s.done(); }
});

t('#96-5 圖還沒畫完時按 Enter，圖畫好後整頁意見仍會開（不默默丟掉）', async () => {
  let release;
  const s = await scene({ noWait: true, setup: state => { state.pageHold = new Promise(resolve => { release = resolve; }); } });
  try {
    await s.page.waitFor("document.querySelectorAll('#files button').length > 0");
    await s.page.press('Enter');
    await pause(100);
    s.state.pageHold = null;
    release();
    await s.page.waitFor("document.querySelector('#editor').hidden === false");
    assert.equal(await s.page.evaluate("document.querySelector('#target').textContent"), '整頁');
  } finally { await s.done(); }
});

t('#96-6 按住 Shift+Enter 可以連續換行，不存成意見', async () => {
  const s = await scene();
  try {
    await s.page.press('Enter');
    await s.page.type('甲');
    await s.page.press('Enter', { modifiers: 8, repeat: true });
    await s.page.press('Enter', { modifiers: 8, repeat: true });
    await s.page.press('Enter', { modifiers: 8, repeat: true });
    await s.page.type('乙');
    assert.equal(await s.page.evaluate("document.querySelector('#comment').value"), '甲\n\n\n乙');
    assert.equal(s.state.files[0].marks.length, 0);
  } finally { await s.done(); }
});

t('#96-7 圖片載入失敗：顯示說明、不能圈、清單仍可用', async () => {
  const s = await scene({ noWait: true, setup: state => { state.pageFail = true; state.files[0].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '舊', input: 'typed' }]; } });
  try {
    await s.page.waitFor("document.querySelector('#status').textContent.includes('圖片載入失敗')");
    await s.page.drag([0.2, 0.2], [0.8, 0.8]);
    await pause(200);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true);
    assert.match(await s.page.evaluate("document.querySelector('#files').textContent"), /1 則意見/);
  } finally { await s.done(); }
});

t('#96-8 清單的頁碼是跨檔的第幾頁', async () => {
  const s = await scene({
    count: 2,
    pages: 2,
    setup: state => { state.files[1].marks = [{ page: 1, box: null, itemId: null, label: '整頁', comment: '第二檔', input: 'typed' }]; },
  });
  try {
    await s.page.evaluate("document.querySelectorAll('#files button')[1].click()");
    await s.page.waitFor("document.querySelector('#list .where')");
    assert.match(await s.page.evaluate("document.querySelector('#list .where').textContent"), /^第 3 頁/);
  } finally { await s.done(); }
});

t('#96-9 連按兩下送出：沒有文字反白，焦點在確認框的「再看看」', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '連點');
    await s.page.waitFor(savedWith('連點'));
    const [x, y] = await s.page.evaluate(`(() => { const r = document.querySelector('#send').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    for (const clickCount of [1, 2]) {
      await s.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount });
      await s.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount });
    }
    await s.page.waitFor(confirmOpen);
    assert.equal(await s.page.evaluate("window.getSelection().toString()"), '');
    // 按鈕文字本身不可反白（雙擊的第一下不會選字）
    assert.equal(await s.page.evaluate("getComputedStyle(document.querySelector('#send')).userSelect"), 'none');
    assert.equal(await s.page.evaluate("document.activeElement.id"), 'confirm-back');
    assert.equal(s.state.plan, null);
  } finally { await s.done(); }
});

t('#96-10 整頁 Enter 等圖時就換頁：圖畫好後不會在新頁自己開小框', async () => {
  let release;
  const s = await scene({ noWait: true, count: 2, setup: state => { state.pageHold = new Promise(resolve => { release = resolve; }); } });
  try {
    await s.page.waitFor("document.querySelectorAll('#files button').length > 0");
    await s.page.press('Enter');
    await s.page.press('ArrowRight');
    await pause(100);
    s.state.pageHold = null;
    release();
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await pause(300);
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true);
    assert.match(await s.page.evaluate("document.querySelector('#title').textContent"), /slide-02/);
  } finally { await s.done(); }
});

t('#96-11 確認框開著時按住 Shift+Enter，確認框不會開開關關', async () => {
  const s = await scene();
  try {
    await addWhole(s.page, '不開關');
    await s.page.waitFor(savedWith('不開關'));
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor(confirmOpen);
    // 每一個重複鍵之後都要看得到確認框開著（四次正好開關抵銷，只看最後會假綠）
    for (let i = 0; i < 4; i++) {
      await s.page.press('Enter', { modifiers: 8, repeat: true });
      await pause(50);
      assert.equal(await s.page.evaluate(confirmOpen), true, `第 ${i + 1} 個 Shift+Enter 重複鍵後，確認框不應關掉`);
    }
    assert.equal(s.state.plan, null);
  } finally { await s.done(); }
});

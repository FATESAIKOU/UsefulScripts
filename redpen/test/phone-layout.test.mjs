// 圈選畫面的手機版面（DESIGN 第 13 節 C-183～C-196，#139）。會開真的無頭 Chrome，請在 flock 內跑。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeServer } from './fake-server.mjs';
import { openBrowser, openPage, withTimeout } from './browser.mjs';
import { NARROW, PHONE_LANDSCAPE } from '../ui/view/layout.js';

// 每一條測試的時限：卡住就在 60 秒內失敗，不掛住整組
const t = (name, fn) => test(name, { timeout: 60000 }, fn);

const browser = await openBrowser();
after(() => withTimeout(browser.close(), 15000, '關閉 Chrome').catch(error => console.error(error.message)));

// 開一個分頁、量成指定的視窗大小；notes 是假服務裡的既有意見數（沒送出）
async function phone(width, height, { notes = 2, fakeIo = false, dark = false, touch = false, marks = null, setup = null } = {}) {
  const server = await fakeServer({ count: 1, pages: 3 });
  const list = marks ?? Array.from({ length: notes }, (_, i) => ({
    id: `m${i + 1}`, page: 1, box: { x: 10 + i * 20, y: 10 + i * 20, w: 30, h: 20 }, itemId: null, label: '段落', comment: `意見${i + 1}`, input: 'typed',
  }));
  server.state.files[0].marks = list;
  setup?.(server.state);
  let page;
  try {
    page = await openPage(browser, fakeIo ? `${server.url.split('#')[0]}fake-io.html?marks=${list.length}` : server.url);
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 900 });
    if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    if (touch) {
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: 'coarse' }] });
    }
    await page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined && document.querySelector('#status').textContent === '已存'");
  } catch (error) {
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

// 畫面上看得到的按鈕（自己與祖先都沒被隱藏）：位置與大小
const VISIBLE = `(() => {
  const shown = el => { for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (e.hidden || cs.display === 'none' || cs.visibility === 'hidden') return false; } return true; };
  return [...document.querySelectorAll('button')].filter(shown).map(b => { const r = b.getBoundingClientRect(); return { id: b.id, text: b.textContent.trim(), left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height }; });
})()`;

// 看得到的按鈕有沒有小於 44、或伸到視窗外（回傳違規的清單，空的就是過）
async function problemsOf(p) {
  const vp = await p.evaluate('({ w: innerWidth, h: innerHeight })');
  return (await p.evaluate(VISIBLE))
    .filter(b => b.w < 44 || b.h < 44 || b.left < -0.5 || b.top < -0.5 || b.right > vp.w + 0.5 || b.bottom > vp.h + 0.5)
    .map(b => b.id || b.text);
}

// 拉一個框（畫布的比例座標），小框開在框旁；再輸入一段字
async function openBox(p, text = '') {
  await p.drag([0.2, 0.3], [0.6, 0.5]);
  await p.waitFor("document.querySelector('#editor').hidden === false");
  if (text) await p.type(text);
}

// 元素中心的視窗座標
const centerOf = (p, selector) => p.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);

// 用滑鼠點一下元素中心
async function clickEl(p, selector) {
  const [x, y] = await centerOf(p, selector);
  await p.mouse('mouseMoved', x, y, 0);
  await p.mouse('mousePressed', x, y);
  await p.mouse('mouseReleased', x, y);
}

// ---- C-183 版面判斷只放一處；字串和 style.css 的 media query 一樣 ----

t('C-183 版面判斷只在 view/layout.js：matchMedia 只出現在那一檔；窄版與橫拿的字串和 style.css 的 @media 一樣', async () => {
  const css = await readFile(new URL('../ui/style.css', import.meta.url), 'utf8');
  assert.ok(css.includes(`@media ${NARROW} {`), `style.css 沒有 @media ${NARROW}`);
  assert.ok(css.includes(`@media ${PHONE_LANDSCAPE} {`), `style.css 沒有 @media ${PHONE_LANDSCAPE}`);
  const files = ['app.js', 'logic/state.js', 'logic/sync.js', 'view/canvas.js', 'view/deps.js', 'view/dom.js', 'view/drawer.js', 'view/editor.js', 'view/input.js', 'view/screen.js', 'view/submit.js'];
  for (const f of files) assert.doesNotMatch(await readFile(new URL(`../ui/${f}`, import.meta.url), 'utf8'), /matchMedia/, `${f} 自己量版面`);
});

// ---- C-184 窄版直拿：不橫向捲動；看得到的按鈕都 ≥ 44 且在視窗內 ----

for (const [w, h] of [[390, 844], [360, 640]]) {
  t(`C-184 窄版直拿 ${w}×${h}：不橫向捲動；看得到的按鈕都 ≥ 44×44 且在視窗內`, async () => {
    const s = await phone(w, h);
    try {
      assert.equal(await s.page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true, '橫向捲動了');
      assert.deepEqual(await problemsOf(s.page), []);
      assert.equal(await s.page.evaluate("document.querySelector('#undo').disabled"), true, '沒有可撤的，撤銷要停用');
      assert.equal(s.page.errors.length, 0, s.page.errors.join('\n'));
    } finally { await s.done(); }
  });
}

// ---- C-185 橫拿：圖在左、右欄是清單與控制；看得到的按鈕都 ≥ 44 且在視窗內 ----

t('C-185 橫拿 844×390：圖在左、清單在右欄；看得到的按鈕都 ≥ 44×44 且在視窗內', async () => {
  const s = await phone(844, 390);
  try {
    const [stageRight, listLeft, listVisible] = await s.page.evaluate("[document.querySelector('#stage').getBoundingClientRect().right, document.querySelector('#list').getBoundingClientRect().left, getComputedStyle(document.querySelector('#list')).display !== 'none']");
    assert.equal(listVisible, true, '橫拿時清單要在右欄看得到');
    assert.ok(stageRight <= listLeft + 0.5, `圖（右緣 ${stageRight}）和清單（左緣 ${listLeft}）重疊`);
    assert.deepEqual(await problemsOf(s.page), []);
  } finally { await s.done(); }
});

// ---- C-186 短版（可用高 < 240，小框開著）：只剩輸入框、換行、取消；取消不存字；超字提示在輸入框下面 ----

t('C-186 短版 390×230：小框開著時只剩輸入框與取消；取消不存字；超字提示在輸入框下面', async () => {
  const s = await phone(390, 230);
  try {
    await openBox(s.page, '');
    await s.page.type('丟掉的字');
    const before = { marks: s.state.files[0].marks.length, puts: s.state.draftPuts };
    assert.equal(await s.page.evaluate("document.querySelector('#stage').offsetParent"), null, '短版時圖區要收起來');
    assert.equal(await s.page.evaluate("document.querySelector('#cancel').offsetParent"), null, '短版時頁首收起來');
    const shown = (await s.page.evaluate(VISIBLE)).map(b => b.id);
    assert.deepEqual(shown.filter(id => id !== 'close'), [], `短版只留取消，不該再顯示：${shown}`);
    assert.deepEqual(shown, ['close'], '短版只剩右邊的取消');
    await s.page.evaluate("document.querySelector('#comment').value = '字'.repeat(2001); document.querySelector('#comment').dispatchEvent(new Event('input'))");
    const box = await s.page.evaluate("(() => { const a = document.querySelector('#comment').getBoundingClientRect(), b = document.querySelector('#limit').getBoundingClientRect(); return { below: b.top >= a.bottom - 0.5, visible: getComputedStyle(document.querySelector('#limit')).display !== 'none', inside: b.bottom <= innerHeight + 0.5 }; })()");
    assert.deepEqual(box, { below: true, visible: true, inside: true }, '超字的提示要在輸入框下面、看得到');
    await s.page.evaluate("document.querySelector('#comment').value = '丟掉的字'; document.querySelector('#comment').dispatchEvent(new Event('input'))");
    await clickEl(s.page, '#close');
    await s.page.waitFor("document.querySelector('#editor').hidden === true");
    assert.equal(s.state.files[0].marks.length, before.marks, '取消不該把字存成一則');
    assert.equal(s.state.draftPuts, before.puts, '取消不該送草稿');
    assert.equal(s.page.errors.length, 0, s.page.errors.join('\n'));
  } finally { await s.done(); }
});

// ---- C-187 撤銷：小框關著時拿掉這次新加的最後一則；沒有可撤的停用；小框開著時撤銷等同取消 ----

t('C-187 撤銷：拿掉這次新加的最後一則；沒有可撤的停用；小框開著時撤銷等同取消（不存）', async () => {
  const s = await phone(1280, 800, { notes: 0 });
  try {
    const undoOff = () => s.page.evaluate("document.querySelector('#undo').disabled");
    assert.equal(await undoOff(), true, '什麼都沒加：停用');
    await openBox(s.page, '甲');
    await s.page.press('Enter');
    await s.page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelectorAll('#list .note').length === 1");
    assert.equal(await undoOff(), false, '有這次新加的一則：可撤');
    await s.page.evaluate("document.querySelector('#undo').click()");
    await s.page.waitFor("document.querySelectorAll('#list .note').length === 0");
    assert.equal(await undoOff(), true, '撤完了：再停用');
    await openBox(s.page, '乙');
    assert.equal(await undoOff(), false, '小框開著：撤銷＝取消，可以按');
    await s.page.evaluate("document.querySelector('#undo').click()");
    await s.page.waitFor("document.querySelector('#editor').hidden === true");
    await s.page.waitFor("document.querySelector('#status').textContent === '已存'");
    assert.equal(s.state.files[0].marks.length, 0, '取消不存成一則');
    assert.equal(s.page.errors.length, 0, s.page.errors.join('\n'));
  } finally { await s.done(); }
});

// ---- C-188 back：確認框 → 小框 → 抽屜，一次關一層 ----

t('C-188 back 一次關一層：確認框 → 小框 → 抽屜（窄版，確認框與抽屜同時開著）', async () => {
  const s = await phone(390, 844, { fakeIo: true, notes: 1 });
  try {
    const back = () => s.page.evaluate('window.__screen.back()');
    await clickEl(s.page, '#open-notes');
    await s.page.waitFor("document.documentElement.dataset.drawer === 'notes'");
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    assert.equal(await back(), true, '確認框開著：先關它');
    assert.equal(await s.page.evaluate("document.querySelector('#confirm').hidden"), true);
    assert.equal(await s.page.evaluate("document.documentElement.dataset.drawer"), 'notes', '抽屜還開著');
    assert.equal(await back(), true, '抽屜：關抽屜');
    assert.equal(await s.page.evaluate("document.documentElement.dataset.drawer"), '');
    assert.equal(await back(), false, '都沒開：回 false，呼叫的人再決定要不要離開');
    assert.equal(s.page.errors.length, 0, s.page.errors.join('\n'));
  } finally { await s.done(); }
});

// ---- C-189 一次只開一個內層：小框開著時抽屜的鈕看不到；抽屜開著時開小框，抽屜收起 ----

t('C-189 一次只開一個內層：小框開著時抽屜的鈕看不到；抽屜開著時開小框，抽屜收起', async () => {
  const s = await phone(390, 844, { fakeIo: true, notes: 1 });
  try {
    await clickEl(s.page, '#open-notes');
    await s.page.waitFor("document.documentElement.dataset.drawer === 'notes'");
    await openBox(s.page, '');
    assert.equal(await s.page.evaluate("document.documentElement.dataset.drawer"), '', '小框開了：抽屜收起');
    assert.equal(await s.page.evaluate("getComputedStyle(document.querySelector('#list')).display"), 'none');
    assert.equal(await s.page.evaluate("document.querySelector('#open-notes').offsetParent"), null, '小框開著時抽屜的鈕不顯示');
    assert.equal(s.page.errors.length, 0, s.page.errors.join('\n'));
  } finally { await s.done(); }
});

// ---- C-190 送出確認兩顆鈕直排；窄版「不送了」先再問一次；電腦寬度照舊直接取消 ----

t('C-190 窄版：確認框的兩顆鈕直排、各 ≥ 44；「不送了」先再問一次，按了確認才取消', async () => {
  const s = await phone(390, 844);
  try {
    await clickEl(s.page, '#cancel');
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    assert.equal(s.state.cancelled, false, '先問，還沒取消');
    const [a, b] = await s.page.evaluate("[document.querySelector('#confirm-back').getBoundingClientRect(), document.querySelector('#confirm-send').getBoundingClientRect()].map(r => ({ top: r.top, bottom: r.bottom, left: r.left, h: r.height, w: r.width }))");
    assert.ok(a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5, '兩顆鈕要上下排');
    assert.ok(a.h >= 44 && b.h >= 44, `鈕高不到 44：${a.h}、${b.h}`);
    assert.equal(await s.page.evaluate("document.querySelector('#confirm-send').textContent"), '不送了');
    await clickEl(s.page, '#confirm-send');
    await s.page.waitFor("document.querySelector('#status').textContent === '已取消，可以關掉'");
    assert.equal(s.state.cancelled, true);
  } finally { await s.done(); }
});

t('C-190 電腦寬度：「不送了」直接取消，沒有再問', async () => {
  const s = await phone(1280, 800);
  try {
    await s.page.evaluate("document.querySelector('#cancel').click()");
    await s.page.waitFor("document.querySelector('#status').textContent === '已取消，可以關掉'");
    assert.equal(s.state.cancelled, true);
    assert.equal(await s.page.evaluate("document.querySelector('#confirm').hidden"), true);
  } finally { await s.done(); }
});

// ---- C-191 電腦寬度的版面位置不變；窄版才有的鈕在電腦寬度不顯示 ----

t('C-191 電腦寬度 1280×800：標題列在 (220, 48) 高 48、圖區從 48 起（和改前一樣）；窄版的鈕不顯示', async () => {
  const s = await phone(1280, 800);
  try {
    const r = await s.page.evaluate("(() => { const b = document.querySelector('.bar').getBoundingClientRect(), st = document.querySelector('#stage').getBoundingClientRect(), n = document.querySelector('#notes').getBoundingClientRect(); return { bar: [b.left, b.top, b.height], stageTop: st.top, notesLeft: n.left, hidden: ['undo', 'open-notes', 'nl'].map(id => getComputedStyle(document.getElementById(id)).display) }; })()");
    assert.ok(Math.abs(r.bar[0] - 220) < 1 && Math.abs(r.bar[1] - 48) < 1 && Math.abs(r.bar[2] - 48) < 1, `標題列是 ${r.bar}`);
    assert.ok(Math.abs(r.stageTop - 48) < 1, `圖區的頂是 ${r.stageTop}`);
    assert.equal(r.notesLeft, 980);
    assert.deepEqual(r.hidden, ['none', 'none', 'none']);
  } finally { await s.done(); }
});

// ---- C-192 觸控裝置不顯示快捷鍵提示 ----

t('C-192 觸控裝置（pointer: coarse）不顯示快捷鍵提示；一般滑鼠才顯示', async () => {
  const s = await phone(1280, 800, { touch: true });
  try {
    assert.equal(await s.page.evaluate("matchMedia('(pointer: coarse)').matches"), true, '模擬的觸控沒生效');
    assert.equal(await s.page.evaluate("getComputedStyle(document.querySelector('.keys')).display"), 'none');
  } finally { await s.done(); }
});

// ---- C-193 換行鈕與短語按下時，輸入框留著焦點（鍵盤不收起）----

t('C-193 換行鈕與短語按下時輸入框保留焦點；換行真的插入、短語接在字後面', async () => {
  const s = await phone(390, 844);
  try {
    await openBox(s.page, '已經打的字');
    // 焦點要在「按下的那一刻」就留在輸入框（鍵盤才不會先收起來），所以在 mousePressed 與 mouseReleased 之間看
    const press = async selector => {
      const [x, y] = await centerOf(s.page, selector);
      await s.page.mouse('mouseMoved', x, y, 0);
      await s.page.mouse('mousePressed', x, y);
      const focused = await s.page.evaluate('document.activeElement.id');
      await s.page.mouse('mouseReleased', x, y);
      return focused;
    };
    assert.equal(await press('#nl'), 'comment', '按換行的那一刻焦點不能離開輸入框');
    assert.match(await s.page.evaluate("document.querySelector('#comment').value"), /字\n$/);
    assert.equal(await press('#phrases button'), 'comment', '按短語的那一刻焦點不能離開輸入框');
    assert.match(await s.page.evaluate("document.querySelector('#comment').value"), /，字太小$/);
    assert.equal(s.page.errors.length, 0, s.page.errors.join('\n'));
  } finally { await s.done(); }
});

// ---- C-194 深色用同一組顏色變數 ----

t('C-194 深色：正文顏色跟著深色的變數（同一組 :root 變數）', async () => {
  const s = await phone(390, 844, { dark: true });
  try {
    assert.equal(await s.page.evaluate("getComputedStyle(document.body).color"), 'rgb(236, 233, 227)');
  } finally { await s.done(); }
});

// ---- C-195 窄版的頁碼鈕開頁的抽屜；意見清單抽屜最高 70%、底端在視窗內 ----

t('C-195 窄版：頁碼鈕開頁的抽屜；意見清單抽屜最高 70% 且在視窗內（清單自己捲）', async () => {
  const s = await phone(390, 844, { notes: 30 });
  try {
    await clickEl(s.page, '#page-number');
    await s.page.waitFor("document.documentElement.dataset.drawer === 'pages'");
    assert.equal(await s.page.evaluate("getComputedStyle(document.querySelector('#files')).display"), 'block');
    assert.equal(await s.page.evaluate("getComputedStyle(document.querySelector('#list')).display"), 'none');
    await clickEl(s.page, '#page-number');
    await s.page.waitFor("document.documentElement.dataset.drawer === ''");
    await clickEl(s.page, '#open-notes');
    await s.page.waitFor("document.documentElement.dataset.drawer === 'notes'");
    const list = await s.page.evaluate("(() => { const r = document.querySelector('#list').getBoundingClientRect(); return { h: r.height, bottom: r.bottom, scrolls: document.querySelector('#list').scrollHeight > document.querySelector('#list').clientHeight }; })()");
    assert.ok(list.h <= 0.7 * 844 + 0.5, `清單高 ${list.h} 超過 70%`);
    assert.ok(list.bottom <= 844 + 0.5, '清單底端伸到視窗外');
    assert.equal(list.scrolls, true, '三十則要能捲');
  } finally { await s.done(); }
});

// ---- C-196 窄版的小框貼在看得到區域底端，左右各留 8、離底 8 ----

t('C-196 窄版小框：左右各 8、離底 8（沒有軟鍵盤時）', async () => {
  const s = await phone(390, 844);
  try {
    await openBox(s.page, '字');
    const r = await s.page.evaluate("(() => { const b = document.querySelector('#editor').getBoundingClientRect(); return { left: b.left, right: innerWidth - b.right, bottom: innerHeight - b.bottom }; })()");
    assert.deepEqual(r, { left: 8, right: 8, bottom: 8 });
  } finally { await s.done(); }
});

// ---- C-197 窄版：要看的狀態說明放在頂列下的提示列，整段看得全、不蓋按鈕；頂列的 status 收起 ----

// 第 2 頁的第 1 塊讀不到（假服務只擋這一次）→ 狀態是「圖片載入失敗」
async function failPageTwo(s) {
  s.state.failOnce = '/api/page/0/1/0';
  await s.page.evaluate("document.querySelector('#next').click()");
  await s.page.waitFor("document.querySelector('#status').textContent === '圖片載入失敗'");
}

t('C-197 窄版：要看的說明放在頂列下的提示列，整段看得全、不蓋住按鈕；頂列的 status 收起', async () => {
  const s = await phone(390, 844);
  try {
    await failPageTwoForever(s);
    const r = await s.page.evaluate(`(() => {
      const n = document.querySelector('#notice'); const b = n.getBoundingClientRect(); const c = document.querySelector('#canvas').getBoundingClientRect();
      return { text: n.textContent, shown: getComputedStyle(n).display !== 'none', statusDisplay: getComputedStyle(document.querySelector('#status')).display, statusWidth: document.querySelector('#status').offsetWidth,
        clipped: n.scrollHeight > n.clientHeight + 1, top: b.top, bottom: b.bottom, canvasTop: c.top,
        overlap: [...document.querySelectorAll('button')].filter(x => getComputedStyle(x).display !== 'none' && x.offsetParent && !x.closest('header')).map(x => x.getBoundingClientRect()).filter(q => q.bottom > b.top + 0.5 && q.top < b.bottom - 0.5).length };
    })()`);
    assert.equal(r.text, '圖片載入失敗');
    assert.equal(r.shown, true, '提示列沒有顯示');
    assert.ok(r.statusWidth <= 1, '頂列的 status 還看得到');
    assert.notEqual(r.statusDisplay, 'none', 'status 要留給報讀軟體（display: none 就不會唸）');
    assert.equal(r.clipped, false, '提示列的字被切掉');
    assert.ok(r.canvasTop >= r.bottom - 0.5, '圖伸到提示列底下');
    assert.equal(r.overlap, 0, '提示列蓋住了按鈕');
  } finally { await s.done(); }
});

// 持續失敗（每次取都失敗，不會自己恢復）：要看提示列的版面時用，免得自動重取成功得太快
async function failPageTwoForever(s) {
  s.state.pageFail = true;
  await s.page.evaluate("document.querySelector('#next').click()");
  await s.page.waitFor("document.querySelector('#status').textContent === '圖片載入失敗'");
}

// ---- C-198 窄版：短的狀態（已存、存中、小框未存）留在頂列，提示列不出現 ----

t('C-198 窄版：已存與小框未存的狀態留在頂列，提示列不出現', async () => {
  const s = await phone(390, 844);
  try {
    const saved = await s.page.evaluate("({ hidden: document.querySelector('#notice').hidden, status: document.querySelector('#status').textContent, statusShown: getComputedStyle(document.querySelector('#status')).display !== 'none' })");
    assert.deepEqual(saved, { hidden: true, status: '已存', statusShown: true });
    await openBox(s.page, '字');
    const typed = await s.page.evaluate("({ hidden: document.querySelector('#notice').hidden, status: document.querySelector('#status').textContent, statusShown: getComputedStyle(document.querySelector('#status')).display !== 'none' })");
    assert.deepEqual(typed, { hidden: true, status: '打字中', statusShown: true });
  } finally { await s.done(); }
});

t('C-198 窄版的短句在 320 寬也不截成「…」', async () => {
  const s = await phone(320, 568);
  try {
    await openBox(s.page, '字');
    const r = await s.page.evaluate("(() => { const st = document.querySelector('#status'); return { text: st.textContent, clipped: st.scrollWidth > st.clientWidth + 0.5 }; })()");
    assert.deepEqual(r, { text: '打字中', clipped: false });
  } finally { await s.done(); }
});

// ---- C-199 圖讀不到：手機與電腦的頂列都有「再試一次」；點了重取那張，成功後狀態恢復 ----

t('C-199 圖讀不到：頂列有「再試一次」（手機與電腦）；點了重取，成功後狀態恢復、圖畫出來', async () => {
  for (const [w, h] of [[390, 844], [1280, 800]]) {
    const s = await phone(w, h);
    try {
      await failPageTwo(s);
      assert.equal(await s.page.evaluate("document.querySelector('#retry').hidden"), false, `${w}×${h}：沒有「再試一次」`);
      await s.page.evaluate("document.querySelector('#retry').click()");
      await s.page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#canvas').dataset.drawn !== undefined");
      assert.equal(await s.page.evaluate("document.querySelector('#retry').hidden"), true, `${w}×${h}：成功後還留著按鈕`);
      assert.equal(await s.page.evaluate("document.querySelector('#notice').hidden"), true, `${w}×${h}：成功後提示列還在`);
    } finally { await s.done(); }
  }
});

// ---- C-200 電腦寬度的頁碼不是按鈕：點了什麼都不做，不收小框、不開抽屜，也不在 Tab 順序裡 ----

t('C-200 電腦寬度點頁碼什麼都不做（小框不收、不開抽屜）；頁碼不在 Tab 順序裡，窄版才是', async () => {
  const wide = await phone(1280, 800);
  try {
    await openBox(wide.page, '字');
    await clickEl(wide.page, '#page-number');
    const r = await wide.page.evaluate("({ drawer: document.documentElement.dataset.drawer, editor: !document.querySelector('#editor').hidden, tab: document.querySelector('#page-number').tabIndex })");
    assert.deepEqual(r, { drawer: '', editor: true, tab: -1 });
  } finally { await wide.done(); }
  const narrow = await phone(390, 844);
  try {
    assert.equal(await narrow.page.evaluate("document.querySelector('#page-number').tabIndex"), 0);
  } finally { await narrow.done(); }
});

// ---- C-201 窄版的頁碼組：‹ 與 › 離外框的距離相同，都在框裡 ----

t('C-201 窄版頁碼組：‹ 與 › 離外框兩邊的距離相同，都在框裡（直拿 390、320）', async () => {
  for (const [w, h] of [[390, 844], [320, 568]]) {
    const s = await phone(w, h);
    try {
      const r = await s.page.evaluate(`(() => {
        const p = document.querySelector('.pager').getBoundingClientRect();
        const a = document.querySelector('#previous').getBoundingClientRect(); const b = document.querySelector('#next').getBoundingClientRect();
        return { left: a.left - p.left, right: p.right - b.right, inside: a.left >= p.left && b.right <= p.right && a.top >= p.top && b.bottom <= p.bottom };
      })()`);
      assert.equal(r.left, r.right, `${w}：左 ${r.left} 右 ${r.right}`);
      assert.equal(r.inside, true, `${w}：箭頭不在框裡`);
    } finally { await s.done(); }
  }
});

// ---- C-202 短版小框開著：圖區滿寬（右半不留白），小框貼底 ----

t('C-202 短版小框開著（390×230）：圖區滿寬，小框貼底', async () => {
  const s = await phone(390, 230);
  try {
    await openBox(s.page, '字');
    const r = await s.page.evaluate("(() => { const m = document.querySelector('main#stage').getBoundingClientRect(); const e = document.querySelector('#editor').getBoundingClientRect(); return { left: m.left, right: m.right, w: innerWidth, editorBottom: innerHeight - e.bottom }; })()");
    assert.equal(r.left, 0, '圖區沒有從左緣開始');
    assert.equal(r.right, r.w, `圖區右緣 ${r.right} 不是滿寬 ${r.w}`);
    assert.equal(r.editorBottom, 8, '小框沒有貼底');
  } finally { await s.done(); }
});

// ---- C-203 設計文件與實作一致：短版小框沒有換行鈕，C-186 不寫「換行」 ----

t('C-203 DESIGN 的 C-186 不寫換行鈕；短版小框開著時換行鈕看不到；測試索引寫到最新的手機契約', async () => {
  const design = await readFile(new URL('../DESIGN.md', import.meta.url), 'utf8');
  const line = design.split('\n').find(l => l.startsWith('- **C-186**'));
  assert.ok(line, '找不到 C-186');
  assert.ok(!line.includes('換行'), 'C-186 還寫著換行');
  const ids = [...design.matchAll(/^- \*\*C-(\d+)\*\*/gm)].map(m => Number(m[1])).filter(n => n >= 183 && n <= 209);
  const index = design.match(/手機版面（C-183～C-(\d+)）/);
  assert.ok(index, 'DESIGN 測試索引找不到手機版面的範圍');
  assert.equal(Number(index[1]), Math.max(...ids), '測試索引沒寫到最新的手機契約');
  const s = await phone(390, 230);
  try {
    await openBox(s.page, '字');
    assert.equal(await s.page.evaluate("getComputedStyle(document.querySelector('#nl')).display"), 'none');
  } finally { await s.done(); }
});

// ---- C-204 很窄（320×568）不破版：沒有橫向捲動、按鈕都 ≥ 44 且在視窗內、送出鈕有字的寬 ----

t('C-204 320×568 不破版：不橫向捲動、按鈕都 ≥ 44 且在視窗內、送出鈕夠寬', async () => {
  const s = await phone(320, 568, { notes: 3 });
  try {
    assert.equal(await s.page.evaluate('document.documentElement.scrollWidth'), 320, '橫向捲動');
    assert.deepEqual(await problemsOf(s.page), []);
    const send = await s.page.evaluate("document.querySelector('#send').getBoundingClientRect().width");
    assert.ok(send >= 60, `送出鈕只有 ${send} 寬`);
  } finally { await s.done(); }
});

// ---- C-205 提示列（警告、上次寫的、接著圈）在窄版整段看得全，而且不把圖擠掉 ----

t('C-205 窄版：警告、上次寫的、接著圈的說明整段看得全，圖區不被擠掉', async () => {
  // 直向的頁（900×1600）才會把圖區的高用滿；橫向的頁中間會留空，蓋住了也看不出來
  const s = await phone(390, 844, { setup: st => {
    st.files[0].warnings = ['external_blocked']; st.files[0].restored = true;
    st.files[0].pages = Array.from({ length: 3 }, () => ({ width: 900, height: 1600, items: [], tiles: [{ y: 0, height: 1600 }] }));
  } });
  try {
    const r = await s.page.evaluate(`(() => {
      const band = document.querySelector('#band').getBoundingClientRect(); const c = document.querySelector('#canvas').getBoundingClientRect();
      const shown = id => getComputedStyle(document.getElementById(id)).display !== 'none';
      const st = document.querySelector('main#stage').getBoundingClientRect();
      return { warnings: shown('warnings'), restored: shown('restored'), clipped: [...document.querySelectorAll('#band > *')].some(e => e.scrollHeight > e.clientHeight + 1), bandBottom: band.bottom, canvasTop: c.top, canvasBottom: c.bottom, stageBottom: st.bottom, canvasH: c.height };
    })()`);
    assert.deepEqual([r.warnings, r.restored, r.clipped], [true, true, false]);
    // 提示列高度變了，圖區在下一個畫格重畫，等它畫完再量
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.ok(r.canvasTop >= r.bandBottom - 0.5, '圖伸到提示列底下');
    assert.ok(r.canvasH >= 200, `圖只剩 ${r.canvasH} 高`);
    assert.ok(r.canvasBottom <= r.stageBottom + 0.5, '圖伸出圖區底端');
  } finally { await s.done(); }
});

// ---- C-206 橫拿：提示列在右欄（頂列下），清單往下讓開；圖在左不受影響 ----

t('C-206 橫拿（844×390）：提示列在右欄，清單在它下面；圖在左欄不受影響', async () => {
  const s = await phone(844, 390);
  try {
    await failPageTwoForever(s);
    await new Promise(resolve => setTimeout(resolve, 300));   // 提示列的高由 ResizeObserver 寫到 --banner，等它寫完
    const r = await s.page.evaluate(`(() => {
      const b = document.querySelector('#notice').getBoundingClientRect(); const l = document.querySelector('#list').getBoundingClientRect(); const m = document.querySelector('main#stage').getBoundingClientRect();
      return { band: [b.left, b.right, b.bottom], listTop: l.top, mainRight: m.right, w: innerWidth };
    })()`);
    assert.ok(r.band[0] >= r.w - 256 - 0.5, '提示列伸到圖那邊');
    assert.ok(r.listTop >= r.band[2] - 0.5, '清單被提示列蓋住');
    assert.ok(r.mainRight <= r.w - 256 + 0.5, '圖區跑進右欄');
  } finally { await s.done(); }
});

// ---- C-188（續）：窄版 Esc 和 back 同一套次序：小框 → 抽屜 ----

t('C-188 窄版 Esc 關抽屜（和 back 同一套次序）', async () => {
  const s = await phone(390, 844, { notes: 1 });
  try {
    await clickEl(s.page, '#open-notes');
    await s.page.waitFor("document.documentElement.dataset.drawer === 'notes'");
    await s.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await s.page.waitFor("document.documentElement.dataset.drawer === ''");
    assert.equal(s.page.errors.length, 0, s.page.errors.join('\n'));
  } finally { await s.done(); }
});

t('C-188（續）完成後（已取消）Esc 仍關得了已開的頁碼抽屜', async () => {
  const s = await phone(390, 844, { notes: 1 });
  try {
    await clickEl(s.page, '#cancel');
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await clickEl(s.page, '#confirm-send');
    await s.page.waitFor("document.querySelector('#status').textContent === '已取消，可以關掉'");
    await clickEl(s.page, '#page-number');
    await s.page.waitFor("document.documentElement.dataset.drawer === 'pages'");
    await s.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await s.page.waitFor("document.documentElement.dataset.drawer === ''");
    assert.equal(s.page.errors.length, 0, s.page.errors.join('\n'));
  } finally { await s.done(); }
});

// ---- C-197（續）：載入失敗的原因在手機上看得全（提示列），沒有檔時不丟錯 ----

t('C-197 載入失敗：原因在手機的提示列看得全，頂列的 status 收起，沒有丟錯', async () => {
  const server = await fakeServer({ count: 1, pages: 3 });
  server.state.docFail = true;
  const page = await openPage(browser, server.url);
  try {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await page.waitFor("!document.querySelector('#notice').hidden");
    const r = await page.evaluate(`(() => ({ text: document.querySelector('#notice').textContent, status: document.querySelector('#status').getBoundingClientRect().width, clipped: document.querySelector('#notice').scrollHeight > document.querySelector('#notice').clientHeight + 1 }))()`);
    assert.ok(r.text.startsWith('打不開：'), r.text);
    assert.ok(r.status <= 1, `頂列的 status 還看得見（寬 ${r.status}）`);
    assert.equal(r.clipped, false);
    assert.equal(page.errors.length, 0, page.errors.join('\n'));
  } finally {
    await page.close();
    await server.close();
  }
});

// ---- C-207 提示列的實際高用 ResizeObserver 量：有警告的檔，載入後與換檔後圖區都在提示列下面，不必改視窗 ----

const bandClear = `(() => { const b = document.querySelector('#band').getBoundingClientRect(); const c = document.querySelector('#canvas').getBoundingClientRect(); return { band: document.querySelector('#band').offsetHeight, clear: c.top >= b.bottom - 0.5, banner: getComputedStyle(document.documentElement).getPropertyValue('--banner') }; })()`;

t('C-207 提示列的高用 ResizeObserver 量：有警告的檔載入後、換檔後，圖區頂端都在提示列下面（不改視窗、不做別的事）', async () => {
  const s = await phone(390, 844, { setup: st => { st.files[0].warnings = ['external_blocked']; } });
  try {
    await new Promise(resolve => setTimeout(resolve, 300));
    const r = await s.page.evaluate(bandClear);
    assert.ok(r.band > 0, '提示列沒有高度');
    assert.equal(r.banner, `${r.band}px`, '--banner 沒跟上提示列的高');
    assert.equal(r.clear, true, '圖區蓋在提示列底下');
  } finally { await s.done(); }
});

t('C-207 換檔：新檔有警告時提示列的高變了，圖區跟著讓開（不改視窗）', async () => {
  const server = await fakeServer({ count: 2, pages: 3 });
  server.state.files[1].warnings = ['external_blocked'];
  const page = await openPage(browser, server.url);
  try {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await page.waitFor("document.querySelector('#status').textContent === '已存'");
    assert.equal(await page.evaluate(bandClear).then(r => r.band), 0, '第一個檔不該有提示列');
    await clickEl(page, '#page-number');
    await page.waitFor("document.documentElement.dataset.drawer === 'pages'");
    await clickEl(page, '#files button:nth-child(2)');
    await page.waitFor(`document.querySelector('#title').textContent === ${JSON.stringify(server.state.files[1].name)}`);
    await new Promise(resolve => setTimeout(resolve, 300));
    const r = await page.evaluate(bandClear);
    assert.ok(r.band > 0, '換檔後提示列沒有高度');
    assert.equal(r.clear, true, '換檔後圖區蓋在提示列底下');
  } finally {
    await page.close();
    await server.close();
  }
});

// ---- C-208 圖自動取回成功：畫面同步收起錯誤與重試鈕（沒有手動點）；持續失敗不會自己一直重取 ----

t('C-208 圖自動取回成功（沒有手動點）：狀態與重試鈕收起；持續失敗時不會自己一直重取', async () => {
  const s = await phone(390, 844);
  try {
    // 一次失敗、之後自動取回：提示列出現 → 高度變了 → 重畫 → 取回成功 → 狀態與重試鈕收起
    s.state.failOnce = '/api/page/0/1/0';
    await s.page.evaluate("document.querySelector('#next').click()");
    // 換頁的當下舊頁也是「已存」：等這一頁取過兩次（失敗、成功）才看
    await s.page.waitFor("performance.getEntriesByType('resource').filter(e => e.name.includes('/api/page/0/1/0')).length >= 2 && document.querySelector('#status').textContent === '已存' && document.querySelector('#canvas').dataset.drawn !== undefined", 8000);
    assert.equal(await s.page.evaluate("document.querySelector('#retry').hidden"), true, '恢復後還留著重試鈕');
    assert.equal(await s.page.evaluate("document.querySelector('#notice').hidden"), true, '恢復後提示列還在');
  } finally { await s.done(); }

  const t2 = await phone(390, 844);
  try {
    // 持續失敗：每次失敗只留一條錯誤，不會每隔一下就再取一次（取的次數停住）
    t2.state.pageFail = true;
    await t2.page.evaluate("document.querySelector('#next').click()");
    await t2.page.waitFor("document.querySelector('#status').textContent === '圖片載入失敗'");
    const count = () => t2.page.evaluate("performance.getEntriesByType('resource').filter(e => e.name.includes('/api/page/0/1/')).length");
    const frames = () => t2.page.evaluate(`new Promise(resolve => {
      let left = 30;
      const next = () => --left ? requestAnimationFrame(next) : resolve();
      requestAnimationFrame(next);
    })`);
    await frames();
    const first = await count();
    await frames();
    const second = await count();
    assert.ok(first <= 4, `一開始就取了 ${first} 次`);
    assert.equal(second, first, `持續失敗時還在自己重取（${first} → ${second}）`);
    assert.equal(await t2.page.evaluate("document.querySelector('#retry').hidden"), false, '持續失敗時重試鈕不見了');
  } finally { await t2.done(); }
});

// ---- C-209 抽屜送出或不送了之後關得掉、頁碼與抽屜鈕不停用；確認框收起後焦點回到開框前的控制 ----

t('C-209 抽屜開著送出、不送了之後：抽屜收起（不卡住），抽屜與頁碼鈕不停用', async () => {
  for (const finish of ['send', 'cancel']) {
    const s = await phone(390, 844, { notes: 1 });
    try {
      await clickEl(s.page, '#open-notes');
      await s.page.waitFor("document.documentElement.dataset.drawer === 'notes'");
      await clickEl(s.page, finish === 'send' ? '#send' : '#cancel');
      await s.page.waitFor("document.querySelector('#confirm').hidden === false");
      await clickEl(s.page, '#confirm-send');
      await s.page.waitFor(finish === 'send' ? "document.querySelector('#status').textContent === '已送出，可以關掉'" : "document.querySelector('#status').textContent === '已取消，可以關掉'");
      const r = await s.page.evaluate("({ drawer: document.documentElement.dataset.drawer, openNotes: document.querySelector('#open-notes').disabled, pageNumber: document.querySelector('#page-number').disabled, drawerClose: document.querySelector('#drawer-close').disabled, previous: document.querySelector('#previous').disabled })");
      assert.equal(r.drawer, '', `${finish}：完成後抽屜還開著`);
      assert.deepEqual([r.openNotes, r.pageNumber, r.drawerClose], [false, false, false], `${finish}：抽屜或頁碼鈕被停用`);
      assert.equal(r.previous, true, '換頁鈕應照舊停用');
    } finally { await s.done(); }
  }
});

t('C-209 確認框收起後焦點回到開框前的控制；小框開著按不送了→再看看，焦點回輸入框、字還在；看不到時用後備', async () => {
  const s = await phone(390, 844);
  try {
    const active = () => s.page.evaluate("document.activeElement.id");
    const backTo = () => s.page.evaluate("document.querySelector('#confirm-back').click()");
    await openBox(s.page, '字');
    await clickEl(s.page, '#cancel');
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await backTo();
    assert.equal(await active(), 'comment', '小框開著：焦點沒回輸入框');
    assert.equal(await s.page.evaluate("document.querySelector('#comment').value"), '字', '字不見了');
    // 沒有小框：回開框前的「送出」
    await s.page.evaluate("document.querySelector('#close').click()");
    await clickEl(s.page, '#send');
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await backTo();
    assert.equal(await active(), 'send', '焦點沒回到開框前的送出鈕');
    // 開框前的鈕看不到：給看得到的後備，不是 BODY
    await clickEl(s.page, '#cancel');
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await s.page.evaluate("document.querySelector('#cancel').style.display = 'none'");
    await backTo();
    assert.notEqual(await active(), 'BODY', '焦點掉到 BODY');
    assert.equal(await active(), 'send', '後備應是看得到的送出鈕');
    assert.equal(s.page.errors.length, 0, s.page.errors.join('\n'));
  } finally { await s.done(); }
});

// ---- C-184（續）：直拿的圖左右留 12（照稿）；小框標題是圈到的那段文字（夾具給頁面加了文字元素） ----

const WIDE_PAGE = st => { st.files[0].pages = Array.from({ length: 3 }, () => ({ width: 1600, height: 300, items: [], tiles: [{ y: 0, height: 300 }] })); };
const TITLE_ITEM = [{ id: 't1', text: '每週營業額（萬元）', box: { x: 665, y: 232, w: 270, h: 44 }, parent: null }];

t('C-184 窄版直拿：圖左右各留 12（寬的頁滿寬時，圖的寬＝畫面寬 − 24）', async () => {
  const s = await phone(390, 844, { setup: WIDE_PAGE });
  try {
    await new Promise(resolve => setTimeout(resolve, 200));
    const r = await s.page.evaluate("(() => { const c = document.querySelector('#canvas').getBoundingClientRect(); const m = document.querySelector('main#stage').getBoundingClientRect(); return { canvas: c.width, want: m.width - 24 }; })()");
    assert.ok(Math.abs(r.canvas - r.want) < 1, `圖寬 ${r.canvas}，要 ${r.want}`);
  } finally { await s.done(); }
});

t('C-184 窄版的小框標題是圈到的那段文字（頁面上的文字元素，不是「這個位置」）', async () => {
  const s = await phone(390, 844, { setup: st => { WIDE_PAGE(st); st.files[0].pages[0] = { ...st.files[0].pages[0], width: 1600, height: 900, tiles: [{ y: 0, height: 900 }], items: TITLE_ITEM }; } });
  try {
    await s.page.drag([665 / 1600, 232 / 900], [935 / 1600, 276 / 900]);
    await s.page.waitFor("document.querySelector('#editor').hidden === false");
    assert.equal(await s.page.evaluate("document.querySelector('#target').textContent"), '「每週營業額（萬元）」');
  } finally { await s.done(); }
});

// ---- C-185（續）：橫拿的圖左右留 16；頂列的檔名在上、狀態在下，檔名拿到「不送了」左邊的寬 ----

t('C-185 橫拿：圖左右各留 16；頂列檔名在上、狀態在下（同一個 44 高），檔名到「不送了」左邊', async () => {
  const s = await phone(844, 390, { setup: WIDE_PAGE });
  try {
    await new Promise(resolve => setTimeout(resolve, 200));
    const r = await s.page.evaluate(`(() => {
      const c = document.querySelector('#canvas').getBoundingClientRect(); const m = document.querySelector('main#stage').getBoundingClientRect();
      const t = document.querySelector('#title').getBoundingClientRect(); const st = document.querySelector('#status').getBoundingClientRect(); const cancel = document.querySelector('#cancel').getBoundingClientRect();
      return { canvasW: c.width, wantW: m.width - 32, titleTop: t.top, titleBottom: t.bottom, statusTop: st.top, statusBottom: st.bottom, titleRight: t.right, cancelLeft: cancel.left, headerBottom: document.querySelector('header').getBoundingClientRect().bottom };
    })()`);
    assert.ok(Math.abs(r.canvasW - r.wantW) < 1, `橫拿圖寬 ${r.canvasW}，要 ${r.wantW}`);
    assert.ok(r.statusTop >= r.titleBottom - 1, '狀態不在檔名下面');
    assert.ok(r.statusBottom <= r.headerBottom + 0.5, '狀態伸出頂列');
    assert.ok(r.cancelLeft - r.titleRight <= 12, `檔名離「不送了」${r.cancelLeft - r.titleRight} 太遠`);
  } finally { await s.done(); }
});

// ---- C-272 & C-273：直拿高鍵盤（390×484、412×440）維持直拿版面、不分欄 ----

t('C-272 橫拿條件含 min-width: 500px：390×484 與 412×440 維持直拿版面不分欄', async () => {
  for (const [w, h] of [[390, 484], [412, 440]]) {
    const s = await phone(w, h);
    try {
      const r = await s.page.evaluate(`(() => {
        const m = document.querySelector('main#stage').getBoundingClientRect();
        const hd = document.querySelector('header').getBoundingClientRect();
        const notes = document.querySelector('#notes').getBoundingClientRect();
        return { stageW: m.width, headerW: hd.width, headerLeft: hd.left, notesW: notes.width, winW: innerWidth };
      })()`);
      assert.equal(r.stageW, r.winW, `${w}×${h}：圖區應滿寬（沒切成左右兩欄），實為 ${r.stageW}`);
      assert.equal(r.headerW, r.winW, `${w}×${h}：頂列應滿寬，實為 ${r.headerW}`);
      assert.equal(r.headerLeft, 0, `${w}×${h}：頂列應從左緣開始`);
      assert.equal(r.notesW, 0, `${w}×${h}：直拿不該有右欄意見清單`);
    } finally { await s.done(); }
  }
});

t('C-273 390×484 與 412×440 小框開著：頂列＋圖＋小框直排，圈的框左右看得到、上緣在圖區內', async () => {
  for (const [w, h] of [[390, 484], [412, 440]]) {
    const s = await phone(w, h);
    try {
      await openBox(s.page);
      const r = await s.page.evaluate(`(() => {
        const hd = document.querySelector('header').getBoundingClientRect();
        const m = document.querySelector('main#stage').getBoundingClientRect();
        const ed = document.querySelector('#editor').getBoundingClientRect();
        return { hdBottom: hd.bottom, mTop: m.top, mLeft: m.left, mRight: m.right, mBottom: m.bottom, edTop: ed.top, winW: innerWidth };
      })()`);
      assert.ok(r.mTop >= r.hdBottom - 1, `${w}×${h}：圖區應在頂列下面`);
      assert.ok(r.edTop >= r.mBottom - 1, `${w}×${h}：小框不該蓋住圖區`);
      assert.equal(r.mLeft, 0, `${w}×${h}：圖區應靠左滿寬`);
      assert.equal(r.mRight, r.winW, `${w}×${h}：圖區應到右緣滿寬`);
      // 超字提示出現時也不蓋住圖區
      await s.page.evaluate("const c = document.querySelector('#comment'); c.value = 'a'.repeat(2005); c.dispatchEvent(new Event('input', { bubbles: true }));");
      await s.page.waitFor("!document.querySelector('#limit').hidden");
      const r2 = await s.page.evaluate("({ mBottom: document.querySelector('main#stage').getBoundingClientRect().bottom, edTop: document.querySelector('#editor').getBoundingClientRect().top })");
      assert.ok(r2.edTop >= r2.mBottom - 1, `${w}×${h}：超字提示出現時小框不該蓋住圖區（edTop=${r2.edTop}, mBottom=${r2.mBottom}）`);
    } finally { await s.done(); }
  }
});

t('C-273 短版 390×230 小框開著且超字：圖區仍滿寬、高度大於 0、與沒超字時相同', async () => {
  const s = await phone(390, 230);
  try {
    await openBox(s.page);
    const before = await s.page.evaluate("(() => { const m = document.querySelector('main#stage').getBoundingClientRect(); return { w: m.width, h: m.height, winW: innerWidth }; })()");
    assert.equal(before.w, before.winW, '沒超字時圖區應滿寬');
    assert.ok(before.h > 0, '沒超字時圖區高度應 > 0');
    await s.page.evaluate("const c = document.querySelector('#comment'); c.value = 'a'.repeat(2005); c.dispatchEvent(new Event('input', { bubbles: true }));");
    await s.page.waitFor("!document.querySelector('#limit').hidden");
    const after = await s.page.evaluate("(() => { const m = document.querySelector('main#stage').getBoundingClientRect(); return { w: m.width, h: m.height, winW: innerWidth }; })()");
    assert.equal(after.w, after.winW, '超字時圖區應滿寬');
    assert.ok(after.h > 0, `超字時圖區高度應 > 0，實為 ${after.h}`);
    assert.equal(after.h, before.h, `超字時圖區高度應與沒超字時相同（${before.h} vs ${after.h}）`);
  } finally { await s.done(); }
});


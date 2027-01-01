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
async function phone(width, height, { notes = 2, fakeIo = false, dark = false, touch = false, marks = null } = {}) {
  const server = await fakeServer({ count: 1, pages: 3 });
  const list = marks ?? Array.from({ length: notes }, (_, i) => ({
    id: `m${i + 1}`, page: 1, box: { x: 10 + i * 20, y: 10 + i * 20, w: 30, h: 20 }, itemId: null, label: '段落', comment: `意見${i + 1}`, input: 'typed',
  }));
  server.state.files[0].marks = list;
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

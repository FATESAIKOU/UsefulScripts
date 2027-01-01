// 畫面：長頁的分塊畫布（C-95）、警告行（C-97）、點陣與拖框（C-116、C-118、C-119）、清單跳轉與 ⌘Z 的捲動（C-120）、解碼圖的數量（C-121）、按下時還沒畫好的塊（C-122）。會開真的無頭 Chrome，請在 flock 內跑。
// REDPEN_ENTRY 可指到別的樹的 redpen.mjs（先紅時用改之前的版本）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grayPng } from './fake-server.mjs';
import { setupUi, ALL_VISIBLE_DRAWN, DOC, LAYOUT, frames } from './ui-helpers.mjs';

const { start, openUi } = await setupUi('redpen-ui-long-');

test('C-97 檔有警告 → 畫面有一行中文警告；沒警告的檔沒有這一行；換檔跟著換', async () => {
  const html = Buffer.from('<!doctype html><meta charset="utf-8"><img src="http://127.0.0.1:9/x.png" width="10" height="10"><p>有對外資源</p>');
  const service = await start([{ name: 'page.html', bytes: html }, { name: 'plain.png', bytes: grayPng(100, 100, 200) }]);
  const page = await openUi(service.url);
  try {
    await page.waitFor("!document.querySelector('#warnings').hidden");
    const text = await page.evaluate("document.querySelector('#warnings').textContent");
    assert.match(text, /有對外資源被擋下，畫面可能缺東西/);
    await page.evaluate("document.querySelectorAll('#files button')[1].click()");
    await page.waitFor("document.querySelector('#warnings').hidden === true");
    await page.evaluate("document.querySelectorAll('#files button')[0].click()");
    await page.waitFor("!document.querySelector('#warnings').hidden");
  } finally { await page.close(); await service.stop(); }
});

test('C-95 超過 65535 像素的長頁：每塊一張畫布、高等於該塊；最底部的框能在那裡成一則，座標是頁面像素；跨兩塊的框是連的', async () => {
  // 39990 CSS px 的留白 → 頁高 80020 像素 → 11 塊（每塊 8000 像素）
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p id="bottom">底部文字</p></body>';
  const service = await start([{ name: 'long.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const doc = await page.evaluate("fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json())");
    const tiles = doc.files[0].pages[0].tiles;
    assert.equal(tiles.length, 11, `實際 ${tiles.length} 塊`);
    // 每塊一張畫布；只有保留範圍內的有點陣（其餘 0×0），有點陣的寬高要等於頁寬×那一塊的高
    await page.waitFor(`document.querySelectorAll('#sheet canvas').length === ${tiles.length} && document.querySelector('#sheet canvas').width > 0`);
    const sizes = await page.evaluate("[...document.querySelectorAll('#sheet canvas')].map(c => [c.width, c.height])");
    assert.equal(sizes.length, tiles.length, '每塊一張畫布');
    const drawn = sizes.map(([w, h], i) => ({ w, h, i })).filter(x => x.w > 0);
    assert.ok(drawn.length > 0 && drawn.length < tiles.length, `有點陣的只能是可視附近（實際 ${drawn.length} 張）`);
    for (const { w, h, i } of drawn) {
      assert.equal(w, 2560, '寬＝頁寬');
      assert.equal(h, tiles[i].height, `第 ${i + 1} 張的高＝那一塊的高`);
    }
    // 框拖在倒數第二張（完整的一塊）的中間：最後一張只有幾個像素，畫面上幾乎碰不到
    // 座標夾在舞台可視範圍內：整塊置中做不到時（接近底部）也能點到看得見的部分
    const at = async (fx, fy) => page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const cs = [...document.querySelectorAll('#sheet canvas')]; const c = cs[cs.length - 2]; c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); const lo = Math.max(r.top, sr.top) + 5, hi = Math.min(r.bottom, sr.bottom) - 5; return [r.left + r.width * ${fx}, Math.min(Math.max(r.top + r.height * ${fy}, lo), hi)]; })()`);
    const drag = async (from, to) => {
      const [x0, y0] = await at(...from);
      await page.waitFor(ALL_VISIBLE_DRAWN);
      const [x1, y1] = await at(...to);
      await page.mouse('mouseMoved', x0, y0, 0);
      await page.mouse('mousePressed', x0, y0);
      await page.mouse('mouseMoved', (x0 + x1) / 2, (y0 + y1) / 2);
      await page.mouse('mouseMoved', x1, y1);
      await page.mouse('mouseReleased', x1, y1);
    };
    await drag([0.2, 0.3], [0.6, 0.5]);   // 整塊置中：比例取在視窗之內，拖曳的終點不落到視窗外
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('底部框');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('底部框')");
    // 跨兩塊的框：從第 1 張的下緣拖到第 2 張的上緣
    // 同一次捲動之後量兩張的位置（分開量會因為第二次捲動，讓第一次量的座標過時）
    const [fl, fw, fb, st] = await page.evaluate(`(() => { const cs = [...document.querySelectorAll('#sheet canvas')]; const st = document.getElementById('stage'); const sr = st.getBoundingClientRect(); const b1 = cs[1].getBoundingClientRect(); st.scrollTop += b1.top - sr.top - st.clientHeight / 2; const a = cs[0].getBoundingClientRect(), b = cs[1].getBoundingClientRect(); return [a.left, a.width, a.bottom, b.top]; })()`);
    await page.waitFor(ALL_VISIBLE_DRAWN);
    const first = { left: fl, width: fw, bottom: fb };
    const second = { top: st };
    const sx0 = first.left + first.width * 0.2, sy0 = first.bottom - 10;
    const sx1 = first.left + first.width * 0.5, sy1 = second.top + 10;
    await page.mouse('mouseMoved', sx0, sy0, 0);
    await page.mouse('mousePressed', sx0, sy0);
    await page.mouse('mouseMoved', (sx0 + sx1) / 2, (sy0 + sy1) / 2);
    await page.mouse('mouseMoved', sx1, sy1);
    await page.mouse('mouseReleased', sx1, sy1);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('跨塊框');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('跨塊框')");
    const saved = await page.evaluate("fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json())");
    const marks = saved.files[0].marks;
    const bottom = marks.find(m => m.comment === '底部框');
    const crossing = marks.find(m => m.comment === '跨塊框');
    assert.ok(bottom.box[1] > 72000, `底部的框要在頁面底下（實際 y=${bottom.box[1]}）`);
    assert.ok(crossing.box[1] < 8000 && crossing.box[1] + crossing.box[3] > 8000, `跨兩塊的框要是連的（實際 ${JSON.stringify(crossing.box)}）`);
  } finally { await page.close(); await service.stop(); }
});


// 解碼圖計數：追蹤「還沒 close 的」解碼圖（Set）。上下捲之後，活著的圖不超過畫布有點陣的數量加一（DESIGN：保留範圍，容許多一塊）（C-121）
const LIVE_JS = `(() => {
  if (window.__live) return;
  window.__live = new Set();
  const cib = window.createImageBitmap;
  window.createImageBitmap = (...a) => cib(...a).then(b => { __live.add(b); return b; });
  const close = ImageBitmap.prototype.close;
  ImageBitmap.prototype.close = function () { __live.delete(this); return close.call(this); };
})()`;

test('C-121 多塊頁上下捲之後，還沒 close 的解碼圖不超過有點陣的畫布數加一（保留範圍外的要放掉）', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p id="bottom">底部文字</p></body>';
  const service = await start([{ name: 'long.html', bytes: Buffer.from(html) }, { name: 'plain.png', bytes: grayPng(100, 100, 200) }]);
  const page = await openUi(service.url);
  try {
    await page.evaluate(LIVE_JS);
    const n = await page.evaluate("document.querySelectorAll('#sheet canvas').length");
    for (const at of [0.5, 1, 0.3, 0.7, 0.2, 0]) {
      await page.evaluate(`document.getElementById('stage').scrollTop = Math.round(document.getElementById('stage').scrollHeight * ${at})`);
      await page.waitFor(`[...document.querySelectorAll('#sheet canvas')].some(x => { const r = x.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && x.width > 0; })`);
      await page.waitFor(ALL_VISIBLE_DRAWN);
      // 剛解碼好、還沒畫的鄰塊會讓數字暫時多一張：等條件成立（漏放的話一直超過，等到逾時就紅）
      await page.waitFor("(() => { const drawn = [...document.querySelectorAll('#sheet canvas')].filter(c => c.width > 0).length; return __live.size <= drawn + 1; })()");
      const { live, drawn } = await page.evaluate("({ live: __live.size, drawn: [...document.querySelectorAll('#sheet canvas')].filter(c => c.width > 0).length })");
      assert.ok(live <= drawn + 1, `捲到 ${at} 之後還沒 close 的解碼圖 ${live} 張，有點陣的畫布 ${drawn} 張（上限加一）`);
    }
    assert.ok(n > 2);
    // 換到另一個檔再換回來：長頁的圖要放掉，回來後的數量照樣有上限（一般頁的圖可以留在快取裡，算進上限）
    await page.evaluate("document.querySelectorAll('#files button')[1].click()");
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#sheet canvas').width > 0");
    await page.evaluate("document.querySelectorAll('#files button')[0].click()");
    await page.waitFor(ALL_VISIBLE_DRAWN);
    await page.waitFor(ALL_VISIBLE_DRAWN);
    const { live, drawn } = await page.evaluate("({ live: __live.size, drawn: [...document.querySelectorAll('#sheet canvas')].filter(c => c.width > 0).length })");
    assert.ok(live <= drawn + 2, `換頁回來之後還沒 close 的解碼圖 ${live} 張，有點陣的畫布 ${drawn} 張（上限加一，再加快取的一般頁一張）`);
  } finally { await page.close(); await service.stop(); }
});

test('C-121 快取上限：三張 5000×5000 的一般頁依序看過，還沒 close 的解碼圖 ≤ 2（超過 CACHE_PX 就放最久沒看的）', async () => {
  // 第一張是小圖：開頁時就畫好，早於計數的掛鉤，不算進計數（計數只看掛鉤之後建的 5000×5000 解碼圖）
  const service = await start([
    { name: 'first.png', bytes: grayPng(100, 100, 255) },
    { name: 'big1.png', bytes: grayPng(5000, 5000, 200) },
    { name: 'big2.png', bytes: grayPng(5000, 5000, 120) },
    { name: 'big3.png', bytes: grayPng(5000, 5000, 60) },
  ]);
  const page = await openUi(service.url);
  try {
    await page.evaluate(LIVE_JS);
    for (let i = 1; i <= 3; i++) {
      await page.evaluate(`document.querySelectorAll('#files button')[${i}].click()`);
      await page.waitFor(`document.getElementById('canvas').dataset.drawn === '${i}/0'`);
      await page.waitFor("document.querySelector('#status').textContent === '已存'");
    }
    const { live, px } = await page.evaluate("({ live: __live.size, px: [...__live].reduce((s, b) => s + b.width * b.height, 0) })");
    assert.ok(live <= 2, `看過三張之後還沒 close 的解碼圖 ${live} 張（上限 2；合計 ${px} 像素）`);
  } finally { await page.close(); await service.stop(); }
});

test('C-122 可視範圍還有沒畫好的塊時按下並拖曳 → 不成框、不開小框；畫好之後同樣的操作成一個框（捲軸跳到遠處立刻按下也一樣）', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p id="bottom">底部文字</p></body>';
  const service = await start([{ name: 'hold.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  // 可視範圍（用 #stage 的框，不是 innerHeight）裡的畫布：索引與是否畫好
  const VISIBLE = `[...document.querySelectorAll('#sheet canvas')].map((c, i) => ({ i, c, r: c.getBoundingClientRect() })).filter(x => x.r.bottom > document.getElementById('stage').getBoundingClientRect().top && x.r.top < document.getElementById('stage').getBoundingClientRect().bottom)`;
  try {
    // 每一塊的圖各自放行：先全部停住
    await page.evaluate(`(() => {
      const f = window.fetch;
      window.__open = {};
      window.__gate = {};
      for (let i = 0; i < 11; i++) window.__gate['0/0/' + i] = new Promise(r => { window.__open['0/0/' + i] = r; });
      window.fetch = (u, o) => { const m = String(u).match(/\\/api\\/page\\/(0\\/0\\/\\d+)$/); const g = m && window.__gate[m[1]]; return g ? g.then(() => f(u, o)) : f(u, o); };
    })()`);
    // 捲軸跳到遠處並立刻按下（捲動的重畫還沒排完）
    await page.evaluate("document.getElementById('stage').scrollTop = Math.round(document.getElementById('stage').scrollHeight * 0.5)");
    await page.waitFor(`(${VISIBLE}).length > 0`);
    // 還沒有任何一塊畫好：按下不成框
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const x = (${VISIBLE})[0]; return [x.r.left + x.r.width * 0.3, Math.max(x.r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    await page.mouse('mouseMoved', at[0] + 40, at[1] + 80);
    await page.mouse('mouseReleased', at[0] + 40, at[1] + 80);
    assert.equal(await page.evaluate("document.querySelector('#editor').hidden"), true, '還沒畫好不該開小框');
    const noMarks = await page.evaluate("fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json()).then(d => d.files[0].marks.length)");
    assert.equal(noMarks, 0);
    // 先放行可視範圍裡除了最後一塊以外的：等它們都畫好
    const keys = await page.evaluate(`(${VISIBLE}).map(x => '0/0/' + x.i)`);
    assert.ok(keys.length >= 2, `可視範圍要至少兩塊（實際 ${keys.length}）`);
    const late = keys[keys.length - 1];
    for (const k of keys.slice(0, -1)) await page.evaluate(`window.__open[${JSON.stringify(k)}]()`);
    await page.waitFor(`(() => { const vis = (${VISIBLE}); return vis.length > 1 && vis.slice(0, -1).every(x => x.c.dataset.drawn === '0/0'); })()`);
    // 鄰塊還沒畫好（晚一點放行）：這時候按下拖曳也不成框
    const at1 = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const x = (${VISIBLE})[0]; return [x.r.left + x.r.width * 0.3, Math.max(x.r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at1[0], at1[1], 0);
    await page.mouse('mousePressed', at1[0], at1[1]);
    await page.mouse('mouseMoved', at1[0] + 40, at1[1] + 80);
    await page.mouse('mouseReleased', at1[0] + 40, at1[1] + 80);
    assert.equal(await page.evaluate("document.querySelector('#editor').hidden"), true, '鄰塊還沒畫好，不該開小框');
    // 放行鄰塊；等可視範圍的每一塊都畫好，再拖曳，成一個框
    const ready = page.waitFor(`(() => { const vis = (${VISIBLE}); return vis.length > 0 && vis.every(x => x.c.dataset.drawn === '0/0'); })()`);
    await page.evaluate(`window.__open[${JSON.stringify(late)}]()`);
    await ready;
    const at2 = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const x = (${VISIBLE})[0]; return [x.r.left + x.r.width * 0.3, Math.max(x.r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at2[0], at2[1], 0);
    await page.mouse('mousePressed', at2[0], at2[1]);
    await page.mouse('mouseMoved', at2[0] + 40, at2[1] + 80);
    await page.mouse('mouseReleased', at2[0] + 40, at2[1] + 80);
    await page.waitFor("!document.querySelector('#editor').hidden");
  } finally { await page.close(); await service.stop(); }
});

test('C-122 被點的塊已畫好、同時可視的鄰塊還沒畫好 → 按下不成框；鄰塊畫好之後同樣的拖曳成一個框', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'neighbor.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    // 第 3 塊（索引 2）的圖先停住，其他的照常
    await page.evaluate(`(() => {
      const f = window.fetch;
      let release;
      window.__hold = new Promise(r => { release = r; });
      window.__release = () => release();
      window.fetch = (u, o) => String(u).endsWith('/0/0/2') ? window.__hold.then(() => f(u, o)) : f(u, o);
    })()`);
    // 捲到：第 2 塊（已畫好）的下半部與第 3 塊（還沒畫好）的上半部都在可視範圍裡
    await page.evaluate(`(() => { const st = document.getElementById('stage'); const sr = st.getBoundingClientRect(); const c = document.querySelectorAll('#sheet canvas')[2]; st.scrollTop += c.getBoundingClientRect().top - sr.top - 300; })()`);
    await page.waitFor("document.querySelectorAll('#sheet canvas')[1].dataset.drawn === '0/0'");
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelectorAll('#sheet canvas')[1]; const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, sr.top + 150]; })()`);
    const drag = async () => {
      await page.mouse('mouseMoved', at[0], at[1], 0);
      await page.mouse('mousePressed', at[0], at[1]);
      await page.mouse('mouseMoved', at[0] + 40, at[1] + 60);
      await page.mouse('mouseReleased', at[0] + 40, at[1] + 60);
    };
    await drag();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await page.evaluate("document.querySelector('#editor').hidden"), true, '鄰塊還沒畫好，不該開小框');
    const before = (await page.evaluate("fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json())")).files[0].marks.length;
    assert.equal(before, 0, '不該成框');
    // 放行，鄰塊畫好之後同樣的拖曳成一個框
    await page.evaluate('window.__release()');
    await page.waitFor(ALL_VISIBLE_DRAWN);
    await drag();
    await page.waitFor("!document.querySelector('#editor').hidden");
  } finally { await page.close(); await service.stop(); }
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

test('C-120 小框已開著時點同一則的意見文字：框捲進可視範圍，打到一半的字不變', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'say-open.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    await page.mouse('mouseMoved', at[0] + 40, at[1] + 60);
    await page.mouse('mouseReleased', at[0] + 40, at[1] + 60);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('舊字');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('舊字')");
    const box = (await page.evaluate(DOC)).files[0].marks[0].box;
    // 點清單的意見文字：小框開著
    await page.evaluate("document.querySelector('#list .note button.say').click()");
    await page.waitFor("!document.querySelector('#editor').hidden && document.getElementById('comment').value === '舊字'");
    // 打到一半（還沒存）
    await page.type('打到一半');
    // 捲到另一端：框跑出可視範圍。先等排好的跳轉畫格跑完（點清單的捲動是下一個畫格才做），不然遲來的捲動會把位置捲回去。
    await frames(page);
    await page.evaluate("document.getElementById('stage').scrollTop = document.getElementById('stage').scrollHeight");
    const inView = `(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); const top = r.top + ${box[1]} * r.width / 2560; return top >= sr.top && top <= sr.bottom; })()`;
    await page.waitFor(`!(${inView})`);
    // 再點同一則的意見文字：框要回到可視範圍，字不變
    await page.evaluate("document.querySelector('#list .note button.say').click()");
    await page.waitFor(inView);
    assert.equal(await page.evaluate("document.getElementById('comment').value"), '舊字打到一半', '打到一半的字不變');
    assert.equal(await page.evaluate("document.querySelector('#editor').hidden"), false, '小框還開著');
  } finally { await page.close(); await service.stop(); }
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

// ---- C-120 點意見文字 ----

test('C-120 點清單的意見文字（button.say）：捲到框、小框開在框旁（框在可視範圍內）', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p>底</p></body>';
  const service = await start([{ name: 'say.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const at = await page.evaluate(`(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, sr.top) + 40]; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    await page.mouse('mouseMoved', at[0] + 40, at[1] + 60);
    await page.mouse('mouseReleased', at[0] + 40, at[1] + 60);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('點文字');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('點文字')");
    await page.evaluate("document.getElementById('stage').scrollTop = document.getElementById('stage').scrollHeight");
    await page.waitFor("document.getElementById('stage').scrollTop > 1000");
    await page.evaluate("document.querySelector('#list .note button.say').click()");
    await page.waitFor("!document.querySelector('#editor').hidden");
    const box = (await page.evaluate(DOC)).files[0].marks.find(m => m.comment === '點文字').box;
    // 小框同步打開，捲動要在下一個畫格才做：等條件成立再量（不是量到還沒捲的位置）
    const geo = `(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const c = document.querySelector('#sheet canvas'); const r = c.getBoundingClientRect(); const k = r.width / 2560; const e = document.querySelector('#editor').getBoundingClientRect(); return { top: r.top + ${box[1]} * k, bottom: r.top + (${box[1]} + ${box[3]}) * k, left: r.left + ${box[0]} * k, right: r.left + (${box[0]} + ${box[2]}) * k, stTop: sr.top, stBottom: sr.bottom, eLeft: e.left, eTop: e.top }; })()`;
    await page.waitFor(`(() => { const g = ${geo}; return g.top >= g.stTop && g.top <= g.stBottom; })()`);
    // 框在可視範圍內，小框開在框旁（右邊 12px；右邊放不下就左邊 12px，或貼視窗邊）
    await page.waitFor(`(() => { const g = ${geo}; return Math.abs(g.eLeft - g.right - 12) <= 1 || Math.abs(g.eLeft - (g.left - document.querySelector('#editor').offsetWidth - 12)) <= 1 || Math.abs(g.eLeft - g.left) <= 1 || g.eLeft < 8; })()`);
    const g = await page.evaluate(geo);
    assert.ok(g.top >= g.stTop && g.top <= g.stBottom, `框的上緣要在可視範圍內（實際 ${JSON.stringify(g)}）`);
    assert.ok(Math.abs(g.eLeft - g.right - 12) <= 1 || Math.abs(g.eLeft - g.left) <= 1 || g.eLeft < 8, `小框要開在框旁（實際 eLeft ${g.eLeft}、框右 ${g.right}）`);
  } finally { await page.close(); await service.stop(); }
});

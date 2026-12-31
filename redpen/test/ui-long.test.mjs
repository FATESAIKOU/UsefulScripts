// 畫面：長頁的分塊畫布（C-95）與警告行（C-97）。會開真的無頭 Chrome，請在 flock 內跑（見 brief-common-redpen.md）。
// REDPEN_ENTRY 可指到別的樹的 redpen.mjs（先紅時用改之前的版本）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openBrowser, openPage } from './browser.mjs';
import { grayPng } from './fake-server.mjs';

// 可視範圍（用 #stage 的框）裡至少一塊、而且每一塊都畫好（visibleReady 的條件；只等一塊不夠，鄰塊晚畫好就收不到點擊）
const ALL_VISIBLE_DRAWN = "(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const vis = [...document.querySelectorAll('#sheet canvas')].filter(c => { const r = c.getBoundingClientRect(); return r.bottom > sr.top && r.top < sr.bottom; }); return vis.length > 0 && vis.every(c => c.dataset.drawn !== undefined); })()";

const entry = process.env.REDPEN_ENTRY || fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const browser = await openBrowser();
after(() => browser.close());
const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

// 起真的服務，等網址。files 是 [{name, bytes}]。
async function start(files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-ui-long-'));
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
  const exited = new Promise(resolve => child.once('close', (code) => resolve(code)));
  return { url, child, exited, stderr: () => stderr, async stop() { if (child.exitCode === null) child.kill('SIGTERM'); await exited; } };
}

async function openUi(url) {
  const page = await openPage(browser, url);
  await page.waitFor("document.querySelectorAll('#files button').length > 0 && document.querySelector('#status').textContent === '已存'");
  await page.waitFor("document.querySelector('#canvas').width > 0");
  return page;
}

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

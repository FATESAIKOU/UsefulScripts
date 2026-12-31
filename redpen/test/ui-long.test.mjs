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
      await page.waitFor(`document.querySelectorAll('#sheet canvas')[${tiles.length - 2}].dataset.drawn === '0/0'`);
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
    await page.waitFor("document.querySelectorAll('#sheet canvas')[0].dataset.drawn === '0/0' && document.querySelectorAll('#sheet canvas')[1].dataset.drawn === '0/0'");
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


test('C-116 長頁的各塊畫布緊接（沒有縫、左右對齊、同寬）、有十字游標與 touch-action:none；寬度接近視窗寬、舞台可以捲動', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p id="bottom">底部文字</p></body>';
  const service = await start([{ name: 'tall.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    const doc = await page.evaluate("fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json())");
    const n = doc.files[0].pages[0].tiles.length;
    await page.waitFor(`document.querySelectorAll('#sheet canvas').length === ${n} && document.querySelectorAll('#sheet canvas[data-drawn]').length > 0`);
    const rects = await page.evaluate(`(() => [...document.querySelectorAll('#sheet canvas')].map(c => { const r = c.getBoundingClientRect(); const s = getComputedStyle(c); return { left: r.left, top: r.top, bottom: r.bottom, width: r.width, cursor: s.cursor, touch: s.touchAction }; }))()`);
    const stage = await page.evaluate("(() => { const s = document.getElementById('stage'); return { width: s.clientWidth, height: s.clientHeight, scrollHeight: s.scrollHeight }; })()");
    for (let i = 0; i < rects.length; i++) {
      assert.equal(rects[i].cursor, 'crosshair', `第 ${i + 1} 張要有十字游標`);
      assert.equal(rects[i].touch, 'none', `第 ${i + 1} 張要 touch-action:none`);
      assert.ok(Math.abs(rects[i].left - rects[0].left) < 0.5, `第 ${i + 1} 張要和第 1 張左右對齊`);
      assert.ok(Math.abs(rects[i].width - rects[0].width) < 0.5, `第 ${i + 1} 張要同寬`);
      if (i > 0) assert.ok(Math.abs(rects[i].top - rects[i - 1].bottom) < 0.5, `第 ${i} 張和第 ${i + 1} 張之間不能有縫（實際 ${rects[i].top - rects[i - 1].bottom}）`);
    }
    assert.ok(rects[0].width > (stage.width - 48) * 0.8, `長頁按寬度縮：寬要接近視窗寬（實際 ${rects[0].width}，視窗 ${stage.width}）`);
    assert.ok(stage.scrollHeight > stage.height, '長頁要能上下捲動');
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
      await new Promise(resolve => setTimeout(resolve, 150));
      const { live, drawn } = await page.evaluate("({ live: __live.size, drawn: [...document.querySelectorAll('#sheet canvas')].filter(c => c.width > 0).length })");
      assert.ok(live <= drawn + 1, `捲到 ${at} 之後還沒 close 的解碼圖 ${live} 張，有點陣的畫布 ${drawn} 張（上限加一）`);
    }
    assert.ok(n > 2);
    // 換到另一個檔再換回來：長頁的圖要放掉，回來後的數量照樣有上限（一般頁的圖可以留在快取裡，算進上限）
    await page.evaluate("document.querySelectorAll('#files button')[1].click()");
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#sheet canvas').width > 0");
    await page.evaluate("document.querySelectorAll('#files button')[0].click()");
    await page.waitFor("document.querySelector('#sheet canvas[data-drawn]') !== null");
    await new Promise(resolve => setTimeout(resolve, 150));
    const { live, drawn } = await page.evaluate("({ live: __live.size, drawn: [...document.querySelectorAll('#sheet canvas')].filter(c => c.width > 0).length })");
    assert.ok(live <= drawn + 2, `換頁回來之後還沒 close 的解碼圖 ${live} 張，有點陣的畫布 ${drawn} 張（上限加一，再加快取的一般頁一張）`);
  } finally { await page.close(); await service.stop(); }
});

test('C-122 可視範圍還有沒畫好的塊時按下並拖曳 → 不成框、不開小框；畫好之後同樣的操作成一個框（捲軸跳到遠處立刻按下也一樣）', async () => {
  const html = '<!doctype html><meta charset="utf-8"><body style="margin:0"><div style="height:39990px"></div><p id="bottom">底部文字</p></body>';
  const service = await start([{ name: 'hold.html', bytes: Buffer.from(html) }]);
  const page = await openUi(service.url);
  try {
    // 讓之後的解碼停住，直到我們放行
    await page.evaluate(`(() => {
      const cib = window.createImageBitmap;
      let release;
      window.__hold = new Promise(r => { release = r; });
      window.__release = () => release();
      window.createImageBitmap = (...a) => window.__hold.then(() => cib(...a));
    })()`);
    // 捲軸跳到遠處並立刻按下（捲動的重畫還沒排完）
    await page.evaluate("document.getElementById('stage').scrollTop = Math.round(document.getElementById('stage').scrollHeight * 0.5)");
    // 等到有畫布落在可視範圍裡（版面排完）才取座標
    await page.waitFor("[...document.querySelectorAll('#sheet canvas')].some(x => { const r = x.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })");
    const at = await page.evaluate(`(() => { const c = [...document.querySelectorAll('#sheet canvas')].find(x => { const r = x.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, document.getElementById('stage').getBoundingClientRect().top) + 40]; })()`);
    await page.mouse('mouseMoved', at[0], at[1], 0);
    await page.mouse('mousePressed', at[0], at[1]);
    await page.mouse('mouseMoved', at[0] + 40, at[1] + 80);
    await page.mouse('mouseReleased', at[0] + 40, at[1] + 80);
    const hidden = await page.evaluate("document.querySelector('#editor').hidden");
    assert.equal(hidden, true, '還沒畫好不該開小框');
    const noMarks = await page.evaluate("fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json()).then(d => d.files[0].marks.length)");
    assert.equal(noMarks, 0);
    // 放行之後，同樣的拖曳成一個框
    await page.evaluate('window.__release()');
    await page.waitFor("[...document.querySelectorAll('#sheet canvas[data-drawn]')].some(x => { const r = x.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })");
    const at2 = await page.evaluate(`(() => { const c = [...document.querySelectorAll('#sheet canvas[data-drawn]')].find(x => { const r = x.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }); const r = c.getBoundingClientRect(); return [r.left + r.width * 0.3, Math.max(r.top, document.getElementById('stage').getBoundingClientRect().top) + 40]; })()`);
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
    await page.waitFor("document.querySelectorAll('#sheet canvas')[2].dataset.drawn === '0/0'");
    await drag();
    await page.waitFor("!document.querySelector('#editor').hidden");
  } finally { await page.close(); await service.stop(); }
});

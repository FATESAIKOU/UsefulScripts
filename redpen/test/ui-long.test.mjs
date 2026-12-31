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
    // 等整頁的畫布都畫好（最後一張的高度也設定了）才讀
    await page.waitFor(`document.querySelectorAll('#sheet canvas').length === ${tiles.length} && document.querySelectorAll('#sheet canvas')[${tiles.length - 1}].height === ${tiles[tiles.length - 1].height}`);
    const sizes = await page.evaluate("[...document.querySelectorAll('#sheet canvas')].map(c => [c.width, c.height])");
    assert.equal(sizes.length, tiles.length, '每塊一張畫布');
    sizes.forEach(([w, h], i) => {
      assert.equal(w, 2560, '寬＝頁寬');
      assert.equal(h, tiles[i].height, `第 ${i + 1} 張的高＝那一塊的高`);
    });
    // 框拖在倒數第二張（完整的一塊）的下半部：最後一張只有幾個像素，畫面上幾乎碰不到
    const at = async (fx, fy) => page.evaluate(`(() => { const cs = [...document.querySelectorAll('#sheet canvas')]; const c = cs[cs.length - 2]; c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return [r.left + r.width * ${fx}, r.top + r.height * ${fy}]; })()`);
    const drag = async (from, to) => {
      const [x0, y0] = await at(...from);
      const [x1, y1] = await at(...to);
      await page.mouse('mouseMoved', x0, y0, 0);
      await page.mouse('mousePressed', x0, y0);
      await page.mouse('mouseMoved', (x0 + x1) / 2, (y0 + y1) / 2);
      await page.mouse('mouseMoved', x1, y1);
      await page.mouse('mouseReleased', x1, y1);
    };
    await drag([0.2, 0.6], [0.6, 0.9]);
    await page.waitFor("!document.querySelector('#editor').hidden");
    await page.type('底部框');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('底部框')");
    // 跨兩塊的框：從第 1 張的下緣拖到第 2 張的上緣
    // 同一次捲動之後量兩張的位置（分開量會因為第二次捲動，讓第一次量的座標過時）
    const [fl, fw, fb, st] = await page.evaluate(`(() => { const cs = [...document.querySelectorAll('#sheet canvas')]; cs[1].scrollIntoView({ block: 'center' }); const a = cs[0].getBoundingClientRect(), b = cs[1].getBoundingClientRect(); return [a.left, a.width, a.bottom, b.top]; })()`);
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


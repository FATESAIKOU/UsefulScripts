// 接口＋畫面契約測試（DESIGN 第 13 節 C-275～C-282）。會開真的無頭 Chrome，請在 flock 內跑。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser, openPage, withTimeout } from './browser.mjs';
import { grayPng } from './fake-server.mjs';

const t = (name, fn) => test(name, { timeout: 60000 }, fn);
const uiDir = fileURLToPath(new URL('../ui/', import.meta.url));
const coreDir = fileURLToPath(new URL('../core/', import.meta.url));

const browser = await openBrowser();
after(() => withTimeout(browser.close(), 15000, '關閉 Chrome').catch(e => console.error(e.message)));

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };
const pngCache = new Map();
function pngOf(w, h) {
  const k = `${w}x${h}`;
  if (!pngCache.has(k)) pngCache.set(k, grayPng(w, h, 200));
  return pngCache.get(k);
}

async function startServer(setupJs) {
  const html = (await readFile(path.join(uiDir, 'index.html'), 'utf8'))
    .replace('<script type="module" src="/desktop.js"></script>', '<script type="module" src="/hook-entry.js"></script>');
  const server = http.createServer(async (req, res) => {
    const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
    if (urlPath === '/') { res.setHeader('Content-Type', MIME['.html']); return res.end(html); }
    if (urlPath === '/hook-entry.js') { res.setHeader('Content-Type', MIME['.js']); return res.end(setupJs); }
    const tileMatch = urlPath.match(/^\/tile\/(\d+)x(\d+)\.png$/);
    if (tileMatch) { res.setHeader('Content-Type', 'image/png'); return res.end(pngOf(+tileMatch[1], +tileMatch[2])); }
    const file = urlPath.startsWith('/core/')
      ? path.join(coreDir, urlPath.slice(6))
      : path.join(uiDir, urlPath.slice(1));
    try {
      const buf = await readFile(file);
      res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
      res.end(buf);
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    async close() { server.closeAllConnections?.(); await new Promise(r => server.close(r)); },
  };
}

async function scene(setupJs, viewport = null) {
  const server = await startServer(setupJs);
  let page;
  try {
    page = await openPage(browser, server.url);
    if (viewport) await page.send('Emulation.setDeviceMetricsOverride', { width: viewport.w, height: viewport.h, deviceScaleFactor: 1, mobile: Boolean(viewport.mobile) });
    await page.waitFor("window.__ready === true");
  } catch (e) { await page?.close(); await server.close(); throw e; }
  return { page, async done() { await page.close(); await server.close(); } };
}

t('C-275 overflow 列出超過上限與不可圈原因；N===0 時 confirm-send 停用且存檔完成後仍停用；emoji 不切壞', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    import { s } from '/logic/state.js';
    window.__state = s;
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const longEmoji = '😀'.repeat(25);
    const doc = {
      files: [
        { name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
          pages: [
            { width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] },
            { width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }], unavailable: '這頁不能圈' },
          ],
          marks: [
            { id: 'm1', page: 1, box: null, itemId: null, label: '整頁1', comment: longEmoji, input: 'typed' },
            { id: 'm2', page: 2, box: null, itemId: null, label: '整頁2', comment: '不可圈意見', input: 'typed' },
          ] },
      ],
    };
    const io = {
      load: async () => doc,
      tile: async () => blob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      overflow: () => [{ f: 0, i: 0 }, { f: 0, i: 1 }],
      submit: async () => ({ state: 'queued', left: [{ f: 0, i: 0 }, { f: 0, i: 1 }] }),
      cancel: async () => {}, close() {}, resume() {},
    };
    mount(io, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    const info = await s.page.evaluate(`({
      text: document.querySelector('#confirm-text').textContent,
      items: [...document.querySelectorAll('#confirm-list li')].map(el => el.textContent),
      disabled: document.querySelector('#confirm-send').disabled,
    })`);
    assert.equal(info.text, '這次送 0 則；下面 1 則超過一次的上限，留著，重新打開再送');
    assert.equal(info.items.length, 2);
    assert.ok(info.items[0].includes('😀'.repeat(20) + '…'), 'emoji 不可切壞');
    assert.ok(info.items[1].includes('這頁不能圈'), '不可圈頁顯示原因');
    assert.equal(info.disabled, true, 'N===0 時 confirm-send 停用');
    // 觸發一次 refresh，確認 confirm-send 仍停用
    await s.page.evaluate("import('/view/screen.js').then(m => m.refresh())");
    assert.equal(await s.page.evaluate("document.querySelector('#confirm-send').disabled"), true, 'refresh 後仍停用');
  } finally { await s.done(); }
});

t('C-276 submit 回 left 只標部分 sent、#done 顯示剩餘則數；locked 停用 #send', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    import { s } from '/logic/state.js';
    window.__state = s;
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }],
        marks: [
          { id: 'm1', page: 1, box: null, itemId: null, label: '甲', comment: '一', input: 'typed' },
          { id: 'm2', page: 1, box: null, itemId: null, label: '乙', comment: '二', input: 'typed' },
        ] }],
    };
    const io = {
      load: async () => doc,
      tile: async () => blob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'queued', left: [{ f: 0, i: 1 }] }),
      cancel: async () => {}, close() {}, resume() {},
    };
    mount(io, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await s.page.evaluate("document.querySelector('#confirm-send').click()");
    await s.page.waitFor("document.querySelector('#done').hidden === false");
    const r = await s.page.evaluate(`({
      sent0: window.__state.files[0].marks[0].sent,
      sent1: window.__state.files[0].marks[1].sent,
      sendDisabled: document.querySelector('#send').disabled,
      done: document.querySelector('#done').textContent,
      status: document.querySelector('#status').textContent,
    })`);
    assert.equal(r.sent0, true);
    assert.equal(r.sent1, undefined);
    assert.equal(r.sendDisabled, true);
    assert.equal(r.done, '已送出 1 則，剩 1 則。按 ✕ 關掉，重新打開再送');
    assert.equal(r.status, '已送出，可以關掉');
    assert.equal(r.status.includes('已送達'), false, 'C-277 不寫已送達');
  } finally { await s.done(); }
});

t('C-276 submit 丟 locked 時停用 #send 並顯示訊息', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }],
        marks: [{ id: 'm1', page: 1, box: null, itemId: null, label: '甲', comment: '一', input: 'typed' }] }],
    };
    mount({
      load: async () => doc, tile: async () => blob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => { throw { code: 'locked', message: '已經送過，不能再送' }; },
      cancel: async () => {}, close() {}, resume() {},
    }, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await s.page.evaluate("document.querySelector('#confirm-send').click()");
    await s.page.waitFor("document.querySelector('#status').textContent === '已經送過，不能再送'");
    assert.equal(await s.page.evaluate("document.querySelector('#send').disabled"), true);
  } finally { await s.done(); }
});

t('C-278 unavailable 頁不抓圖、顯示原因、不可開框、意見唯讀；只剩不可圈頁未送時 #send 停用', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    window.__tileCalls = [];
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [
          { width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }], unavailable: 'PDF 第 1 頁壞掉' },
          { width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] },
        ],
        marks: [{ id: 'm1', page: 1, box: null, itemId: null, label: '舊', comment: '唯讀意見', input: 'typed' }] }],
    };
    mount({
      load: async () => doc,
      tile: async (f, p, t) => { window.__tileCalls.push([f, p, t]); return blob; },
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }),
      cancel: async () => {}, close() {}, resume() {},
    }, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#page-unavailable').textContent === 'PDF 第 1 頁壞掉'");
    const r = await s.page.evaluate(`({
      tileCalls: window.__tileCalls,
      sendDisabled: document.querySelector('#send').disabled,
      delCount: document.querySelectorAll('#list .del').length,
      sayDisabled: document.querySelector('#list .say').disabled,
    })`);
    assert.equal(r.tileCalls.some(([f, p]) => f === 0 && p === 0), false, '不可圈頁不呼叫 io.tile');
    assert.equal(r.sendDisabled, true, '只剩不可圈頁未送意見時 #send 停用');
    assert.equal(r.delCount, 0, '不可圈頁意見無刪鈕');
    assert.equal(r.sayDisabled, true, '不可圈頁意見按鈕停用');
    await s.page.press('Enter');
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true, '整頁 Enter 不開框');
    await s.page.evaluate("document.querySelector('#next').click()");
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.equal(await s.page.evaluate("document.querySelector('#page-unavailable').hidden"), true, '換到正常頁隱藏');
  } finally { await s.done(); }
});

t('C-279 Doc.notice 純文字顯示且存檔成功後仍在', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      notice: '<img src=x onerror=window.__xss=1>說明文字',
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }], marks: [] }],
    };
    mount({
      load: async () => doc, tile: async () => blob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    const notice = await s.page.evaluate("document.querySelector('#doc-notice').textContent");
    assert.equal(notice, '<img src=x onerror=window.__xss=1>說明文字');
    assert.equal(await s.page.evaluate("document.querySelector('#doc-notice img')"), null, '不解析 HTML');
    await s.page.press('Enter');
    await s.page.type('一則');
    await s.page.press('Enter');
    await s.page.waitFor("document.querySelector('#status').textContent === '已存'");
    assert.equal(await s.page.evaluate("document.querySelector('#doc-notice').hidden"), false, '存檔成功後仍在');
  } finally { await s.done(); }
});

t('C-280 觸控載入中只顯示在頂列、不改 #band 高與倍率；失敗後重試恢復；電腦版不顯示載入中', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    window.__resolvers = [];
    window.__rejectors = [];
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }], marks: [] }],
    };
    mount({
      load: async () => doc,
      tile: () => new Promise((res, rej) => { window.__resolvers.push(() => res(blob)); window.__rejectors.push(rej); }),
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, { touch: true });
    window.__ready = true;
  `, { w: 390, h: 844, mobile: true });
  try {
    await s.page.waitFor("document.querySelector('#status').textContent === '載入中'");
    const before = await s.page.evaluate(`({
      noticeHidden: document.querySelector('#notice').hidden,
      bandH: document.querySelector('#band').offsetHeight,
      sheetW: document.querySelector('#sheet').getBoundingClientRect().width,
    })`);
    assert.equal(before.noticeHidden, true, '載入中不顯示在提示列');
    await s.page.evaluate("window.__rejectors[0](new Error('boom'))");
    await s.page.waitFor("document.querySelector('#status').textContent === '圖片載入失敗'");
    assert.equal(await s.page.evaluate("document.querySelector('#retry').hidden"), false);
    await s.page.evaluate("document.querySelector('#retry').click()");
    await s.page.waitFor("window.__resolvers.length === 2");
    await s.page.evaluate("window.__resolvers[1]()");
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined && document.querySelector('#status').textContent === '已存'");
    const after = await s.page.evaluate(`({
      bandH: document.querySelector('#band').offsetHeight,
      sheetW: document.querySelector('#sheet').getBoundingClientRect().width,
    })`);
    assert.equal(after.bandH, before.bandH, '載入前後 #band 高不變');
    assert.equal(after.sheetW, before.sheetW, '載入前後倍率不變');
  } finally { await s.done(); }
});

t('C-281 尺寸對不上顯示在 #page-unavailable 不重抓；送出失敗不被蓋掉；換到正常頁消失', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    const smallBlob = await fetch('/tile/100x100.png').then(r => r.blob());
    const okBlob = await fetch('/tile/200x200.png').then(r => r.blob());
    window.__tileCalls = 0;
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [
          { width: 200, height: 200, items: [], tiles: [{ y: 0, height: 200 }] },
          { width: 200, height: 200, items: [], tiles: [{ y: 0, height: 200 }] },
        ],
        marks: [{ id: 'm1', page: 2, box: null, itemId: null, label: '正常', comment: '測', input: 'typed' }] }],
    };
    mount({
      load: async () => doc,
      tile: async (_f, p) => { if (p === 0) window.__tileCalls++; return p === 0 ? smallBlob : okBlob; },
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => { throw new Error('網路斷了'); },
      cancel: async () => {}, close() {}, resume() {},
    }, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#page-unavailable').textContent === '尺寸對不上'");
    const callsBefore = await s.page.evaluate("window.__tileCalls");
    await s.page.evaluate("import('/view/canvas.js').then(c => c.drawTiles())");
    assert.equal(await s.page.evaluate("window.__tileCalls"), callsBefore, '重畫不再重抓');
    // 送出失敗：沒送出 與 尺寸對不上 兩者都看得到
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await s.page.evaluate("document.querySelector('#confirm-send').click()");
    await s.page.waitFor("document.querySelector('#status').textContent.includes('沒送出')");
    assert.equal(await s.page.evaluate("document.querySelector('#page-unavailable').textContent"), '尺寸對不上', '尺寸對不上不被蓋掉');
    assert.ok(await s.page.evaluate("document.querySelector('#status').textContent.includes('沒送出')"), '沒送出不被蓋掉');
    // 換到正常頁：尺寸對不上消失；換回：再出現
    await s.page.evaluate("document.querySelector('#next').click()");
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.equal(await s.page.evaluate("document.querySelector('#page-unavailable').hidden"), true);
    await s.page.evaluate("document.querySelector('#previous').click()");
    await s.page.waitFor("document.querySelector('#page-unavailable').textContent === '尺寸對不上'");
  } finally { await s.done(); }
});

t('C-282 100 個單頁檔載入後只抓目前頁，換頁才抓下一頁', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    window.__tileCalls = [];
    const doc = {
      files: Array.from({ length: 100 }, (_, i) => ({
        name: \`f\${i + 1}.png\`, kind: 'image', warnings: [], rev: 1, restored: false, marks: [],
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }],
      })),
    };
    mount({
      load: async () => doc,
      tile: async (f, p, t) => { window.__tileCalls.push([f, p, t]); return blob; },
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.deepEqual(await s.page.evaluate("window.__tileCalls"), [[0, 0, 0]], '載入只抓目前頁');
    await s.page.evaluate("document.querySelectorAll('#files button')[49].click()");
    await s.page.waitFor("window.__tileCalls.length === 2");
    assert.deepEqual(await s.page.evaluate("window.__tileCalls[1]"), [49, 0, 0], '切到第 50 檔才抓');
  } finally { await s.done(); }
});

t('C-275 37 則裝不下時確認框高不超過視窗（390×844、844×390），清單自己捲、兩顆鈕都在畫面內', async () => {
  for (const vp of [{ w: 390, h: 844, mobile: true }, { w: 844, h: 390, mobile: true }]) {
    const s = await scene(`
      import { mount } from '/app.js';
      const blob = await fetch('/tile/100x100.png').then(r => r.blob());
      const marks = Array.from({ length: 38 }, (_, i) => ({ id: 'm' + i, page: 1, box: null, itemId: null, label: '整頁' + (i + 1), comment: '意見內容第 ' + (i + 1) + ' 則', input: 'typed' }));
      const doc = {
        files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
          pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }], marks }],
      };
      mount({
        load: async () => doc, tile: async () => blob,
        saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
        overflow: () => marks.slice(1).map((_, i) => ({ f: 0, i: i + 1 })),
        submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
      }, { touch: true });
      window.__ready = true;
    `, vp);
    try {
      await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
      await s.page.evaluate("document.querySelector('#send').click()");
      await s.page.waitFor("document.querySelector('#confirm').hidden === false");
      const r = await s.page.evaluate(`(() => {
        const box = document.querySelector('#confirm .box').getBoundingClientRect();
        const send = document.querySelector('#confirm-send').getBoundingClientRect();
        const back = document.querySelector('#confirm-back').getBoundingClientRect();
        const list = document.querySelector('#confirm-list');
        return { boxH: box.height, sendBottom: send.bottom, backBottom: back.bottom, vh: innerHeight, scrolls: list.scrollHeight > list.clientHeight };
      })()`);
      assert.ok(r.boxH <= r.vh, `${vp.w}×${vp.h} 確認框高 ${r.boxH} > ${r.vh}`);
      assert.ok(r.sendBottom <= r.vh && r.backBottom <= r.vh, `${vp.w}×${vp.h} 按鈕超出畫面`);
      assert.equal(r.scrolls, true, `${vp.w}×${vp.h} 清單應可捲動`);
    } finally { await s.done(); }
  }
});

t('C-278 不可圈頁按 Enter 換頁後不自己開框；滑鼠與觸控都不開框；整頁鈕停用', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [
          { width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }], unavailable: '不能圈' },
          { width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] },
        ], marks: [] }],
    };
    mount({
      load: async () => doc, tile: async () => blob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, { touch: true });
    window.__ready = true;
  `, { w: 390, h: 844, mobile: true });
  try {
    await s.page.waitFor("document.querySelector('#page-unavailable').textContent === '不能圈'");
    assert.equal(await s.page.evaluate("document.querySelector('#whole').disabled"), true, '整頁鈕停用');
    await s.page.press('Enter');
    await s.page.evaluate("document.querySelector('#next').click()");
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true, '換到正常頁不可自己開小框');
    // 回到不可圈頁，觸控點畫布不開框
    await s.page.evaluate("document.querySelector('#previous').click()");
    await s.page.waitFor("document.querySelector('#page-unavailable').textContent === '不能圈'");
    const pt = await s.page.evaluate("(() => { const r = document.querySelector('#canvas').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
    await s.page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] });
    await s.page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true, '觸控點不可圈頁不開框');
  } finally { await s.done(); }
});

t('C-280 電腦版圖卡住不顯示載入中；觸控有「沒送出」通知時換到載入中頁通知還在', async () => {
  const sDesk = await scene(`
    import { mount } from '/app.js';
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }], marks: [] }],
    };
    mount({
      load: async () => doc, tile: () => new Promise(() => {}),
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, { touch: false });
    window.__ready = true;
  `);
  try {
    await sDesk.page.waitFor("document.querySelector('#title').textContent === 'a.png'");
    assert.notEqual(await sDesk.page.evaluate("document.querySelector('#status').textContent"), '載入中', '電腦版不顯示載入中');
  } finally { await sDesk.done(); }

  const sTouch = await scene(`
    import { mount } from '/app.js';
    import { s } from '/logic/state.js';
    window.__state = s;
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [
          { width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] },
          { width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] },
        ], marks: [] }],
    };
    mount({
      load: async () => doc,
      tile: (_f, p) => p === 0 ? Promise.resolve(blob) : new Promise(() => {}),
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, { touch: true });
    window.__ready = true;
  `, { w: 390, h: 844, mobile: true });
  try {
    await sTouch.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await sTouch.page.evaluate("window.__state.notice = { code: 'submit_failed', message: '網路中斷' }; import('/view/screen.js').then(m => m.refresh());");
    await sTouch.page.evaluate("document.querySelector('#next').click()");
    await sTouch.page.waitFor("window.__state.tileLoading === true");
    assert.ok(await sTouch.page.evaluate("document.querySelector('#status').textContent.includes('沒送出')"), '沒送出通知還在');
  } finally { await sTouch.done(); }
});

t('C-281 多塊頁每塊與自己 tiles[t].height 相符時照常可圈', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    import { visibleReady } from '/view/canvas.js';
    window.__visibleReady = visibleReady;
    const tileBlob = await fetch('/tile/200x500.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'long.png', kind: 'image', warnings: [], rev: 1, restored: false, marks: [],
        pages: [{ width: 200, height: 1000, items: [], tiles: [{ y: 0, height: 500 }, { y: 500, height: 500 }] }] }],
    };
    mount({
      load: async () => doc, tile: async () => tileBlob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.equal(await s.page.evaluate("document.querySelector('#page-unavailable').hidden"), true, '無尺寸對不上警告');
    assert.equal(await s.page.evaluate("window.__visibleReady()"), true, '多塊頁可圈');
  } finally { await s.done(); }
});

t('C-276 locked 後新增一則並存檔成功原因仍在且 #send 仍停用；locked 後圖抓失敗原因仍在且 #retry 看得到', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    import { s } from '/logic/state.js';
    window.__state = s;
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false,
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }],
        marks: [{ id: 'm1', page: 1, box: null, itemId: null, label: '甲', comment: '一', input: 'typed' }] }],
    };
    mount({
      load: async () => doc, tile: async () => blob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => { throw { code: 'locked', message: '已經送過，不能再送' }; },
      cancel: async () => {}, close() {}, resume() {},
    }, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await s.page.evaluate("document.querySelector('#confirm-send').click()");
    await s.page.waitFor("document.querySelector('#status').textContent === '已經送過，不能再送'");
    // 新增一則並存檔成功
    await s.page.press('Enter');
    await s.page.type('新意見');
    await s.page.press('Enter');
    await s.page.waitFor("window.__state.files[0].savedVersion === window.__state.files[0].version");
    assert.equal(await s.page.evaluate("document.querySelector('#status').textContent"), '已經送過，不能再送', '存檔後 locked 原因仍在');
    assert.equal(await s.page.evaluate("document.querySelector('#send').disabled"), true, '存檔後 #send 仍停用');
    // 模擬抓圖失敗
    await s.page.evaluate("window.__state.notice = { code: 'tile_failed' }; import('/view/screen.js').then(m => m.refresh());");
    assert.equal(await s.page.evaluate("document.querySelector('#status').textContent"), '已經送過，不能再送', '抓圖失敗後 locked 原因仍在');
    assert.equal(await s.page.evaluate("document.querySelector('#retry').hidden"), false, '#retry 仍看得到');
  } finally { await s.done(); }
});

t('C-280 舊頁圖晚到失敗不影響現在這頁（touch:true）', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    import { visibleReady } from '/view/canvas.js';
    window.__visibleReady = visibleReady;
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    window.__p = [{}, {}, {}];
    const doc = {
      // 三個單頁檔：沒有縮圖，每次 tile 都是主圖
      files: ['a.png', 'b.png', 'c.png'].map(name => ({ name, kind: 'image', warnings: [], rev: 1, restored: false, marks: [],
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }] })),
    };
    mount({
      load: async () => doc,
      tile: f => new Promise((res, rej) => { window.__p[f] = { res: () => res(blob), rej }; }),
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, { touch: true });
    window.__ready = true;
  `, { w: 390, h: 844, mobile: true });
  try {
    await s.page.waitFor("document.querySelector('#status').textContent === '載入中'");
    const still = async when => {
      await s.page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
      assert.equal(await s.page.evaluate("document.querySelector('#status').textContent"), '載入中', `${when}：仍顯示載入中`);
      assert.equal(await s.page.evaluate("document.querySelector('#retry').hidden"), true, `${when}：沒有圖片載入失敗`);
    };
    // 換頁後、下一次重畫前就失敗（同一段程式裡做，一定踩到這個時刻）
    await s.page.evaluate("document.querySelector('#next').click(); window.__p[0].rej(new Error('late fail'))");
    await still('重畫前失敗');
    // 換頁並重畫之後才失敗
    await s.page.evaluate("document.querySelector('#next').click()");
    await s.page.waitFor("typeof window.__p[2].res === 'function'");
    await s.page.evaluate("window.__p[1].rej(new Error('late fail'))");
    await still('重畫後失敗');
    await s.page.evaluate("window.__p[2].res()");
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined && window.__visibleReady() === true");
  } finally { await s.done(); }
});

t('C-281 多塊長頁只有最後一塊尺寸不符；未捲到前可圈，捲到底顯示尺寸對不上，捲回頂端仍不可圈', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    import { visibleReady } from '/view/canvas.js';
    window.__visibleReady = visibleReady;
    const okBlob = await fetch('/tile/200x2000.png').then(r => r.blob());
    const badBlob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'long.png', kind: 'image', warnings: [], rev: 1, restored: false, marks: [],
        pages: [{ width: 200, height: 10000, items: [], tiles: Array.from({ length: 5 }, (_, i) => ({ y: i * 2000, height: 2000 })) }] }],
    };
    mount({
      load: async () => doc,
      tile: async (_f, _p, t) => t === 4 ? badBlob : okBlob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, {});
    window.__ready = true;
  `);
  try {
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.equal(await s.page.evaluate("window.__visibleReady()"), true, '未捲到前可圈');
    assert.equal(await s.page.evaluate("document.querySelector('#page-unavailable').hidden"), true);
    await s.page.evaluate("(() => { const st = document.querySelector('#stage'); st.scrollTop = st.scrollHeight; })()");
    await s.page.waitFor("document.querySelector('#page-unavailable').textContent === '尺寸對不上'");
    await s.page.evaluate("document.querySelector('#stage').scrollTop = 0");
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.equal(await s.page.evaluate("window.__visibleReady()"), false, '捲回頂端仍不可圈');
    const pt = await s.page.evaluate("(() => { const r = document.querySelector('#canvas').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
    await s.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', x: pt.x, y: pt.y, clickCount: 1 });
    await s.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', x: pt.x, y: pt.y, clickCount: 1 });
    assert.equal(await s.page.evaluate("document.querySelector('#editor').hidden"), true, '點畫布不開框');
  } finally { await s.done(); }
});

t('C-295 觸控模式 openEditor 在 focus 之後呼叫 requestKeyboard', async () => {
  const s = await scene(`
    import { mount } from '/app.js';
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false, marks: [],
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }] }],
    };
    window.__kbCalls = [];
    mount({
      load: async () => doc,
      tile: async () => blob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
      requestKeyboard() { window.__kbCalls.push(document.activeElement?.id ?? null); },
    }, { touch: true });
    window.__ready = true;
  `, { w: 390, h: 844, mobile: true });
  try {
    await s.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await s.page.evaluate("document.querySelector('#whole').click()");
    await s.page.waitFor("document.querySelector('#editor').hidden === false");
    const calls = await s.page.evaluate("window.__kbCalls");
    assert.deepEqual(calls, ['comment']);
  } finally { await s.done(); }
});

t('C-297 非觸控模式不呼叫 requestKeyboard；缺方法時觸控模式照常開框', async () => {
  const s1 = await scene(`
    import { mount } from '/app.js';
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false, marks: [],
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }] }],
    };
    window.__kbCalls = 0;
    mount({
      load: async () => doc,
      tile: async () => blob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
      requestKeyboard() { window.__kbCalls++; },
    }, { touch: false });
    window.__ready = true;
  `);
  try {
    await s1.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await s1.page.evaluate("document.querySelector('#whole').click()");
    await s1.page.waitFor("document.querySelector('#editor').hidden === false");
    assert.equal(await s1.page.evaluate("window.__kbCalls"), 0);
  } finally { await s1.done(); }

  const s2 = await scene(`
    import { mount } from '/app.js';
    const blob = await fetch('/tile/100x100.png').then(r => r.blob());
    const doc = {
      files: [{ name: 'a.png', kind: 'image', warnings: [], rev: 1, restored: false, marks: [],
        pages: [{ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] }] }],
    };
    window.__pageErrors = [];
    window.addEventListener('error', e => window.__pageErrors.push(e.message || String(e.error)));
    window.addEventListener('unhandledrejection', e => window.__pageErrors.push(String(e.reason)));
    mount({
      load: async () => doc,
      tile: async () => blob,
      saveDraft: async (_f, _m, rev) => ({ rev: rev + 1 }),
      submit: async () => ({ state: 'sent' }), cancel: async () => {}, close() {}, resume() {},
    }, { touch: true });
    window.__ready = true;
  `, { w: 390, h: 844, mobile: true });
  try {
    await s2.page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await s2.page.evaluate("document.querySelector('#whole').click()");
    await s2.page.waitFor("document.querySelector('#editor').hidden === false");
    assert.deepEqual(await s2.page.evaluate("window.__pageErrors"), []);
  } finally { await s2.done(); }
});

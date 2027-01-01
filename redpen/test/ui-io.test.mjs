// 畫面與傳輸的界線（DESIGN 第 13 節 C-163～C-166）。會開真的無頭 Chrome，請在 flock 內跑。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeServer } from './fake-server.mjs';
import { openBrowser, openPage, withTimeout } from './browser.mjs';

// 每一條測試的時限：卡住就在 60 秒內失敗，不掛住整組
const t = (name, fn) => test(name, { timeout: 60000 }, fn);

const browser = await openBrowser();
after(() => withTimeout(browser.close(), 15000, '關閉 Chrome').catch(error => console.error(error.message)));

// 每個測試一組假服務與一個新分頁；測完收掉
async function scene(options = {}) {
  const server = await fakeServer(options);
  let page;
  try {
    page = await openPage(browser, server.url);
    await page.waitFor("document.querySelectorAll('#files button').length > 0 && document.querySelector('#canvas').dataset.drawn !== undefined");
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

// 頁面載入後才包 fetch：之後每次呼叫記一行「方法 路徑 有沒有帶 token」
const LOG_FETCH = `(() => {
  window.__log = [];
  const send = window.fetch;
  window.fetch = (url, options = {}) => {
    window.__log.push(\`\${options.method || 'GET'} \${url} \${Boolean(options.headers?.['X-Redpen-Token'])}\`);
    return send(url, options);
  };
})()`;

// 等假服務的存活連線數變成 n（連上或斷開時檢查，不靠時間）
function waitOpen(state, n) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`逾時：存活連線數 ${n}`)), 5000);
    const check = () => {
      if (state.aliveOpen !== n) return;
      clearTimeout(timer);
      state.onAlive = null;
      resolve();
    };
    state.onAlive = check;
    check();
  });
}

// ---- C-165 電腦版的 HTTP 動作照舊 ----

t('C-165 存草稿、準備送出、上傳截圖、送出：方法、路徑與 token 標頭與順序不變', async () => {
  const s = await scene({ count: 1 });
  try {
    await s.page.evaluate(LOG_FETCH);
    await s.page.press('Enter');
    await s.page.type('記一則');
    await s.page.press('Enter');
    await s.page.waitFor("document.querySelector('#status').textContent === '已存'");
    await s.page.evaluate("document.querySelector('#send').click()");
    await s.page.waitFor("document.querySelector('#confirm').hidden === false");
    await s.page.evaluate("document.querySelector('#confirm-send').click()");
    await s.page.waitFor("document.querySelector('#status').textContent === '已送出，可以關掉'");
    assert.deepEqual(await s.page.evaluate('window.__log'), [
      'PUT /api/draft/0 true',
      'POST /api/plan true',
      'GET /api/page/0/0/0 true',
      'PUT /api/shot/test/f1-p1-1.png true',
      'POST /api/submit true',
    ]);
  } finally { await s.done(); }
});

t('C-165 不送了：POST /api/cancel 帶 token，成功後顯示已取消', async () => {
  const s = await scene({ count: 1 });
  try {
    await s.page.evaluate(LOG_FETCH);
    await s.page.evaluate("document.querySelector('#cancel').click()");
    await s.page.waitFor("document.querySelector('#status').textContent === '已取消，可以關掉'");
    assert.deepEqual(await s.page.evaluate('window.__log'), ['POST /api/cancel true']);
  } finally { await s.done(); }
});

// ---- C-163 畫面本身不碰傳輸 ----

t('C-163 app.js 不含 fetch、/api/、sessionStorage、location（傳輸在 io-http.js）', async () => {
  const source = await readFile(new URL('../ui/app.js', import.meta.url), 'utf8');
  for (const word of ['fetch', '/api/', 'sessionStorage', 'location']) assert.equal(source.includes(word), false, word);
});

// ---- C-164 畫面只經傳進來的 io：假 io 啟動，不碰網路，圈一次、存、送出走得完 ----

t('C-164 假 io 啟動畫面：圈一次、存、送出都經 io；送出的截圖由畫面畫、交給 io 上傳', async () => {
  const server = await fakeServer({ count: 1 });
  let page;
  try {
    page = await openPage(browser, `${server.url.split('#')[0]}fake-io.html`);
    await page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await page.drag([0.2, 0.2], [0.6, 0.6]);
    await page.waitFor("document.querySelector('#editor').hidden === false");
    await page.type('假 io 的意見');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存'");
    await page.evaluate("document.querySelector('#send').click()");
    await page.waitFor("document.querySelector('#confirm').hidden === false");
    await page.evaluate("document.querySelector('#confirm-send').click()");
    await page.waitFor("document.querySelector('#status').textContent === '已送出，可以關掉'");
    const calls = await page.evaluate('window.__calls');
    assert.deepEqual(calls.map(c => c.op), ['saveDraft', 'submit', 'shot']);
    assert.deepEqual(calls[0], { op: 'saveDraft', f: 0, marks: 1, baseRev: 1 });
    assert.equal(calls[2].name, 'f1-p1-1.png');
    assert.equal(calls[2].type, 'image/png');
    assert.ok(calls[2].bytes > 0);
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    await server.close();
  }
});

// ---- C-166 存活連線跟著頁面的離開與回來 ----

t('C-166 pagehide 中止存活連線；pageshow（persisted）後再連一條', async () => {
  const s = await scene();
  try {
    await waitOpen(s.state, 1);
    await s.page.evaluate("dispatchEvent(new Event('pagehide'))");
    await waitOpen(s.state, 0);
    await s.page.evaluate("dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))");
    await waitOpen(s.state, 1);
    assert.equal(s.state.aliveConnections, 2);
  } finally { await s.done(); }
});

// ---- C-176 mount 匯出的 back、flush、dirty（假 io 的頁）----

t('C-176 mount 匯出的 back：先關確認框、再關小框，都沒有就回 false；dirty 看未存的字；flush 把小框的字存成一則', async () => {
  const server = await fakeServer({ count: 1 });
  let page;
  try {
    page = await openPage(browser, `${server.url.split('#')[0]}fake-io.html`);
    await page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.equal(await page.evaluate('window.__screen.back()'), false, '什麼都沒開');
    assert.equal(await page.evaluate('window.__screen.dirty()'), false);
    await page.drag([0.2, 0.2], [0.6, 0.6]);
    await page.waitFor("document.querySelector('#editor').hidden === false");
    await page.type('先打');
    assert.equal(await page.evaluate('window.__screen.dirty()'), true, '小框的字還沒存也算未存');
    assert.equal(await page.evaluate('window.__screen.back()'), true, '小框開著：關小框');
    assert.equal(await page.evaluate("document.querySelector('#editor').hidden"), true);
    assert.equal(await page.evaluate('window.__screen.back()'), false);
    await page.drag([0.2, 0.2], [0.6, 0.6]);
    await page.waitFor("document.querySelector('#editor').hidden === false");
    await page.type('甲');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存'");
    await page.evaluate("document.querySelector('#send').click()");
    await page.waitFor("document.querySelector('#confirm').hidden === false");
    assert.equal(await page.evaluate('window.__screen.back()'), true, '確認框開著：先關它');
    assert.equal(await page.evaluate("document.querySelector('#confirm').hidden"), true);
    await page.drag([0.2, 0.2], [0.6, 0.6]);
    await page.waitFor("document.querySelector('#editor').hidden === false");
    await page.type('乙');
    await page.evaluate('window.__screen.flush()');
    await page.waitFor("document.querySelector('#status').textContent === '已存'");
    const saves = (await page.evaluate('window.__calls')).filter(c => c.op === 'saveDraft');
    assert.equal(saves.at(-1).marks, 2, 'flush 把小框的字存成第二則');
    assert.equal(await page.evaluate('window.__screen.dirty()'), false);
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    await server.close();
  }
});

// ---- C-177 到 C-179 連線與頁面的離開、回來（#135 審查的低項）----

// 等重新整理後的新頁畫好：換頁時舊頁的 evaluate 可能回「目標已導向」，這時重試
async function settleAfterReload(page, expression) {
  for (let attempt = 1; ; attempt++) {
    try { return await page.waitFor(expression); } catch (error) {
      if (attempt >= 10 || !/navigated|destroyed|context|逾時/i.test(error.message)) throw error;
    }
  }
}

t('C-177 重新整理後仍認得連線：網址的代碼換成 token 存進 sessionStorage，重新整理後不用代碼也讀得到畫面', async () => {
  const s = await scene();
  try {
    assert.equal(await s.page.evaluate("sessionStorage.getItem('redpen-token')"), 'test-token');
    await s.page.evaluate('setTimeout(() => location.reload(), 0); null');
    // 重新整理會換掉頁面：舊頁的請求可能被中斷，等新頁畫好時重試
    await settleAfterReload(s.page, "document.querySelectorAll('#files button').length > 0 && document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.equal(await s.page.evaluate("document.querySelector('#status').textContent"), '已存');
    assert.deepEqual(s.page.errors, []);
  } finally { await s.done(); }
});

t('C-178 網址的一次性代碼兌換後清掉：網址列的 hash 不再有 c=', async () => {
  const s = await scene();
  try {
    assert.equal(await s.page.evaluate('location.hash'), '');
    assert.equal(await s.page.evaluate("location.href.includes('test-code')"), false);
  } finally { await s.done(); }
});

t('C-179 pageshow 只在 persisted 時重連：不是從快取回來就不連、也不送任何請求', async () => {
  const s = await scene();
  try {
    await waitOpen(s.state, 1);
    await s.page.evaluate(LOG_FETCH);
    await s.page.evaluate("dispatchEvent(new Event('pagehide'))");
    await waitOpen(s.state, 0);
    await s.page.evaluate("dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }))");
    assert.deepEqual(await s.page.evaluate('window.__log'), [], '沒有重連，也沒有任何請求');
    await s.page.evaluate("dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))");
    assert.deepEqual(await s.page.evaluate('window.__log'), ['GET /api/alive true']);
    await waitOpen(s.state, 1);
  } finally { await s.done(); }
});

// ---- C-180 取圖失敗不當成功 ----

t('C-180 取圖失敗不當成功：圖拿不到時顯示圖片載入失敗，畫布沒有畫上，狀態不是已存', async () => {
  const server = await fakeServer({ count: 1 });
  let page;
  try {
    server.state.pageFail = true;
    page = await openPage(browser, server.url);
    await page.waitFor("document.querySelector('#status').textContent === '圖片載入失敗'");
    assert.equal(await page.evaluate("document.querySelector('#canvas').dataset.drawn"), undefined);
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    await server.close();
  }
});

// ---- C-181 載入時沒有 id 的意見補上；C-182 flush 等草稿存完才結束（PR #141 審查的低項）----

t('C-181 載入時沒有 id 的意見補上：存草稿時每則都有 id，而且不重複', async () => {
  const server = await fakeServer({ count: 1 });
  let page;
  try {
    page = await openPage(browser, `${server.url.split('#')[0]}fake-io.html?marks=2`);
    await page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await page.drag([0.2, 0.2], [0.6, 0.6]);
    await page.waitFor("document.querySelector('#editor').hidden === false");
    await page.type('新的');
    await page.press('Enter');
    await page.waitFor("Array.isArray(window.__ids) && window.__ids.length === 3");
    const ids = await page.evaluate('window.__ids');
    assert.ok(ids.every(id => typeof id === 'string' && id.length > 0), `每則都有 id：${JSON.stringify(ids)}`);
    assert.equal(new Set(ids).size, 3, `不重複：${JSON.stringify(ids)}`);
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    await server.close();
  }
});

t('C-182 flush 等草稿存完才結束：草稿還在存時 flush 不結束，存完才結束', async () => {
  const server = await fakeServer({ count: 1 });
  let page;
  try {
    page = await openPage(browser, `${server.url.split('#')[0]}fake-io.html`);
    await page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await page.evaluate('window.__hold = new Promise(resolve => { window.__release = resolve; }); null');
    await page.drag([0.2, 0.2], [0.6, 0.6]);
    await page.waitFor("document.querySelector('#editor').hidden === false");
    await page.type('甲');
    await page.press('Enter');
    await page.waitFor("window.__calls.some(c => c.op === 'saveDraft')");
    await page.evaluate("window.__flushed = false; window.__screen.flush().then(() => { window.__flushed = true; }); null");
    assert.equal(await page.evaluate('window.__flushed'), false, '草稿還在存：flush 不結束');
    await page.evaluate('window.__release()');
    await page.waitFor('window.__flushed === true');
    assert.equal(await page.evaluate("document.querySelector('#status').textContent"), '已存');
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    await server.close();
  }
});

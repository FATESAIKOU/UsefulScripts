import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openBrowser, openPage } from './browser.mjs';
import { grayPng } from './fake-server.mjs';

// 接真的服務（redpen.mjs），UI 用 redpen/ui/。REDPEN_ENTRY 可指到別的樹的 redpen.mjs。
const entry = process.env.REDPEN_ENTRY || fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const unavailable = existsSync(entry) ? false : `尚未合併：找不到 ${entry}（#84 的 redpen.mjs）`;

const browser = unavailable ? null : await openBrowser();
after(() => browser?.close());
// 還活著的服務：測試中途失敗（例如開頁面逾時）時在檔案結束前收掉，不讓行程留住測試行程
const services = new Map();
after(async () => {
  for (const child of [...services.keys()]) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  await Promise.all([...services.values()]);
});

const RED = [217, 53, 31];

// 起真的服務，等它印出網址。dir 可以給，同一個 dir 再開就會接回草稿。
async function startRedpen(count, { dir, out, env = {} } = {}) {
  dir ??= await mkdtemp(path.join(tmpdir(), 'redpen-e2e-'));
  const files = [];
  for (let i = 1; i <= count; i++) {
    const file = path.join(dir, `slide-${String(i).padStart(2, '0')}.png`);
    if (!existsSync(file)) await writeFile(file, grayPng(100, 100, 200));
    files.push(file);
  }
  out ??= path.join(dir, 'out');
  const child = spawn(process.execPath, [entry, '--no-open', '--out', out, ...files], {
    env: { ...process.env, REDPEN_STATE_DIR: path.join(dir, 'state'), ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  services.set(child, exited);
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`服務啟動逾時：${stderr}`)), 15000);
    const look = () => {
      const match = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[^\s]+/);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    };
    child.stderr.on('data', look);
    child.once('close', () => { clearTimeout(timer); reject(new Error(`服務提前結束：${stderr}`)); });
  });
  return {
    url, out, dir, exited, child,
    stdout: () => stdout,
    stderr: () => stderr,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exited;
    },
    async cleanup() {
      await this.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function openUi(url) {
  const page = await openPage(browser, url);
  await page.waitFor("document.querySelectorAll('#files button').length > 0 && document.querySelector('#status').textContent === '已存'");
  // 第一次繪製完成才算就緒（測試圖都是 100×100，畫布預設 300 寬）；不然開頭的按鍵會被忽略
  await page.waitFor("document.querySelector('#canvas').width === 100");
  return page;
}

// 用真的滑鼠點元素中心（不呼叫頁面的函式）。
async function clickEl(page, selector) {
  const [x, y] = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('找不到 ' + ${JSON.stringify(selector)});
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  })()`);
  await page.mouse('mouseMoved', x, y, 0);
  await page.mouse('mousePressed', x, y);
  await page.mouse('mouseReleased', x, y);
}

// 在 scope 裡找文字完全相同的按鈕，用真的滑鼠點它。
async function clickText(page, scope, text) {
  const point = await page.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(scope)})].find(e => e.textContent.trim() === ${JSON.stringify(text)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  })()`);
  assert.ok(point, `找不到 ${scope} 裡的「${text}」`);
  await page.mouse('mouseMoved', point[0], point[1], 0);
  await page.mouse('mousePressed', point[0], point[1]);
  await page.mouse('mouseReleased', point[0], point[1]);
}

// 送出的新流程：按「送出」→ 確認框裡再按「送出」。
async function sendAll(page) {
  await clickEl(page, '#send');
  await page.waitFor("document.querySelector('#confirm:not([hidden])') !== null");
  await clickText(page, '#confirm:not([hidden]) button', '送出');
  await page.waitFor("document.querySelector('#status').textContent.includes('已送出')", 30000);
}

async function typeComment(page, text) {
  await page.press('Enter');
  // 等小框真的打開才打字（圖慢時按下去的字會掉）
  await page.waitFor("document.querySelector('#editor').hidden === false");
  await page.type(text);
  await page.press('Enter');
  await page.waitFor(`document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes(${JSON.stringify(text)})`);
}

const readPngSize = buffer => [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];

test('C-40 真服務截圖：框四邊是紅色，編號圓點在框角', { skip: unavailable }, async () => {
  const red = await startRedpen(1);
  const page = await openUi(red.url);
  try {
    await page.drag([0.2, 0.2], [0.8, 0.8]);
    await page.waitFor("document.querySelector('#editor').hidden === false");
    await page.type('圈選');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('圈選')");
    await sendAll(page);
    assert.equal((await red.exited).code, 0);
    const result = JSON.parse(red.stdout());
    const comment = result.files[0].comments[0];
    const [x, y, w, h] = comment.box_px;
    const image = (await readFile(path.join(red.out, comment.screenshot))).toString('base64');
    const points = [[x + Math.floor(w / 2), y], [x + Math.floor(w / 2), y + h - 1], [x, y + Math.floor(h / 2)], [x + w - 1, y + Math.floor(h / 2)]];
    const dot = await page.evaluate(`new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const c = document.createElement('canvas');
        c.width = image.width; c.height = image.height;
        const ctx = c.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        const red = (px, py) => { const i = (py * c.width + px) * 4; return d[i] === 217 && d[i + 1] === 53 && d[i + 2] === 31; };
        const r = Math.max(1, c.width / 640) * 10;
        let found = false;
        for (let py = Math.max(0, ${y} - 2 * r); py < ${y} - 1; py++) for (let px = Math.max(0, ${x} - 2 * r); px < ${x} - 1; px++) if (red(px, py)) found = true;
        resolve({ points: ${JSON.stringify(points)}.map(([px, py]) => red(px, py)), dot: found });
      };
      image.onerror = reject;
      image.src = 'data:image/png;base64,${image}';
    })`);
    assert.deepEqual(dot.points, [true, true, true, true]);
    assert.equal(dot.dot, true);
  } finally {
    await page.close();
    await red.cleanup();
  }
});

test('C-51 真服務：存檔被延後時，送出仍含全部意見', { skip: unavailable }, async () => {
  const red = await startRedpen(1);
  const page = await openUi(red.url);
  // 第一則存檔先停住；放行之後到的暫停請求立刻放行
  const held = [];
  let releasing = false;
  let firstPause;
  const pausedOnce = new Promise(resolve => { firstPause = resolve; });
  const off = browser.on(event => {
    if (event.sessionId !== page.sessionId || event.method !== 'Fetch.requestPaused') return;
    if (releasing) page.send('Fetch.continueRequest', { requestId: event.params.requestId });
    else held.push(event.params.requestId);
    firstPause();
  });
  try {
    await page.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/draft/*', requestStage: 'Request' }] });
    await page.press('Enter');
    await page.type('第一則');
    await page.press('Enter');
    await pausedOnce;
    await page.press('Enter');
    await page.type('第二則');
    await clickEl(page, '#send');
    await page.waitFor("document.querySelector('#confirm:not([hidden])') !== null");
    await clickText(page, '#confirm:not([hidden]) button', '送出');
    assert.equal(await page.evaluate("document.querySelector('#status').textContent.includes('已送出')"), false);
    releasing = true;
    for (const requestId of held.splice(0)) await page.send('Fetch.continueRequest', { requestId });
    await page.waitFor("document.querySelector('#status').textContent.includes('已送出')", 30000);
    await page.send('Fetch.disable');
    assert.equal((await red.exited).code, 0);
    assert.deepEqual(JSON.parse(red.stdout()).files[0].comments.map(c => c.comment), ['第一則', '第二則']);
  } finally {
    off();
    await page.close();
    await red.cleanup();
  }
});

test('23 張圖：圈第 1、12、23 張、送出，JSON 與三張截圖對得上，結束碼 0；⌘Enter 不送', { skip: unavailable }, async () => {
  const red = await startRedpen(23);
  const page = await openUi(red.url);
  const marked = [0, 11, 22];
  try {
    for (let i = 0; i < 23; i++) {
      if (marked.includes(i)) await typeComment(page, `第${i + 1}張`);
      if (i < 22) await page.press('ArrowRight');
    }
    // 新規格：⌘Enter 不送，也不跳確認框
    await page.press('Enter', { modifiers: 2 });
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 0))');
    assert.equal(await page.evaluate("document.querySelector('#status').textContent.includes('已送出') || document.querySelector('#confirm:not([hidden])') !== null"), false, '⌘Enter 不該送出或開確認框');
    await sendAll(page);
    assert.equal((await red.exited).code, 0);
    const result = JSON.parse(red.stdout());
    assert.equal(result.files.length, 23);
    result.files.forEach((file, i) => {
      if (marked.includes(i)) {
        assert.deepEqual(file.comments.map(c => c.comment), [`第${i + 1}張`]);
        assert.equal(file.screenshots.length, 1);
      } else {
        assert.deepEqual(file.comments, []);
        assert.deepEqual(file.screenshots, []);
      }
    });
    // 三張截圖：JSON 宣告的尺寸與 PNG 一致，意見指到的截圖在 JSON 裡列著
    for (const i of marked) {
      const file = result.files[i];
      const screenshot = file.screenshots[0];
      const bytes = await readFile(path.join(red.out, screenshot.file));
      assert.deepEqual(readPngSize(bytes), [screenshot.width, screenshot.height]);
      assert.equal(file.comments[0].screenshot, screenshot.file);
    }
    const names = await readFile(path.join(red.out, 'feedback.json'), 'utf8');
    assert.equal(names, red.stdout());
  } finally {
    await page.close();
    await red.cleanup();
  }
});

test('重開：接回草稿、停在已送出那頁的下一頁；再送只帶新的', { skip: unavailable }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-e2e-reopen-'));
  try {
    const first = await startRedpen(4, { dir, out: path.join(dir, 'out-1') });
    const page1 = await openUi(first.url);
    try {
      await typeComment(page1, '第一張');
      await page1.press('ArrowRight');
      await typeComment(page1, '第二張');
      await sendAll(page1);
      assert.equal((await first.exited).code, 0);
      // C-81：送完的畫面說明
      assert.match(await page1.evaluate("document.body.textContent"), /要接著圈，請 AI 用同樣的檔再開一次/);
    } finally {
      await page1.close();
      await first.stop();
    }
    const second = await startRedpen(4, { dir, out: path.join(dir, 'out-2') });
    const page2 = await openUi(second.url);
    try {
      // 最後一張有已送出意見的是第 2 張，下一頁是第 3 張
      await page2.waitFor("document.querySelector('#page-number').textContent.startsWith('3 /')");
      // 橫幅是每個檔各自的（這個檔的草稿裡有意見才顯示），停的第 3 張沒有接回的意見，所以不顯示
      await typeComment(page2, '新的');
      await sendAll(page2);
      assert.equal((await second.exited).code, 0);
      const result = JSON.parse(second.stdout());
      const comments = result.files.flatMap(f => f.comments.map(c => c.comment));
      assert.deepEqual(comments, ['新的'], '已送出過的不該再送');
    } finally {
      await page2.close();
      await second.cleanup();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('C-79 按「送出」先出現確認；再看看（Esc）不送、意見都在；確認框開著時數字鍵不作用', { skip: unavailable }, async () => {
  const red = await startRedpen(2);
  const page = await openUi(red.url);
  try {
    await typeComment(page, '確認一');
    await page.press('ArrowRight');
    await typeComment(page, '確認二');
    await clickEl(page, '#send');
    await page.waitFor("document.querySelector('#confirm:not([hidden])') !== null");
    assert.match(await page.evaluate("document.querySelector('#confirm').textContent"), /送出 2 則意見？/);
    assert.equal(await page.evaluate("document.activeElement?.textContent.trim()"), '再看看', '預設焦點在「再看看」');
    await page.press('3');
    await page.press('Escape');
    await page.waitFor("document.querySelector('#confirm:not([hidden])') === null");
    assert.equal(await page.evaluate("document.querySelector('#status').textContent.includes('已送出')"), false);
    await sendAll(page);
    assert.equal((await red.exited).code, 0);
    // 數字鍵 3 在確認框開著時不作用：只有兩則意見
    assert.deepEqual(JSON.parse(red.stdout()).files.flatMap(f => f.comments.map(c => c.comment)), ['確認一', '確認二']);
  } finally {
    await page.close();
    await red.cleanup();
  }
});

test('按「不送了」→ 碼 2、stdout 空', { skip: unavailable }, async () => {
  const red = await startRedpen(1);
  const page = await openUi(red.url);
  try {
    await clickEl(page, '#cancel');
    const { code } = await red.exited;
    assert.equal(code, 2, red.stderr());
    assert.equal(red.stdout(), '');
  } finally {
    await page.close();
    await red.cleanup();
  }
});

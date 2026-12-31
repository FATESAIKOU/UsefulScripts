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

const RED = [217, 53, 31];

// 起真的服務，等它印出網址
async function startRedpen(count) {
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-e2e-'));
  const files = [];
  for (let i = 1; i <= count; i++) {
    const file = path.join(dir, `slide-${String(i).padStart(2, '0')}.png`);
    await writeFile(file, grayPng(100, 100, 200));
    files.push(file);
  }
  const out = path.join(dir, 'out');
  const child = spawn(process.execPath, [entry, '--no-open', '--out', out, ...files], {
    env: { ...process.env, REDPEN_STATE_DIR: path.join(dir, 'state') }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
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
    url, out, exited, child,
    stdout: () => stdout,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exited;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function openUi(url) {
  const page = await openPage(browser, url);
  await page.waitFor("document.querySelectorAll('#files button').length > 0 && document.querySelector('#status').textContent === '已存'");
  return page;
}

test('C-40 真服務截圖：框四邊是紅色，編號圓點在框角', { skip: unavailable }, async () => {
  const red = await startRedpen(1);
  const page = await openUi(red.url);
  try {
    await page.drag([0.2, 0.2], [0.8, 0.8]);
    await page.waitFor("document.querySelector('#editor').hidden === false");
    await page.type('圈選');
    await page.press('Enter');
    await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('圈選')");
    await page.press('Enter', { modifiers: 2 });
    await page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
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
    await red.stop();
  }
});

test('C-51 真服務：存檔被延後時，送出仍含全部意見', { skip: unavailable }, async () => {
  const red = await startRedpen(1);
  const page = await openUi(red.url);
  const held = [];
  let firstPause;
  const pausedOnce = new Promise(resolve => { firstPause = resolve; });
  const off = browser.on(event => {
    if (event.sessionId !== page.sessionId || event.method !== 'Fetch.requestPaused') return;
    held.push(event.params.requestId);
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
    await page.press('Enter', { modifiers: 2 });
    assert.equal(await page.evaluate("document.querySelector('#status').textContent.includes('已送出')"), false);
    for (const requestId of held.splice(0)) await page.send('Fetch.continueRequest', { requestId });
    await page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    await page.send('Fetch.disable');
    assert.equal((await red.exited).code, 0);
    assert.deepEqual(JSON.parse(red.stdout()).files[0].comments.map(c => c.comment), ['第一則', '第二則']);
  } finally {
    off();
    await page.close();
    await red.stop();
  }
});

test('C-51 真服務：23 張圖各一則，走一遍後送出', { skip: unavailable }, async () => {
  const red = await startRedpen(23);
  const page = await openUi(red.url);
  try {
    for (let i = 0; i < 23; i++) {
      await page.press('Enter');
      await page.type(`第${i + 1}張`);
      await page.press('Enter');
      await page.waitFor(`document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('第${i + 1}張')`);
      if (i < 22) await page.press('ArrowRight');
    }
    await page.press('Enter', { modifiers: 2 });
    await page.waitFor("document.querySelector('#status').textContent.includes('已送出')");
    assert.equal((await red.exited).code, 0);
    const result = JSON.parse(red.stdout());
    assert.equal(result.files.length, 23);
    assert.deepEqual(result.files.map(f => f.comments.map(c => c.comment)), Array.from({ length: 23 }, (_, i) => [`第${i + 1}張`]));
  } finally {
    await page.close();
    await red.stop();
  }
});

// #87 端到端：真的 PDF（真 poppler）開起來、真的滑鼠點一行字、送出，JSON 的 element_text 是那行字。
// 要真的 Chrome 與 poppler；這台沒有就略過，CI（REDPEN_REQUIRE_ALL=1）缺了就紅。跑之前用 flock 拿 browser.lock。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser, openPage } from './browser.mjs';
import { makeTextPdf } from './pdf-fixtures.mjs';

const entry = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const REQUIRE = process.env.REDPEN_REQUIRE_ALL === '1';
const have = name => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0;
const missing = ['pdftotext', 'pdftoppm'].filter(name => !have(name));
const unavailable = missing.length ? `這台沒有 ${missing.join('、')}` : false;
const skip = unavailable && !REQUIRE ? unavailable : false;

const browser = unavailable ? null : await openBrowser();
after(() => browser?.close());

// 用真的滑鼠點頁面上的一個座標（視窗座標）。
async function clickAt(page, x, y) {
  await page.mouse('mouseMoved', x, y, 0);
  await page.mouse('mousePressed', x, y);
  await page.mouse('mouseReleased', x, y);
}
// 在 scope 裡找文字完全相同的元素，用真的滑鼠點它的中心。
async function clickText(page, scope, text) {
  const point = await page.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(scope)})].find(e => e.textContent.trim() === ${JSON.stringify(text)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  })()`);
  assert.ok(point, `找不到 ${scope} 裡的「${text}」`);
  await clickAt(page, point[0], point[1]);
}

test('#87 端到端：真的 PDF、點「Hello」那一行、寫意見、送出 → JSON 的 element_text 是 Hello', { skip }, async () => {
  if (unavailable) assert.fail(unavailable);
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-pdf-e2e-'));
  const pdf = path.join(dir, 'handout.pdf');
  // 一頁 300×400，Hello 在左上：字框大約是頁寬 0.14–0.29、頁高 0.08–0.14（字的中心約在 0.175、0.109）
  writeFileSync(pdf, makeTextPdf([{ w: 300, h: 400, text: [{ x: 20, y: 350, str: 'Hello' }] }]));
  const child = spawn(process.execPath, [entry, '--no-open', '--out', path.join(dir, 'out'), pdf], {
    env: { ...process.env, REDPEN_STATE_DIR: path.join(dir, 'state') }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`服務啟動逾時：${stderr}`)), 60000);
      const look = () => {
        const match = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[^\s]+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      };
      child.stderr.on('data', look);
      child.once('close', () => { clearTimeout(timer); reject(new Error(`服務提前結束：${stderr}`)); });
    });
    const page = await openPage(browser, url);
    try {
      await page.waitFor("document.querySelector('#status').textContent === '已存'");
      // 第一張畫好才點（畫布寬度 > 0）
      await page.waitFor("(() => { const c = document.querySelector('#sheet canvas'); return !!c && c.width > 0; })()", 30000);
      const [x, y] = await page.evaluate(`(() => {
        const r = document.querySelector('#sheet canvas').getBoundingClientRect();
        return [r.left + r.width * 0.175, r.top + r.height * 0.109];
      })()`);
      await clickAt(page, x, y);
      await page.waitFor("document.querySelector('#editor').hidden === false");
      await page.type('看不懂');
      await page.press('Enter');
      await page.waitFor("document.querySelector('#status').textContent === '已存' && document.querySelector('#list').textContent.includes('看不懂')");
      const [sx, sy] = await page.evaluate("(() => { const r = document.querySelector('#send').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()");
      await clickAt(page, sx, sy);
      await page.waitFor("document.querySelector('#confirm:not([hidden])') !== null");
      await clickText(page, '#confirm:not([hidden]) button', '送出');
      await page.waitFor("document.querySelector('#status').textContent.includes('已送出')", 30000);
      assert.equal((await exited).code, 0, stderr);
      const result = JSON.parse(stdout);
      assert.equal(result.files[0].kind, 'pdf');
      const [comment] = result.files[0].comments;
      assert.equal(comment.comment, '看不懂');
      assert.equal(comment.element_text, 'Hello');
    } finally {
      await page.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});

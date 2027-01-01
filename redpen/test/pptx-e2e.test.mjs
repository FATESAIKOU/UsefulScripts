// #99 端到端：真的 pptx（真 soffice 與真 poppler）開起來、真的滑鼠點一個字、送出，JSON 的 element_text 是那個字。
// 要真的 Chrome、soffice、poppler；這台沒有就略過，CI（REDPEN_REQUIRE_ALL=1）缺了就紅。跑之前用 flock 拿 browser.lock。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openBrowser, openPage } from './browser.mjs';
import { checkPptx, convertPptx } from '../lib/render/pptx.mjs';
import { tool } from '../lib/render/pdf.mjs';
import { fodp } from './pptx-real-fixtures.mjs';

const entry = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const REQUIRE = process.env.REDPEN_REQUIRE_ALL === '1';
const SOFFICE = process.env.REDPEN_SOFFICE || 'soffice';
const TOKEN = 'E2ETOKEN';
const have = name => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0;
const missing = [];
if (!(SOFFICE.includes('/') ? existsSync(SOFFICE) : have(SOFFICE))) missing.push('soffice');
for (const name of ['pdftotext', 'pdftoppm', 'pdfinfo']) if (!have(name)) missing.push(name);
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

// 找 TOKEN 在 PDF 上的位置（pdftotext -bbox-layout）：回傳它中心點在頁上的比例。
function tokenFraction(pdf) {
  const html = spawnSync('pdftotext', ['-bbox-layout', pdf, '-'], { encoding: 'utf8' }).stdout;
  const page = html.match(/<page width="([\d.]+)" height="([\d.]+)"/);
  const word = html.match(new RegExp(`<word xMin="([\\d.]+)" yMin="([\\d.]+)" xMax="([\\d.]+)" yMax="([\\d.]+)">${TOKEN}</word>`));
  assert.ok(page && word, `PDF 上找不到 ${TOKEN}`);
  const [w, h] = [Number(page[1]), Number(page[2])];
  const [x0, y0, x1, y1] = word.slice(1).map(Number);
  return [((x0 + x1) / 2) / w, ((y0 + y1) / 2) / h];
}

test('#99 端到端：真的 pptx、點 E2ETOKEN、寫意見、送出 → JSON 的 element_text 是 E2ETOKEN', { skip }, async () => {
  if (unavailable) assert.fail(unavailable);
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-e2e-'));
  try {
    // 真的 pptx：平面 ODP 經真的 soffice 匯出。
    const src = path.join(dir, 'deck.fodp');
    writeFileSync(src, fodp({ pages: 1, text: () => TOKEN }));
    const profile = path.join(dir, 'profile');
    await tool('soffice', [`-env:UserInstallation=${pathToFileURL(profile).href}`, '--headless', '--norestore', '--convert-to', 'pptx', '--outdir', dir, src], { timeoutMs: 120000, totalMs: 120000 });
    const pptx = path.join(dir, 'deck.pptx');
    assert.ok(existsSync(pptx), '基底 pptx 做不出來');
    // 量位置用同一份檔轉出的 PDF（和 redpen 內部轉的是同一條路徑）。
    const measure = path.join(dir, 'measure');
    mkdirSync(measure);
    const pdfBytes = await convertPptx(checkPptx(readFileSync(pptx)).zip, { workDir: measure });
    const measured = path.join(measure, 'measured.pdf');
    writeFileSync(measured, pdfBytes);
    const [fx, fy] = tokenFraction(measured);

    const child = spawn(process.execPath, [entry, '--no-open', '--out', path.join(dir, 'out'), pptx], {
      env: { ...process.env, REDPEN_STATE_DIR: path.join(dir, 'state') }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    try {
      const url = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`服務啟動逾時：${stderr}`)), 120000);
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
        await page.waitFor("(() => { const c = document.querySelector('#sheet canvas'); return !!c && c.width > 0; })()", 60000);
        const [x, y] = await page.evaluate(`(() => {
          const r = document.querySelector('#sheet canvas').getBoundingClientRect();
          return [r.left + r.width * ${fx}, r.top + r.height * ${fy}];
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
        await page.waitFor("document.querySelector('#status').textContent.includes('已送出')", 60000);
        assert.equal((await exited).code, 0, stderr);
        const result = JSON.parse(stdout);
        assert.equal(result.files[0].kind, 'pptx');
        const [comment] = result.files[0].comments;
        assert.equal(comment.comment, '看不懂');
        assert.equal(comment.element_text, TOKEN);
      } finally {
        await page.close();
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exited;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

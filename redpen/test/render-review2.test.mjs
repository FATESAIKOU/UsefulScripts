// #86 審查（report-86-rev.md）warning 3、4：元素多的網頁不能拍到逾時；表單欄位名不能蓋掉 DOM 屬性。會開真的無頭 Chrome（請在 flock 內跑）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch } from '../lib/chrome.mjs';
import { render } from '../lib/render/index.mjs';
import { snapshot } from '../lib/store.mjs';

const dirs = [];
const dir = () => { const d = mkdtempSync(path.join(tmpdir(), 'redpen-rev2-')); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

async function renderHtml(html) {
  const d = dir();
  const file = path.join(d, 'page.html');
  writeFileSync(file, html);
  const browser = await launch();
  try {
    return await render(browser, snapshot(file), '.html');
  } finally { await browser.close(); }
}

test('審查w3 元素很多的網頁（6000 列兩欄表格）在逾時內拍完，每列的文字都在元素資料裡', async () => {
  const rows = Array.from({ length: 6000 }, (_, i) => `<tr><td>第${i}列</td><td>值${i}</td></tr>`).join('');
  // 逾時（30 秒）會在這裡拋「拍圖逾時」，不拋就表示量測與拍圖都在時限內完成
  const result = await renderHtml(`<!doctype html><meta charset="utf-8"><table>${rows}</table>`);
  assert.ok(result.pages[0].items.some(i => i.text === '第5999列'), '最後一列要在元素資料裡');
});

test('審查w4 表單欄位名是 children、tagName、textContent、getBoundingClientRect、parentElement 也照樣拍，元素文字照樣有', async () => {
  const names = ['children', 'tagName', 'textContent', 'getBoundingClientRect', 'parentElement'];
  const html = `<!doctype html><meta charset="utf-8">${names.map(n => `<form><input name="${n}"><span>欄位${n}</span></form>`).join('')}`;
  const result = await renderHtml(html);
  for (const n of names) {
    assert.ok(result.pages[0].items.some(i => i.text === `欄位${n}`), `欄位名 ${n} 不該蓋掉拍圖`);
  }
});

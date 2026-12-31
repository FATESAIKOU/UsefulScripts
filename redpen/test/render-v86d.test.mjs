// #86 第四批（design-86d）：網頁自己重新整理（C-115）等。會開真的無頭 Chrome，請在 flock 內跑（見 brief-common-redpen.md）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch } from '../lib/chrome.mjs';
import { render } from '../lib/render/index.mjs';
import { snapshot } from '../lib/store.mjs';

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

async function renderHtml(html) {
  const d = mkdtempSync(path.join(tmpdir(), 'redpen-v86d-'));
  dirs.push(d);
  const file = path.join(d, 'page.html');
  writeFileSync(file, html);
  const browser = await launch();
  try {
    return await render(browser, snapshot(file), '.html');
  } finally { await browser.close(); }
}

test('C-115 主文件自己要求重新整理（meta refresh 0）→ 照常拍完，沒有 external_blocked', async () => {
  const result = await renderHtml('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0"><p id="p">重新整理後仍拍得到</p>');
  assert.ok(result.pages[0].items.some(i => i.text === '重新整理後仍拍得到'));
  assert.ok(!result.warnings.includes('external_blocked'));
});

test('C-115 延遲 2 秒才重新整理的長頁 → 照常拍完', async () => {
  const result = await renderHtml('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2"><div style="height:3000px"></div><p>延遲重新整理</p>');
  assert.ok(result.pages[0].items.some(i => i.text === '延遲重新整理'));
});

test('C-115 腳本呼叫 location.reload() → 照常拍完', async () => {
  const result = await renderHtml('<!doctype html><meta charset="utf-8"><p>reload 之後</p><script>setTimeout(() => location.reload(), 300)</script>');
  assert.ok(result.pages[0].items.some(i => i.text === 'reload 之後'));
});

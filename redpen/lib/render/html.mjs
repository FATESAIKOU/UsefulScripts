import path from 'node:path';
import { renderPage, textPage } from './page.mjs';

// HTML：主文件用快照的位元組供應（和 sha256 一致），素材在拍圖時從主檔資料夾讀。
export async function renderHtml(browser, snap) {
  const main = { name: path.basename(snap.path), bytes: snap.data, type: 'text/html' };
  const page = await renderPage(browser, { main, folder: path.dirname(snap.realpath), mode: 'html' });
  return { kind: 'html', type: 'image/png', warnings: page.warnings, pages: page.pages };
}

// 純文字與 Markdown：先檢查 UTF-8（不是就拋錯，不開 Chrome），再走同一條拍圖。
export async function renderText(browser, snap) {
  const { html } = textPage(snap.data);
  const main = { name: path.basename(snap.path), bytes: Buffer.from(html), type: 'text/html' };
  const page = await renderPage(browser, { main, folder: null, mode: 'text' });
  return { kind: 'text', type: 'image/png', warnings: page.warnings, pages: page.pages };
}

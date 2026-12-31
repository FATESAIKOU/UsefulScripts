import { renderImage } from './image.mjs';
import { renderHtml, renderText } from './html.mjs';
import { textPage } from './page.mjs';

// 副檔名 → 種類。圖片、網頁、純文字各走自己的轉換器；回傳都有 kind、type（分塊的 MIME）、warnings、pages。
export const EXTENSIONS = new Map([
  ['.png', 'image'], ['.jpg', 'image'], ['.jpeg', 'image'], ['.webp', 'image'], ['.gif', 'image'],
  ['.html', 'html'], ['.htm', 'html'],
  ['.txt', 'text'], ['.md', 'text'], ['.markdown', 'text'],
]);

export async function render(browser, snap, extension) {
  const ext = extension.toLowerCase();
  const kind = EXTENSIONS.get(ext);
  if (kind === 'html') return renderHtml(browser, snap);
  if (kind === 'text') return renderText(browser, snap);
  if (kind === 'image') return renderImage(browser, snap.data, ext);
  throw new Error('目前只支援 PNG、JPEG、WebP、GIF、HTML 與純文字');
}

// 不開 Chrome 的預檢（DESIGN 第 8 節）：文字檔要是 UTF-8，不是就拋錯。redpen 只走這裡。
export function check(snap, extension) {
  if (EXTENSIONS.get(extension.toLowerCase()) === 'text') textPage(snap.data);
}

import { renderImage } from './image.mjs';
import { renderHtml, renderText } from './html.mjs';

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

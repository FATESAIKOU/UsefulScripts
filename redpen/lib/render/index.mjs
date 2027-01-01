import { renderImage } from './image.mjs';
import { renderHtml, renderText } from './html.mjs';
import { MAX_HTML, textPage } from './page.mjs';
import { renderPdf } from './pdf.mjs';
import { renderPptx } from './pptx.mjs';

// 副檔名 → 種類。圖片、網頁、純文字各走自己的轉換器；回傳都有 kind、type（分塊的 MIME）、warnings、pages。
export const EXTENSIONS = new Map([
  ['.png', 'image'], ['.jpg', 'image'], ['.jpeg', 'image'], ['.webp', 'image'], ['.gif', 'image'],
  ['.html', 'html'], ['.htm', 'html'],
  ['.txt', 'text'], ['.md', 'text'], ['.markdown', 'text'],
  ['.pdf', 'pdf'], ['.pptx', 'pptx'],
]);

// options：{workDir, signal}，只有 PDF、PPTX 用（工作資料夾與中止）；其他檔型不看。
export async function render(browser, snap, extension, options = {}) {
  const ext = extension.toLowerCase();
  const kind = EXTENSIONS.get(ext);
  if (kind === 'html') return renderHtml(browser, snap);
  if (kind === 'text') return renderText(browser, snap);
  if (kind === 'image') return renderImage(browser, snap.data, ext);
  if (kind === 'pdf') return renderPdf(snap, options);
  if (kind === 'pptx') return renderPptx(browser, snap, options);
  throw new Error('目前只支援 PNG、JPEG、WebP、GIF、HTML、純文字、PDF 與 PPTX');
}

// 不開 Chrome 的預檢（DESIGN 第 8 節）：文字檔要是 UTF-8、轉成的網頁不超過 70 MiB；HTML 本身不超過 70 MiB（C-159、C-160）；圖片檔本身不超過 70 MiB（C-162）。不是就拋錯。redpen 只走這裡。
export function check(snap, extension) {
  const kind = EXTENSIONS.get(extension.toLowerCase());
  if (kind === 'text' && Buffer.byteLength(textPage(snap.data).html) > MAX_HTML) throw new Error('文字檔太大（轉成網頁超過 70 MiB），請分成較小的檔');
  if (kind === 'html' && snap.data.length > MAX_HTML) throw new Error('檔案太大（上限 70 MiB），請把圖片改成同資料夾的檔案');
  if (kind === 'image' && snap.data.length > MAX_HTML) throw new Error('檔案太大（上限 70 MiB），請把圖改小');
}

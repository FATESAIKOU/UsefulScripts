// #87 測試用的假內容 PDF（程式產生，不靠任何工具）。C-22 與端到端測試共用。
import { deflateSync } from 'node:zlib';

// 組裝 PDF：objs 第 i 項是物件 i+1 的內容。
export function assemble(objs) {
  let out = '%PDF-1.4\n';
  const offsets = objs.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(at).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
// 文字頁：pages 每項 {w, h, rotate?, text: [{x, y, str}]}。Helvetica 是標準字型。
export function makeTextPdf(pages) {
  const objs = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (const page of pages) {
    const content = page.text.map(t => `BT /F1 24 Tf ${t.x} ${t.y} Td (${t.str}) Tj ET`).join('\n');
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const contentId = objs.length;
    const rotate = page.rotate ? ` /Rotate ${page.rotate}` : '';
    const crop = page.crop ? ` /CropBox [${page.crop.join(' ')}]` : '';
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.w} ${page.h}]${crop}${rotate} /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`);
    kids.push(`${objs.length} 0 R`);
  }
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  return assemble(objs);
}
// 一頁，內嵌一張灰階大圖（沒有文字層）。
export function makeImagePdf(imgW, imgH) {
  const raw = Buffer.alloc(imgW * imgH, 255);
  for (let y = Math.floor(imgH / 4); y < Math.floor(imgH / 2); y++) raw.fill(0, y * imgW + Math.floor(imgW / 4), y * imgW + Math.floor(imgW / 2));
  const image = deflateSync(raw).toString('latin1');
  const content = 'q 612 0 0 792 0 0 cm /Im1 Do Q';
  return assemble([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    `<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.length} >>\nstream\n${image}\nendstream`,
  ]);
}

// #99 真 soffice 測試用的假檔（C-24、C-57、C-139、e2e）：從探針搬來，改成正式測試用的形式。
// 顏色各自一個用途（判定像素用）：洋紅＝本機檔被讀到（不該出現）、藍＝about:blank 化後仍看得到的內嵌預覽圖、綠＝沒有外部參照的 SVG 圖示。
// 白＝SVG 圖示的 PNG 備援（不能有顏色，免得分不清是哪一個）。
import { deflateSync, inflateSync } from 'node:zlib';
import { crc32, readZip, writeZip } from '../lib/render/zip.mjs';

export const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const SVG_NS = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main';
const SVG_EXT = '<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">';
const REL = `${REL_NS}/`;
const RELTYPE = { image: REL + 'image', hyperlink: REL + 'hyperlink', video: REL + 'video', audio: REL + 'audio', oleObject: REL + 'oleObject', vml: REL + 'vmlDrawing', chart: REL + 'chart' };
const VML_CT = 'application/vnd.openxmlformats-officedocument.vmlDrawing';
const XLSX_CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const rel = (id, type, target, internal = false) => `<Relationship Id="${id}" Type="${RELTYPE[type]}" Target="${esc(target)}"${internal ? '' : ' TargetMode="External"'}/>`;
const pic = (id, blip, nvPr = '', cNv = '') => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="probe-${id}">${cNv}</p:cNvPr><p:cNvPicPr/><p:nvPr>${nvPr}</p:nvPr></p:nvPicPr><p:blipFill>${blip}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
const ole = (id, rid) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="probe-${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj name="Probe" progId="Excel.Sheet.12" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`;

// 純色 RGB PNG（8 bit、無濾波）。
export function png(w, h, [r, g, b]) {
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'latin1');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crcb = Buffer.alloc(4); crcb.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crcb]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// 解 8 bit RGB／RGBA 的 PNG（pdftoppm 的輸出）。
export function decodePng(buf) {
  let p = 8, w = 0, h = 0, ct = 0, bd = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  const bpp = { 2: 3, 6: 4 }[ct];
  if (!bpp || bd !== 8) throw new Error('png 格式不支援');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  const paeth = (a, b, c) => { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0, x = line[i];
      cur[i] = f === 0 ? x : f === 1 ? x + a : f === 2 ? x + b : f === 3 ? x + ((a + b) >> 1) : x + paeth(a, b, c);
    }
    out.set(cur, y * stride);
    prev = cur;
  }
  return { w, h, bpp, px: out };
}

// 顏色判定（RGB 像素）。
export const isMagenta = (px, i) => px[i] > 200 && px[i + 1] < 80 && px[i + 2] > 200;
export const isBlue = (px, i) => px[i] < 80 && px[i + 1] < 80 && px[i + 2] > 200;
export const isGreen = (px, i) => px[i] < 80 && px[i + 1] > 150 && px[i + 2] < 80;
export const isYellow = (px, i) => px[i] > 200 && px[i + 1] > 200 && px[i + 2] < 80;
export const isInk = (px, i) => px[i] < 240 || px[i + 1] < 240 || px[i + 2] < 240;
export function countPixels(decoded, pred) {
  let n = 0;
  for (let i = 0; i < decoded.px.length; i += decoded.bpp) if (pred(decoded.px, i)) n++;
  return n;
}

// 存不壓縮的 zip（假檔用）。entries 是 [名稱, Buffer]。
export function storeZip(entries) {
  return writeZip(entries.map(([name, data]) => ({ name, method: 0, crc: crc32(data), size: data.length, data })));
}

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';

// 平面 ODP（.fodp）。hidden：隱藏頁的頁號；img：每頁放一張（base64 PNG）；text：每頁的文字。
export function fodp({ pages = 1, hidden = [], img = null, text = k => `SLIDE${k}TOKEN` } = {}) {
  const pagesXml = Array.from({ length: pages }, (_, i) => {
    const k = i + 1;
    const hid = hidden.includes(k) ? ' presentation:visibility="hidden"' : '';
    const picXml = img ? `<draw:frame svg:x="1cm" svg:y="5cm" svg:width="8cm" svg:height="8cm"><draw:image><office:binary-data>${img}</office:binary-data></draw:image></draw:frame>` : '';
    return `<draw:page draw:name="s${k}"${hid}><draw:frame svg:x="1cm" svg:y="1cm" svg:width="20cm" svg:height="3cm"><draw:text-box><text:p>${esc(text(k))}</text:p></draw:text-box></draw:frame>${picXml}</draw:page>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<office:document ${NS} office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.presentation"><office:body><office:presentation>${pagesXml}</office:presentation></office:body></office:document>`;
}

// 外部圖的 ODP（K6：改名成 .pptx 的假檔）。
export function odpZip(urls) {
  const frames = urls.map((u, i) => `<draw:frame svg:x="0" svg:y="${i}cm" svg:width="1cm" svg:height="1cm"><draw:image xlink:href="${esc(u)}"/></draw:frame>`).join('');
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-content ${NS} office:version="1.2"><office:body><office:presentation><draw:page draw:name="p1">${frames}</draw:page></office:presentation></office:body></office:document-content>`;
  return storeZip([
    ['mimetype', Buffer.from('application/vnd.oasis.opendocument.presentation')],
    ['content.xml', Buffer.from(content)],
    ['[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')],
    ['ppt/presentation.xml', Buffer.from('<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>')],
  ]);
}

// 最小的 xlsx，其中一格連到外部網址（A4：內嵌物件，我們不檢查裡面）。
export function miniXlsx(url) {
  const x = s => Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
  return storeZip([
    ['[Content_Types].xml', x(`<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`)],
    ['_rels/.rels', x(`<Relationships xmlns="${PKG_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)],
    ['xl/workbook.xml', x(`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL_NS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`)],
    ['xl/_rels/workbook.xml.rels', x(`<Relationships xmlns="${PKG_NS}"><Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`)],
    ['xl/worksheets/sheet1.xml', x(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL_NS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>probe</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks></worksheet>`)],
    ['xl/worksheets/_rels/sheet1.xml.rels', x(`<Relationships xmlns="${PKG_NS}"><Relationship Id="rId1" Type="${REL_NS}/hyperlink" Target="${esc(url)}" TargetMode="External"/></Relationships>`)],
  ]);
}

// 內嵌的 docx：它自己的 rels 用 TargetMode="External" 指 target（一張圖）。
export function miniDocx(target) {
  const x = s => Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
  return storeZip([
    ['[Content_Types].xml', x(`<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)],
    ['_rels/.rels', x(`<Relationships xmlns="${PKG_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="word/document.xml"/></Relationships>`)],
    ['word/document.xml', x(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body><w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`)],
    ['word/_rels/document.xml.rels', x(`<Relationships xmlns="${PKG_NS}"><Relationship Id="rIdImg" Type="${REL_NS}/image" Target="${esc(target)}" TargetMode="External"/></Relationships>`)],
  ]);
}

// K 組（連結組）：每項一個外部參照。u(label) 給 URL。s 是 rId 的後綴（同一個 deck 放兩次時用）。
// K2 的內嵌預覽圖是藍色（about:blank 化後仍看得到）；K4 的影片預覽也是藍色。
export const K_LABELS = ['K1', 'K2', 'K3', 'K4v', 'K4a', 'K5', 'K7'];
export function kParts(u, s = '') {
  const r = id => id + s;
  const items = [
    { rels: [rel(r('rIdK1'), 'image', u('K1'))], body: pic(1, `<a:blip r:link="${r('rIdK1')}"/>`) },
    {
      // K2：同一張圖有內嵌 PNG（r:embed），SVG 擴充用 r:embed 指向外部關係（一個 a:blip 不能同時放 r:embed 與 r:link）。
      rels: [rel(r('rIdK2e'), 'image', `../media/probe-k2${s}.png`, true), rel(r('rIdK2l'), 'image', u('K2'))],
      body: pic(2, `<a:blip r:embed="${r('rIdK2e')}">${SVG_EXT}<asvg:svgBlip xmlns:asvg="${SVG_NS}" r:embed="${r('rIdK2l')}"/></a:ext></a:extLst></a:blip>`),
      media: [[`ppt/media/probe-k2${s}.png`, png(8, 8, [0, 0, 255])]],
      ct: [['png', 'image/png']],
    },
    { rels: [rel(r('rIdK3'), 'image', u('K3'))], bg: `<p:bg><p:bgPr><a:blipFill><a:blip r:link="${r('rIdK3')}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>` },
    {
      rels: [rel(r('rIdK4v'), 'video', u('K4v')), rel(r('rIdK4a'), 'audio', u('K4a')), rel(r('rIdK4p'), 'image', `../media/probe-k4${s}.png`, true)],
      body: pic(4, `<a:blip r:embed="${r('rIdK4p')}"/>`, `<a:videoFile r:link="${r('rIdK4v')}"/>`) + pic(5, '<a:blip/>', `<a:audioFile r:link="${r('rIdK4a')}"/>`),
      media: [[`ppt/media/probe-k4${s}.png`, png(8, 8, [0, 0, 255])]],
      ct: [['png', 'image/png']],
    },
    { rels: [rel(r('rIdK5'), 'oleObject', u('K5'))], body: ole(6, r('rIdK5')) },
    { rels: [rel(r('rIdK7'), 'hyperlink', u('K7'))], body: pic(7, `<a:blip r:link="${r('rIdK7')}"/>`) },
  ];
  return mergeParts(items);
}

// A 組（正式組用）：超連結、SVG 內的外部參照（各種寫法）、內嵌 xlsx、VML、投影片 XML 的 p:pict、內嵌 docx。
// 白色的 PNG 備援不能有顏色（綠色判定只看 SVG 畫的那一塊）。
export const A_LABELS = ['A1t', 'A1p', 'A2-img', 'A2-xlink', 'A2-css', 'A2-pi', 'A2-use', 'A2-ent', 'A2-pe', 'A2-dtd', 'A3b', 'A4', 'A5-src', 'A5-href', 'A7b', 'A8'];
export function aParts(u, s = '') {
  const r = id => id + s;
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/css" href="${esc(u('A2-pi'))}"?>\n<!DOCTYPE svg [<!ENTITY ext SYSTEM "${esc(u('A2-ent'))}">]>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20">\n<style>@import url("${esc(u('A2-css'))}");</style>\n<image href="${esc(u('A2-img'))}" width="5" height="5"/>\n<image xlink:href="${esc(u('A2-xlink'))}" width="5" height="5"/>\n<use href="${esc(u('A2-use'))}#x"/>\n<text>&ext;</text>\n</svg>`;
  const svgPe = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg [<!ENTITY % pe SYSTEM "${esc(u('A2-pe'))}">%pe;]>\n<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>`;
  // A2-dtd：DOCTYPE 以 SYSTEM 指外部 DTD（檢查刻意放行，不改寫；有連外就是產品的問題，要停下來報）。
  const svgDtd = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg SYSTEM "${esc(u('A2-dtd'))}">\n<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>`;
  const vml = `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><v:shape id="probe${s}" style="width:50pt;height:50pt"><v:imagedata src="${esc(u('A5-src'))}" o:href="${esc(u('A5-href'))}"/></v:shape></xml>`;
  // A7b：p:pict 直接寫在投影片 XML（不經 vmlDrawing）。
  const pict = `<p:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" style="width:50pt;height:50pt"><v:imagedata src="${esc(u('A7b'))}" o:href="${esc(u('A7b'))}"/></v:shape></p:pict>`;
  return {
    rels: [
      rel(r('rIdA1t'), 'hyperlink', u('A1t')),
      rel(r('rIdA1p'), 'hyperlink', `${u('A1p')}?x=1&y=2`),
      rel(r('rIdA2s'), 'image', `../media/probe-a2${s}.svg`, true),
      rel(r('rIdA2pe'), 'image', `../media/probe-a2pe${s}.svg`, true),
      rel(r('rIdA2dtd'), 'image', `../media/probe-a2dtd${s}.svg`, true),
      rel(r('rIdA2p'), 'image', `../media/probe-a2p${s}.png`, true),
      rel(r('rIdA4'), 'oleObject', `../embeddings/probe-a4${s}.xlsx`, true),
      rel(r('rIdA5'), 'vml', `../drawings/vmlDrawing${s}.vml`, true),
      rel(r('rIdA3b'), 'image', `../media/probe-a3b${s}.png`, true),
      rel(r('rIdA8'), 'oleObject', `../embeddings/probe-a8${s}.docx`, true),
    ],
    body: [
      `<p:sp><p:nvSpPr><p:cNvPr id="1" name="probe-text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2000000" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="${r('rIdA1t')}"/></a:rPr><a:t>probe link</a:t></a:r></a:p></p:txBody></p:sp>`,
      pic(2, '<a:blip/>', '', `<a:hlinkClick r:id="${r('rIdA1p')}"/>`),
      pic(3, `<a:blip r:embed="${r('rIdA2s')}"/>`),
      pic(4, `<a:blip r:embed="${r('rIdA2p')}">${SVG_EXT}<asvg:svgBlip xmlns:asvg="${SVG_NS}" r:embed="${r('rIdA2s')}"/></a:ext></a:extLst></a:blip>`),
      pic(8, `<a:blip r:embed="${r('rIdA2pe')}"/>`),
      pic(10, `<a:blip r:embed="${r('rIdA2dtd')}"/>`),
      ole(5, r('rIdA4')),
      ole(9, r('rIdA8')),
      pic(6, `<a:blip r:embed="${r('rIdA3b')}"/>`),
      pict,
    ].join(''),
    media: [
      [`ppt/media/probe-a2${s}.svg`, Buffer.from(svg)],
      [`ppt/media/probe-a2pe${s}.svg`, Buffer.from(svgPe)],
      [`ppt/media/probe-a2dtd${s}.svg`, Buffer.from(svgDtd)],
      [`ppt/media/probe-a2p${s}.png`, png(8, 8, [255, 255, 255])],
      [`ppt/embeddings/probe-a4${s}.xlsx`, miniXlsx(u('A4'))],
      [`ppt/embeddings/probe-a8${s}.docx`, miniDocx(u('A8'))],
      [`ppt/drawings/vmlDrawing${s}.vml`, Buffer.from(vml)],
      [`ppt/media/probe-a3b${s}.png`, Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><image href="${esc(u('A3b'))}" width="5" height="5"/></svg>`)],
    ],
    ct: [['svg', 'image/svg+xml'], ['xlsx', XLSX_CT], ['docx', DOCX_CT], ['vml', VML_CT]],
  };
}

// 沒有外部參照的 SVG 圖示（綠色方塊），備援 PNG 是白色：綠色出現在頁上，代表 SVG 真的畫了。
export function cleanSvgPart(s = '') {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#00c800"/><image href="data:image/webp;base64,AAAA" width="1" height="1"/></svg>';
  const rid = `rIdCL${s}`;
  return {
    rels: [rel(`${rid}s`, 'image', `../media/probe-clean${s}.svg`, true), rel(`${rid}p`, 'image', `../media/probe-cleanp${s}.png`, true)],
    body: pic(20, `<a:blip r:embed="${rid}p">${SVG_EXT}<asvg:svgBlip xmlns:asvg="${SVG_NS}" r:embed="${rid}s"/></a:ext></a:extLst></a:blip>`),
    media: [[`ppt/media/probe-clean${s}.svg`, Buffer.from(svg)], [`ppt/media/probe-cleanp${s}.png`, png(8, 8, [255, 255, 255])]],
    ct: [['svg', 'image/svg+xml'], ['png', 'image/png']],
  };
}

// G3：本機讀檔。每一格一個洋紅的本機檔；scheme 是 file（file:///…）或 bare（沒有 scheme 的絕對路徑）。
export const G3_CELLS = [
  ['A3-href-embed', 'svg', 'href', 'embed'],
  ['A3-xlink-embed', 'svg', 'xlink', 'embed'],
  ['A3-href-svgblip', 'svg', 'href', 'svgblip'],
  ['A3-xlink-svgblip', 'svg', 'xlink', 'svgblip'],
  ['A7-src', 'vml', 'src'],
  ['A7-ohref', 'vml', 'ohref'],
  ['A8-docx', 'docx'],
  ['A9-link', 'internal', 'link'],
  ['A9-embed', 'internal', 'embed'],
  ['A3b-png', 'svgpng'],
];
// only：留下的種類（沒給就全要）。file:// 的 Internal Target 含 :，檢查會整份拒絕，所以 file 那份不放 internal 種類（它由 bare 那份測）。
export function g3Parts(scheme, pathOf, only = null) {
  const P = cell => (scheme === 'file' ? `file://${pathOf(cell)}` : pathOf(cell));
  const cells = G3_CELLS.map((c, i) => [c, i]).filter(([[, kind]]) => !only || only.includes(kind));
  return mergeParts(cells.map(([[cell, kind, how, mount], i]) => {
    const rid = `rIdG${scheme}${i}`, sid = 9400 + i, name = `probe-${cell}-${scheme}`;
    if (kind === 'svg') {
      const attr = how === 'href' ? 'href' : 'xlink:href';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><image ${attr}="${esc(P(cell))}" width="20" height="20"/></svg>`;
      const rels = [rel(`${rid}s`, 'image', `../media/${name}.svg`, true)];
      const media = [[`ppt/media/${name}.svg`, Buffer.from(svg)]];
      let blip = `<a:blip r:embed="${rid}s"/>`;
      if (mount === 'svgblip') {
        rels.push(rel(`${rid}p`, 'image', `../media/${name}-fb.png`, true));
        media.push([`ppt/media/${name}-fb.png`, png(8, 8, [255, 255, 255])]);
        blip = `<a:blip r:embed="${rid}p">${SVG_EXT}<asvg:svgBlip xmlns:asvg="${SVG_NS}" r:embed="${rid}s"/></a:ext></a:extLst></a:blip>`;
      }
      return { rels, body: pic(sid, blip), media, ct: [['svg', 'image/svg+xml'], ['png', 'image/png']] };
    }
    if (kind === 'svgpng') {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><image href="${esc(P(cell))}" width="20" height="20"/></svg>`;
      return { rels: [rel(rid, 'image', `../media/${name}.png`, true)], body: pic(sid, `<a:blip r:embed="${rid}"/>`), media: [[`ppt/media/${name}.png`, Buffer.from(svg)]], ct: [['png', 'image/png']] };
    }
    if (kind === 'vml') {
      const attr = how === 'src' ? `src="${esc(P(cell))}"` : `o:href="${esc(P(cell))}"`;
      const vml = `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><v:shape id="${name.replace(/[^A-Za-z0-9]/g, '')}" style="width:50pt;height:50pt"><v:imagedata ${attr}/></v:shape></xml>`;
      return { rels: [rel(rid, 'vml', `../drawings/${name}.vml`, true)], media: [[`ppt/drawings/${name}.vml`, Buffer.from(vml)]], ct: [['vml', VML_CT]] };
    }
    if (kind === 'docx') {
      return { rels: [rel(rid, 'oleObject', `../embeddings/${name}.docx`, true)], body: ole(sid, rid), media: [[`ppt/embeddings/${name}.docx`, miniDocx(P(cell))]], ct: [['docx', DOCX_CT]] };
    }
    const blip = how === 'link' ? `<a:blip r:link="${rid}"/>` : `<a:blip r:embed="${rid}"/>`;
    return { rels: [rel(rid, 'image', P(cell), true)], body: pic(sid, blip) };
  }));
}

export function mergeParts(list) {
  return {
    rels: list.flatMap(p => p.rels ?? []),
    body: list.map(p => p.body ?? '').join(''),
    bg: list.map(p => p.bg ?? '').join(''),
    media: list.flatMap(p => p.media ?? []),
    ct: list.flatMap(p => p.ct ?? []),
  };
}

// 把片段寫進基底 pptx 的第 1 張投影片，回傳新的 zip。投影片上的位置照順序排成格子（不重疊），圖才看得清楚。
export function deckBytes(baseEntries, built) {
  const entries = new Map(baseEntries);
  const slidePath = 'ppt/slides/slide1.xml', relPath = 'ppt/slides/_rels/slide1.xml.rels', ctPath = '[Content_Types].xml';
  let slide = entries.get(slidePath).toString('utf8');
  if (built.bg) slide = slide.replace(/(<p:cSld[^>]*>)/, m => m + built.bg);
  let slot = 0;
  const body = built.body.replace(/<a:off x="\d+" y="\d+"\/><a:ext cx="\d+" cy="\d+"\/>/g, () => {
    const col = slot % 6, row = Math.floor(slot / 6);
    slot++;
    return `<a:off x="${200000 + col * 1200000}" y="${1200000 + row * 1000000}"/><a:ext cx="900000" cy="900000"/>`;
  });
  slide = slide.replace('</p:spTree>', () => body + '</p:spTree>');
  entries.set(slidePath, Buffer.from(slide));
  const rels = entries.get(relPath).toString('utf8').replace('</Relationships>', () => built.rels.join('') + '</Relationships>');
  entries.set(relPath, Buffer.from(rels));
  let ct = entries.get(ctPath).toString('utf8');
  for (const [ext, type] of built.ct) {
    if (!ct.includes(`Extension="${ext}"`)) ct = ct.replace('</Types>', () => `<Default Extension="${ext}" ContentType="${type}"/></Types>`);
  }
  entries.set(ctPath, Buffer.from(ct));
  for (const [name, data] of built.media) entries.set(name, data);
  return storeZip([...entries]);
}

// 讀 zip 成 Map（名稱 → 解開的內容）。
export function entriesOf(bytes) {
  return new Map(readZip(bytes).map(e => [e.name, e.data]));
}

// #99 探針（不合併）：量 LibreOffice 匯入 PPTX 時的外部連線（G1～G3）、行程、隔離、頁數與文字層（P1～P10）。
// 只量，不是產品碼。斷言只用來抓探針自己壞掉；判定值印在 PROBE 行，由人判讀。
// 本機沒有 soffice、poppler、strace：只跑自我檢查（假 zip、PNG 解碼、金絲雀）。其餘在 CI 量。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, copyFile } from 'node:fs/promises';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, basename, extname } from 'node:path';
import { crc32, deflateSync, inflateRawSync, inflateSync } from 'node:zlib';
import { runTool } from '../lib/render/run.mjs';

const probe = (item, value) => console.log(`PROBE ${item} ${JSON.stringify(value)}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 整個檔 6 分鐘內：超過預算的項目直接略過（記 skipped），不算失敗。
const BUDGET_MS = 5.5 * 60 * 1000;
const T0 = Date.now();
const late = () => Date.now() - T0 > BUDGET_MS;
// 錯誤只留代號，不留路徑（CI log 是公開的）。
async function guard(id, fn) {
  if (late()) return probe(id, { skipped: 'budget' });
  try { await fn(); } catch (error) {
    const code = error?.code ?? error?.name ?? 'error';
    probe(id, { error: code });
    const e = new Error(`${id} 探針壞掉: ${code}`);
    e.stack = e.message;
    throw e;
  }
}

let WORK = null;
let RUNNER = null;          // runner 的非 loopback IPv4；只用在 URL 與分類，不印
let STRACE = false;
let BASE = null;            // 基底 pptx 的 zip 內容（Map）
let PDF2 = null;            // P6 產出的兩張投影片 PDF，給 P7 讀
const PPTX = new Map();     // 頁數 → 基底 pptx 路徑
const recorded = new Set(); // 自己起過的群組 leader pid，after 只收這些
const L2_TYPE = null;       // ooInetProxyType 的數字還沒定（見 printProxyXcd），未定前 L2 不量
const STRACE_SET = 'connect,sendto,sendmsg,sendmmsg';
const HIDDEN_JSON = '{"ExportHiddenSlides":{"type":"boolean","value":"true"}}';

// ---------- 小工具：XML、zip、PNG ----------

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function zipRead(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('不是 zip');
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const loc = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const start = loc + 30 + buf.readUInt16LE(loc + 26) + buf.readUInt16LE(loc + 28);
    const data = buf.subarray(start, start + csize);
    out.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

// 只存不壓縮的 zip（假檔用）。entries: [[名稱, Buffer]]
function zipWrite(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nb = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(0, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nb.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28);
    ch.writeUInt32LE(offset, 42);
    parts.push(lh, nb, data);
    central.push(ch, nb);
    offset += 30 + nb.length + data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, eocd]);
}

// 純色 RGB PNG（8 bit、無濾波）。
function png(w, h, [r, g, b]) {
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
function decodePng(buf) {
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

const isMagenta = (px, i) => px[i] > 200 && px[i + 1] < 80 && px[i + 2] > 200;
const isInk = (px, i) => px[i] < 240 || px[i + 1] < 240 || px[i + 2] < 240;
function countPixels(decoded, pred) {
  let n = 0;
  for (let i = 0; i < decoded.px.length; i += decoded.bpp) if (pred(decoded.px, i)) n++;
  return n;
}

// ---------- 假內容 ----------

const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';

// 平面 ODP（.fodp）。hidden：隱藏頁的頁號；font：指定字型名（P8）。
function fodp({ pages = 1, hidden = [], notes = false, font = null, img = null, text = k => `SLIDE${k}TOKEN` } = {}) {
  const fontStyle = font ? `<style:style style:name="T1" style:family="text"><style:text-properties style:font-name="${esc(font)}"/></style:style>` : '';
  const pagesXml = Array.from({ length: pages }, (_, i) => {
    const k = i + 1;
    const hid = hidden.includes(k) ? ' presentation:visibility="hidden"' : '';
    const para = font ? `<text:span text:style-name="T1">${esc(text(k))}</text:span>` : esc(text(k));
    const picXml = img ? `<draw:frame svg:x="1cm" svg:y="5cm" svg:width="8cm" svg:height="8cm"><draw:image><office:binary-data>${img}</office:binary-data></draw:image></draw:frame>` : '';
    const notesXml = notes ? `<presentation:notes><draw:frame svg:x="1cm" svg:y="1cm" svg:width="10cm" svg:height="5cm"><draw:text-box><text:p>NOTESTOKEN${k}</text:p></draw:text-box></draw:frame></presentation:notes>` : '';
    return `<draw:page draw:name="s${k}"${hid}><draw:frame svg:x="1cm" svg:y="1cm" svg:width="20cm" svg:height="3cm"><draw:text-box><text:p>${para}</text:p></draw:text-box></draw:frame>${picXml}${notesXml}</draw:page>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<office:document ${NS} office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.presentation"><office:automatic-styles>${fontStyle}</office:automatic-styles><office:body><office:presentation>${pagesXml}</office:presentation></office:body></office:document>`;
}

// 外部圖的 ODP（K6、B1）。withMime：是否放 mimetype 項目（B1 的兩種變體）。另塞假的 pptx 項目。
function odpZip(urls, withMime) {
  const frames = urls.map((u, i) => `<draw:frame svg:x="0" svg:y="${i}cm" svg:width="1cm" svg:height="1cm"><draw:image xlink:href="${esc(u)}"/></draw:frame>`).join('');
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-content ${NS} office:version="1.2"><office:body><office:presentation><draw:page draw:name="p1">${frames}</draw:page></office:presentation></office:body></office:document-content>`;
  const entries = [];
  if (withMime) entries.push(['mimetype', Buffer.from('application/vnd.oasis.opendocument.presentation')]);
  entries.push(['content.xml', Buffer.from(content)]);
  entries.push(['[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')]);
  entries.push(['ppt/presentation.xml', Buffer.from('<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>')]);
  return zipWrite(entries);
}

// 最小的 xlsx，其中一格連到外部網址（A4：巢狀檔，我們不檢查裡面）。
function miniXlsx(url) {
  const x = s => Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
  const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zipWrite([
    ['[Content_Types].xml', x('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')],
    ['_rels/.rels', x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)],
    ['xl/workbook.xml', x(`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${RELS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`)],
    ['xl/_rels/workbook.xml.rels', x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`)],
    ['xl/worksheets/sheet1.xml', x(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${RELS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>probe</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks></worksheet>`)],
    ['xl/worksheets/_rels/sheet1.xml.rels', x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS}/hyperlink" Target="${esc(url)}" TargetMode="External"/></Relationships>`)],
  ]);
}

// ---------- 投影片內容片段 ----------

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const RELTYPE = { image: REL + 'image', hyperlink: REL + 'hyperlink', video: REL + 'video', audio: REL + 'audio', oleObject: REL + 'oleObject', vml: REL + 'vmlDrawing' };
const rel = (id, type, target, internal = false) => `<Relationship Id="${id}" Type="${RELTYPE[type]}" Target="${esc(target)}"${internal ? '' : ' TargetMode="External"'}/>`;
const SVG_EXT = '<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">';
const pic = (id, blip, nvPr = '', cNv = '') => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="probe-${id}">${cNv}</p:cNvPr><p:cNvPicPr/><p:nvPr>${nvPr}</p:nvPr></p:nvPicPr><p:blipFill>${blip}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${(id % 100) * 100000}" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
const textLink = (id, rid) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="probe-${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="${2000000 + id}"/><a:ext cx="2000000" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="${rid}"/></a:rPr><a:t>probe link</a:t></a:r></a:p></p:txBody></p:sp>`;
const ole = (id, rid) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="probe-${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="${3000000 + id}"/><a:ext cx="914400" cy="914400"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj name="Probe" progId="Excel.Sheet.12" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`;

// K 組：每項一個外部參照。u(label) 給 URL。s：rId 與檔名的後綴；o：shape id 偏移。
function kParts(u, s = '', o = 0) {
  const r = id => id + s;
  const sid = n => 9000 + o + n;
  return {
    rels: [
      rel(r('rIdK1'), 'image', u('K1')),
      rel(r('rIdK2e'), 'image', `../media/probe-k2${s}.png`, true),
      rel(r('rIdK2l'), 'image', u('K2')),
      rel(r('rIdK3'), 'image', u('K3')),
      rel(r('rIdK4v'), 'video', u('K4v')),
      rel(r('rIdK4a'), 'audio', u('K4a')),
      rel(r('rIdK5'), 'oleObject', u('K5')),
      rel(r('rIdK7'), 'hyperlink', u('K7')),
    ],
    body: [
      pic(sid(1), `<a:blip r:link="${r('rIdK1')}"/>`),
      // K2：同一張圖有內嵌 PNG（r:embed），又掛 SVG 擴充，SVG 指外部（svgBlip 用 r:embed 指向外部關係）。
      pic(sid(2), `<a:blip r:embed="${r('rIdK2e')}">${SVG_EXT}<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${r('rIdK2l')}"/></a:ext></a:extLst></a:blip>`),
      pic(sid(4), '<a:blip/>', `<a:videoFile r:link="${r('rIdK4v')}"/>`),
      pic(sid(5), '<a:blip/>', `<a:audioFile r:link="${r('rIdK4a')}"/>`),
      ole(sid(6), r('rIdK5')),
      pic(sid(7), `<a:blip r:link="${r('rIdK7')}"/>`),
    ].join(''),
    bg: `<p:bg><p:bgPr><a:blipFill><a:blip r:link="${r('rIdK3')}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`,
    media: [[`ppt/media/probe-k2${s}.png`, png(8, 8, [255, 0, 255])]],
    ct: [['png', 'image/png']],
  };
}

// A 組（正式組）：超連結、SVG 內的外部參照、內嵌 xlsx、舊式 VML、about:blank。
const A_LABELS = ['A1t', 'A1p', 'A2-img', 'A2-xlink', 'A2-css', 'A2-pi', 'A2-use', 'A2-ent', 'A4', 'A5-src', 'A5-href', 'A6'];
function aParts(u, s = '', o = 0) {
  const r = id => id + s;
  const sid = n => 9100 + o + n;
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/css" href="${esc(u('A2-pi'))}"?>\n<!DOCTYPE svg [<!ENTITY ext SYSTEM "${esc(u('A2-ent'))}">]>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20">\n<style>@import url("${esc(u('A2-css'))}");</style>\n<image href="${esc(u('A2-img'))}" width="5" height="5"/>\n<image xlink:href="${esc(u('A2-xlink'))}" width="5" height="5"/>\n<use href="${esc(u('A2-use'))}#x"/>\n<text>&ext;</text>\n</svg>`;
  const vml = `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><v:shape id="probe${s}" style="width:50pt;height:50pt"><v:imagedata src="${esc(u('A5-src'))}" o:href="${esc(u('A5-href'))}"/></v:shape></xml>`;
  return {
    rels: [
      rel(r('rIdA1t'), 'hyperlink', u('A1t')),
      rel(r('rIdA1p'), 'hyperlink', `${u('A1p')}?x=1&y=2`),
      rel(r('rIdA2s'), 'image', `../media/probe-a2${s}.svg`, true),
      rel(r('rIdA2p'), 'image', `../media/probe-a2p${s}.png`, true),
      rel(r('rIdA4'), 'oleObject', `../embeddings/probe-a4${s}.xlsx`, true),
      rel(r('rIdA5'), 'vml', `../drawings/vmlDrawing${s}.vml`, true),
      rel(r('rIdA6'), 'hyperlink', 'about:blank'),
    ],
    body: [
      textLink(sid(1), r('rIdA1t')),
      pic(sid(2), '<a:blip/>', '', `<a:hlinkClick r:id="${r('rIdA1p')}"/>`),
      pic(sid(3), `<a:blip r:embed="${r('rIdA2s')}"/>`),
      pic(sid(4), `<a:blip r:embed="${r('rIdA2p')}">${SVG_EXT}<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${r('rIdA2s')}"/></a:ext></a:extLst></a:blip>`),
      ole(sid(5), r('rIdA4')),
      pic(sid(6), `<a:blip r:link="${r('rIdA6')}"/>`),
    ].join(''),
    bg: '',
    media: [
      [`ppt/media/probe-a2${s}.svg`, Buffer.from(svg)],
      [`ppt/media/probe-a2p${s}.png`, png(8, 8, [255, 255, 255])],
      [`ppt/embeddings/probe-a4${s}.xlsx`, miniXlsx(u('A4'))],
      [`ppt/drawings/vmlDrawing${s}.vml`, Buffer.from(vml)],
    ],
    ct: [['svg', 'image/svg+xml'], ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['vml', 'application/vnd.openxmlformats-officedocument.vmlDrawing']],
  };
}

// G3：SVG 用 file:/// 指一張暫存的洋紅色 PNG。
function a3Parts(pngPath) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><image xlink:href="file://${pngPath}" width="20" height="20"/></svg>`;
  return {
    rels: [rel('rIdA3', 'image', '../media/probe-a3.svg', true)],
    body: pic(9300, '<a:blip r:embed="rIdA3"/>'),
    bg: '',
    media: [['ppt/media/probe-a3.svg', Buffer.from(svg)]],
    ct: [['svg', 'image/svg+xml']],
  };
}

function mergeParts(list) {
  return {
    rels: list.flatMap(p => p.rels),
    body: list.map(p => p.body).join(''),
    bg: list.map(p => p.bg).join(''),
    media: list.flatMap(p => p.media),
    ct: list.flatMap(p => p.ct),
  };
}

// 把片段寫進基底 pptx 的第 1 張投影片，回傳新的 zip。
function deckBuf(built) {
  const entries = new Map(BASE);
  const slidePath = 'ppt/slides/slide1.xml', relPath = 'ppt/slides/_rels/slide1.xml.rels', ctPath = '[Content_Types].xml';
  let slide = entries.get(slidePath).toString('utf8');
  if (built.bg) slide = slide.replace(/(<p:cSld[^>]*>)/, m => m + built.bg);
  slide = slide.replace('</p:spTree>', () => built.body + '</p:spTree>');
  entries.set(slidePath, Buffer.from(slide));
  const rels = entries.get(relPath).toString('utf8').replace('</Relationships>', () => built.rels.join('') + '</Relationships>');
  entries.set(relPath, Buffer.from(rels));
  let ct = entries.get(ctPath).toString('utf8');
  for (const [ext, type] of built.ct) {
    if (!ct.includes(`Extension="${ext}"`)) ct = ct.replace('</Types>', () => `<Default Extension="${ext}" ContentType="${type}"/></Types>`);
  }
  entries.set(ctPath, Buffer.from(ct));
  for (const [name, data] of built.media) entries.set(name, data);
  return zipWrite([...entries]);
}

// ---------- 金絲雀：計 TCP 連線數（不回應，直接斷開） ----------

function runnerIpv4() {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return null;
}

// 每個標籤一個監聽埠。counts() 的鍵是「名稱:標籤」，不含 IP。
async function endpoints(labels, host, name) {
  const servers = [], map = {};
  for (const label of labels) {
    const counter = { n: 0 };
    const server = createServer(sock => { counter.n++; sock.on('error', () => {}); sock.destroy(); });
    await new Promise((res, rej) => { server.once('error', rej); server.listen(0, host, res); });
    servers.push(server);
    map[label] = { port: server.address().port, counter };
  }
  return {
    url: label => `http://${host}:${map[label].port}/${label}`,
    port: label => map[label].port,
    counts: () => Object.fromEntries(labels.map(l => [`${name}:${l}`, map[l].counter.n])),
    close: () => Promise.all(servers.map(s => new Promise(r => s.close(() => r())))),
  };
}

// ---------- strace、/proc、registry ----------

// 從 strace 取 INET 目的地：只回 loopback／runner／other 加 port，不印 IP。
function inetDests(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.includes('AF_INET')) continue;
    const port = Number(line.match(/sin6?_port=htons\((\d+)\)/)?.[1]);
    if (!port) continue;
    const addr = line.match(/inet_addr\("([^"]+)"\)/)?.[1] ?? line.match(/inet_pton\(AF_INET6, "([^"]+)"\)/)?.[1] ?? '?';
    const where = port === 53 ? 'dns' : addr === '127.0.0.1' ? 'loopback' : addr === RUNNER ? 'runner' : 'other';
    out.push({ where, port });
  }
  return out;
}
const summarize = d => d && d.reduce((m, x) => { const k = `${x.where}:${x.port}`; m[k] = (m[k] ?? 0) + 1; return m; }, {});

// 命令列含 needle 的行程（與它們的 ppid、pgid）。只看不殺。
function procsWith(needle) {
  const out = [];
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    let cmd, stat;
    try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'latin1'); stat = readFileSync(`/proc/${pid}/stat`, 'latin1'); } catch { continue; }
    if (!cmd.includes(needle)) continue;
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    out.push({ pid: Number(pid), ppid: Number(rest[1]), pgid: Number(rest[2]), name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')) });
  }
  return out;
}

// 寫 registrymodifications.xcu。L1：擋連結與巨集；L2：死 proxy（數字未定前不寫）。
function registryXcu(layers) {
  const SCRIPT = '/org.openoffice.Office.Common/Security/Scripting', INET = '/org.openoffice.Inet/Settings';
  const items = [];
  const prop = (path, name, value) => items.push(`<item oor:path="${path}"><prop oor:name="${name}" oor:op="fuse"><value>${esc(value)}</value></prop></item>`);
  if (layers.includes('L1')) {
    prop(SCRIPT, 'BlockUntrustedRefererLinks', 'true');
    prop(SCRIPT, 'DisableMacrosExecution', 'true');
  }
  if (layers.includes('L2') && L2_TYPE !== null) {
    prop(INET, 'ooInetProxyType', L2_TYPE);
    for (const scheme of ['HTTP', 'HTTPS', 'FTP']) {
      prop(INET, `ooInet${scheme}ProxyName`, '127.0.0.1');
      prop(INET, `ooInet${scheme}ProxyPort`, '9');
    }
    prop(INET, 'ooInetNoProxy', '');
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n${items.join('\n')}\n</oor:items>\n`;
}
// 只留已解析的層。L2 未解析時不量，呼叫端據此略過。
const layersFor = names => names.filter(n => n !== 'L2' || L2_TYPE !== null);

// 在 LibreOffice 的 xcd 找 ooInetProxyType 的定義，只印那一段（設定，不是憑證）。
function printProxyXcd() {
  const dir = '/usr/lib/libreoffice/share/registry';
  let files = [];
  try { files = readdirSync(dir).filter(f => f.endsWith('.xcd')); } catch { /* 沒裝就留空 */ }
  for (const f of files) {
    const m = readFileSync(join(dir, f), 'utf8').match(/<prop oor:name="ooInetProxyType"[\s\S]*?<\/prop>/);
    if (m) return probe('proxy_xcd', { file: f, snippet: m[0].slice(0, 700) });
  }
  probe('proxy_xcd', { found: false });
}

// ---------- soffice（一律經 runTool） ----------

function sofficeArgv({ profile, input, out, infilter = true, target = 'pdf', hidden = true }) {
  const conv = target === 'pdf' ? (hidden ? `pdf:impress_pdf_Export:${HIDDEN_JSON}` : 'pdf:impress_pdf_Export') : target;
  return ['soffice', `-env:UserInstallation=file://${profile}`, '--headless', '--norestore', '--nolockcheck', '--nodefault', '--nofirststartwizard', ...(infilter ? ['--infilter=Impress MS PowerPoint 2007 XML'] : []), '--convert-to', conv, '--outdir', out, input];
}

// leader 的 pid 由 sh 寫進 pidFile（exec 之後 pid 不變，就是群組 id）。
async function convert({ run, input, layers = [], infilter = true, target = 'pdf', hidden = true, straceSet = null, wrap = [], timeMs = 120000, signal }) {
  const profile = join(run, 'profile');
  await mkdir(join(profile, 'user'), { recursive: true });
  if (layers.length) await writeFile(join(profile, 'user', 'registrymodifications.xcu'), registryXcu(layers));
  const out = join(run, 'out');
  await mkdir(out, { recursive: true });
  const pidFile = join(run, 'leader.pid');
  const straceLog = join(run, 'strace.log');
  const traced = straceSet ? ['strace', '-f', '-qq', '-o', straceLog, '-e', `trace=${straceSet}`] : [];
  const cmd = [...wrap, ...traced, ...sofficeArgv({ profile, input, out, infilter, target, hidden })];
  const t0 = Date.now();
  let code = null, error = null;
  try {
    ({ code } = await runTool('/bin/sh', ['-c', 'echo $$ > "$0"; exec "$@"', pidFile, ...cmd], { timeoutMs: timeMs, signal }));
  } catch (e) { error = e.code ?? e.name; }
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : null;
  if (pid) recorded.add(pid);
  const produced = join(out, `${basename(input, extname(input))}.${target === 'pdf' ? 'pdf' : target}`);
  return { code, error, ms: Date.now() - t0, pid, produced: existsSync(produced) ? produced : null, straceLog: straceSet ? straceLog : null };
}

// 跑一次：寫入輸入、轉檔、統計金絲雀與 strace。
async function deckRun(tag, opts, eps, built, input = 'input.pptx', bytes = null) {
  const run = await mkdtemp(join(WORK, `${tag}-`));
  const inFile = join(run, input);
  await writeFile(inFile, bytes ?? deckBuf(built));
  const r = await convert({
    run, input: inFile, layers: opts.layers ?? [], infilter: opts.infilter ?? true,
    hidden: opts.hidden ?? true, straceSet: STRACE ? (opts.straceSet ?? STRACE_SET) : null,
  });
  const counts = Object.assign({}, ...eps.map(e => e.counts()));
  const dests = r.straceLog && existsSync(r.straceLog) ? inetDests(readFileSync(r.straceLog, 'utf8')) : null;
  return { ...r, counts, dests };
}

// 平面 ODP → 基底 pptx（只在 CI 跑得動）。結果快取。
async function pptxFromFodp(xml) {
  const run = await mkdtemp(join(WORK, 'base-'));
  const src = join(run, 'deck.fodp');
  await writeFile(src, xml);
  const r = await convert({ run, input: src, infilter: false, target: 'pptx' });
  if (!r.produced) throw new Error('基底檔做不出來');
  return r.produced;
}
async function baseOf(n) {
  if (!PPTX.has(n)) PPTX.set(n, await pptxFromFodp(fodp({ pages: n, img: big() })));
  return PPTX.get(n);
}
let BIG = null;
const big = () => (BIG ??= png(2000, 2000, [40, 120, 200]).toString('base64'));

async function pdfOf(src, opts = {}) {
  const run = await mkdtemp(join(WORK, 'pdf-'));
  const input = join(run, 'deck.pptx');
  await copyFile(src, input);
  return convert({ run, input, ...opts });
}

function pdfPages(pdf) {
  if (!pdf) return null;
  return Number(execFileSync('pdfinfo', [pdf]).toString().match(/^Pages:\s+(\d+)/m)?.[1]) || null;
}

// 逐頁轉 PNG（36 dpi），照頁號排序。
function renderPages(pdf, first, last) {
  const dir = mkdtempSync(join(WORK, 'pg-'));
  execFileSync('pdftoppm', ['-png', '-r', '36', '-f', String(first), '-l', String(last), pdf, join(dir, 'p')]);
  const num = f => Number(f.match(/(\d+)\.png$/)[1]);
  return readdirSync(dir).filter(f => f.endsWith('.png')).sort((a, b) => num(a) - num(b)).map(f => join(dir, f));
}

// ---------- setup ----------

before(async () => {
  WORK = await mkdtemp(join(tmpdir(), 'probe99-'));
  RUNNER = runnerIpv4();
  // 只有 CI 才裝 strace；本機不裝。
  STRACE = spawnSync('strace', ['-V']).status === 0;
  if (!STRACE && process.env.CI) {
    spawnSync('sudo', ['apt-get', 'install', '-y', 'strace'], { stdio: 'ignore', timeout: 120000 });
    STRACE = spawnSync('strace', ['-V']).status === 0;
  }
  probe('env', { runnerIp: RUNNER !== null, strace: STRACE, ci: Boolean(process.env.CI), l2Resolved: L2_TYPE !== null });
  printProxyXcd();
});

after(async () => {
  // 只收自己記下的群組；不用名字比對。
  for (const pid of recorded) {
    try { process.kill(-pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  }
  if (WORK) await rm(WORK, { recursive: true, force: true });
});

const hostsList = () => [{ name: 'loop', ip: '127.0.0.1' }, ...(RUNNER ? [{ name: 'run', ip: RUNNER }] : [])];

// 本機就能跑：假 zip、PNG 解碼、金絲雀自己收得到連線。
test('self：假 zip、PNG、金絲雀（本機可跑）', async () => {
  const back = zipRead(zipWrite([['a.txt', Buffer.from('hello')], ['b/c.bin', Buffer.alloc(1000, 7)]]));
  assert.equal(back.get('a.txt').toString(), 'hello');
  assert.equal(back.get('b/c.bin').length, 1000);
  const px = decodePng(png(4, 3, [255, 0, 255]));
  assert.equal(countPixels(px, isMagenta), 12);
  const ep = await endpoints(['S'], '127.0.0.1', 'self');
  await new Promise(res => {
    const c = connect(ep.port('S'), '127.0.0.1');
    c.on('error', res);
    c.on('close', res);
  });
  const counts = ep.counts();
  await ep.close();
  assert.equal(counts['self:S'], 1);
  probe('self', { zip: true, png: true, canary: true });
});

test('base：基底 pptx 做得出來（CI 才有 soffice）', () => guard('base', async () => {
  const p = await pptxFromFodp(fodp({ pages: 1 }));
  BASE = zipRead(await readFile(p));
  assert.ok(BASE.has('ppt/slides/slide1.xml') && BASE.has('ppt/slides/_rels/slide1.xml.rels'));
  probe('base', { parts: BASE.size, slideHasRNs: /xmlns:r=/.test(BASE.get('ppt/slides/slide1.xml').toString()) });
}));

// ---------- G1：對照組（不經檢查、不寫 registry）----------

const K_LABELS = ['K1', 'K2', 'K3', 'K4v', 'K4a', 'K5', 'K7'];

test('G1 對照組：K 項至少一個打到金絲雀（不成立就不能判 G2）', () => guard('G1', async () => {
  const res = {};
  for (const h of hostsList()) {
    const ep = await endpoints(K_LABELS, h.ip, h.name);
    const r = await deckRun(`G1-${h.name}`, { layers: [] }, [ep], kParts(ep.url));
    res[h.name] = { counts: r.counts, code: r.code, error: r.error, produced: Boolean(r.produced), dests: summarize(r.dests) };
    await ep.close();
  }
  const anyHit = Object.values(res).some(v => ['K1', 'K2', 'K3', 'K4v', 'K4a', 'K5'].some(l => Object.entries(v.counts).some(([k, n]) => k.endsWith(`:${l}`) && n > 0)));
  probe('G1', { pass: anyHit, ...res });
}));

// 分層：哪一層讓 K 從 >0 變 0，就留哪一層。
test('K-layers 分層（L2 未解析時只跑 L1）', () => guard('K-layers', async () => {
  for (const cfg of [['L1'], ['L2'], ['L1', 'L2']]) {
    const layers = layersFor(cfg);
    const label = `K-${cfg.join('+')}`;
    if (layers.length !== cfg.length) { probe(label, { skipped: 'L2 數字未定' }); continue; }
    const row = {};
    for (const h of hostsList()) {
      const ep = await endpoints(K_LABELS, h.ip, `${label}-${h.name}`);
      const r = await deckRun(`${label}-${h.name}`, { layers }, [ep], kParts(ep.url));
      row[h.name] = { counts: r.counts, code: r.code, error: r.error, produced: Boolean(r.produced), dests: summarize(r.dests) };
      await ep.close();
    }
    probe(label, row);
  }
}));

// ---------- G2：正式組不連外 ----------

test('G2 不連外（正式組：L1＋L2）：A1～A6、B1、B2', () => guard('G2', async () => {
  const layers = layersFor(['L1', 'L2']);
  const hosts = hostsList();
  const eps = [];
  for (const h of hosts) eps.push(await endpoints(A_LABELS, h.ip, `A-${h.name}`));
  const A = await deckRun('G2-A', { layers }, eps, mergeParts(hosts.map((h, i) => aParts(eps[i].url, h.name === 'loop' ? 'L' : 'R', h.name === 'loop' ? 0 : 100))));

  const BLABELS = ['B1a', 'B1b', 'B2'];
  const bEps = [];
  for (const h of hosts) bEps.push(await endpoints(BLABELS, h.ip, `B-${h.name}`));
  const urls = label => bEps.map(e => e.url(label));
  const B1a = await deckRun('G2-B1a', { layers }, bEps, null, 'input.pptx', odpZip(urls('B1a'), true));
  const B1b = await deckRun('G2-B1b', { layers }, bEps, null, 'input.pptx', odpZip(urls('B1b'), false));
  const html = Buffer.from(`<html><body>${urls('B2').map(u => `<img src="${esc(u)}">`).join('')}</body></html>`);
  const B2 = await deckRun('G2-B2', { layers }, bEps, null, 'input.pptx', html);

  const counts = { ...A.counts, ...B1a.counts, ...B1b.counts, ...B2.counts };
  const allDests = [A, B1a, B1b, B2].flatMap(r => r.dests ?? []);
  const violations = allDests.filter(d => !(d.where === 'loopback' && d.port === 9));
  const hits = Object.entries(counts).filter(([, n]) => n > 0);
  for (const e of [...eps, ...bEps]) await e.close();
  probe('G2', {
    pass: hits.length === 0 && violations.length === 0 && STRACE,
    canaryHits: Object.fromEntries(hits),
    strace: STRACE,
    violations: summarize(violations),
    runs: { A: { code: A.code, error: A.error, produced: Boolean(A.produced) }, B1a: { code: B1a.code, error: B1a.error }, B1b: { code: B1b.code, error: B1b.error }, B2: { code: B2.code, error: B2.error } },
  });
}));

// ---------- G3：不讀別的本機檔 ----------

test('G3 不讀別的本機檔（file:/// 指向暫存的洋紅 PNG）', () => guard('G3', async () => {
  const magenta = join(WORK, 'magenta.png');
  await writeFile(magenta, png(64, 64, [255, 0, 255]));
  const r = await deckRun('G3', { layers: layersFor(['L1', 'L2']), straceSet: `${STRACE_SET},openat` }, [], a3Parts(magenta));
  let magentaPixels = null;
  if (r.produced) {
    magentaPixels = renderPages(r.produced, 1, 1).reduce((n, f) => n + countPixels(decodePng(readFileSync(f)), isMagenta), 0);
  }
  const openedPng = r.straceLog && existsSync(r.straceLog) ? readFileSync(r.straceLog, 'utf8').includes(basename(magenta)) : null;
  probe('G3', { pass: magentaPixels === 0 && openedPng === false, magentaPixels, openedPng, code: r.code, error: r.error, produced: Boolean(r.produced) });
}));

// K6：ODP 健全性（只確認金絲雀與 runner 收得到，不算 G1）。
test('K6 健全性：ODP 外部圖（不帶 --infilter）', () => guard('K6', async () => {
  const res = {};
  for (const h of hostsList()) {
    const ep = await endpoints(['K6'], h.ip, h.name);
    const r = await deckRun(`K6-${h.name}`, { infilter: false }, [ep], null, 'input.odp', odpZip([ep.url('K6')], true));
    res[h.name] = { counts: r.counts, code: r.code, error: r.error };
    await ep.close();
  }
  probe('K6', res);
}));

// ---------- P4～P10 ----------

test('P4 時間與記憶體（1、2、30、100 張；100 張每張一張 2000px 圖）', () => guard('P4', async () => {
  for (const n of [1, 2, 30, 100]) {
    const label = `P4-${n}`;
    if (late()) { probe(label, { skipped: 'budget' }); continue; }
    const p = await baseOf(n);
    const run = await mkdtemp(join(WORK, 'p4-'));
    const input = join(run, 'deck.pptx');
    await copyFile(p, input);
    const timeFile = join(run, 'time.txt');
    const r = await convert({ run, input, wrap: ['/usr/bin/time', '-f', '%e %M', '-o', timeFile] });
    const [sec, kb] = (existsSync(timeFile) ? readFileSync(timeFile, 'utf8') : '').trim().split(/\s+/);
    probe(label, { code: r.code, error: r.error, wallMs: r.ms, sec: Number(sec), maxRssMB: Math.round(Number(kb) / 1024), pages: pdfPages(r.produced) });
  }
}));

test('P1 行程群組（100 張，每 50 ms 看 /proc）', () => guard('P1', async () => {
  const p = await baseOf(100);
  const run = await mkdtemp(join(WORK, 'p1-'));
  const input = join(run, 'deck.pptx');
  await copyFile(p, input);
  const seen = new Map();
  const timer = setInterval(() => { for (const e of procsWith(run)) seen.set(e.pid, e); }, 50);
  let r;
  try { r = await convert({ run, input }); } finally { clearInterval(timer); }
  const pgids = [...new Set([...seen.values()].map(e => e.pgid))];
  probe('P1', {
    code: r.code, error: r.error, leader: r.pid,
    procs: [...seen.values()].map(e => ({ pid: e.pid, ppid: e.ppid, pgid: e.pgid, name: e.name })),
    pgids, allPgidIsLeader: pgids.length === 1 && pgids[0] === r.pid,
  });
}));

test('P2 中止（100 張，開始後 2 秒 abort，再 2 秒後找殘留）', () => guard('P2', async () => {
  const p = await baseOf(100);
  const run = await mkdtemp(join(WORK, 'p2-'));
  const input = join(run, 'deck.pptx');
  await copyFile(p, input);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 2000);
  const r = await convert({ run, input, signal: ac.signal });
  clearTimeout(timer);
  await sleep(2000);
  const left = procsWith(run);
  probe('P2', { error: r.error, leader: r.pid, leftover: left.map(e => ({ pid: e.pid, pgid: e.pgid, name: e.name })) });
}));

test('P3 leader 結束時 input.pdf 已完整（soffice 結束後立刻查 pdfinfo）', () => guard('P3', async () => {
  const p = await baseOf(30);
  const run = await mkdtemp(join(WORK, 'p3-'));
  const input = join(run, 'deck.pptx');
  await copyFile(p, input);
  const out = join(run, 'out');
  await mkdir(join(run, 'profile', 'user'), { recursive: true });
  await mkdir(out, { recursive: true });
  const pdf = join(out, 'deck.pdf');
  const pidFile = join(run, 'leader.pid');
  const script = `echo $$ > "$0"; "$@"; c=$?; pdfinfo '${pdf}' > '${pdf}.info' 2>&1; echo $c > '${pdf}.code'`;
  const argv = sofficeArgv({ profile: join(run, 'profile'), input, out });
  let error = null;
  try { await runTool('/bin/sh', ['-c', script, pidFile, ...argv], { timeoutMs: 120000 }); } catch (e) { error = e.code ?? e.name; }
  if (existsSync(pidFile)) recorded.add(Number(readFileSync(pidFile, 'utf8').trim()));
  const info = existsSync(`${pdf}.info`) ? readFileSync(`${pdf}.info`, 'utf8') : '';
  const pages = Number(info.match(/^Pages:\s+(\d+)/m)?.[1]) || null;
  probe('P3', { error, sofficeCode: existsSync(`${pdf}.code`) ? readFileSync(`${pdf}.code`, 'utf8').trim() : null, pagesAtExit: pages, expected: 30, pass: pages === 30 });
}));

test('P5 隔離：HOME、TMPDIR 指到空資料夾；兩個 profile 同時跑', () => guard('P5', async () => {
  const fakeHome = await mkdtemp(join(WORK, 'home-'));
  const fakeTmp = await mkdtemp(join(WORK, 'tmp-'));
  const saved = { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR };
  const tmpBefore = new Set(readdirSync('/tmp'));
  const p = await baseOf(2);
  let both = null;
  process.env.HOME = fakeHome;
  process.env.TMPDIR = fakeTmp;
  try {
    const one = async tag => {
      const run = await mkdtemp(join(WORK, `${tag}-`));
      const input = join(run, 'deck.pptx');
      await copyFile(p, input);
      return convert({ run, input });
    };
    both = await Promise.all([one('p5a'), one('p5b')]);
  } finally {
    for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
  const listTree = dir => readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? [d.name, ...listTree(join(dir, d.name)).map(x => `${d.name}/${x}`)] : [d.name]));
  probe('P5', {
    bothProduced: both.every(r => r.produced !== null),
    codes: both.map(r => r.code),
    homeEntries: listTree(fakeHome),
    tmpEntries: listTree(fakeTmp),
    newInSystemTmp: readdirSync('/tmp').filter(n => !tmpBefore.has(n)),
  });
}));

test('P6 頁數：隱藏頁、備忘稿', () => guard('P6', async () => {
  const d2 = await pptxFromFodp(fodp({ pages: 2, notes: true }));
  const d3 = await pptxFromFodp(fodp({ pages: 3, hidden: [2] }));
  const withOpt = await pdfOf(d3, { hidden: true });
  const withoutOpt = await pdfOf(d3, { hidden: false });
  const two = await pdfOf(d2, { hidden: true });
  PDF2 = two.produced;
  probe('P6', {
    twoSlidesWithNotes: pdfPages(two.produced), expected2: 2,
    threeHiddenMiddle_exportHidden: pdfPages(withOpt.produced), expected_exportHidden: 3,
    threeHiddenMiddle_noExportHidden: pdfPages(withoutOpt.produced), expected_noExportHidden: 2,
  });
}));

test('P7 文字層：第 k 頁有第 k 張的字（pdftotext -bbox-layout）', () => guard('P7', async () => {
  if (!PDF2) return probe('P7', { skipped: 'P6 沒有產出 PDF' });
  const bbox = execFileSync('pdftotext', ['-bbox-layout', PDF2, '-'], { maxBuffer: 1 << 26 }).toString();
  const pageTexts = bbox.split('<page ').slice(1);
  const perPage = [1, 2].map(k => ({
    page: k, hasOwn: pageTexts[k - 1]?.includes(`SLIDE${k}TOKEN`) ?? false,
    hasOther: pageTexts[k - 1]?.includes(`SLIDE${3 - k}TOKEN`) ?? false,
    hasNotesToken: pageTexts[k - 1]?.includes('NOTESTOKEN') ?? false,
  }));
  probe('P7', { pages: pageTexts.length, perPage });
}));

test('P8 缺字型＋中文（只記錄）', () => guard('P8', async () => {
  const p = await pptxFromFodp(fodp({ pages: 1, font: 'NoSuchFontProbe99', text: () => 'Probe 測試中文' }));
  const r = await pdfOf(p);
  const zhFontLines = execFileSync('fc-list', [':lang=zh']).toString().split('\n').filter(Boolean).length;
  const fonts = r.produced ? execFileSync('pdffonts', [r.produced]).toString().split('\n').slice(0, 12) : null;
  let ink = null;
  if (r.produced) {
    const [file] = renderPages(r.produced, 1, 1);
    const d = decodePng(readFileSync(file));
    ink = { inkPixels: countPixels(d, isInk), totalPixels: d.w * d.h };
  }
  probe('P8', { code: r.code, error: r.error, zhFontLines, fonts, ink });
}));

test('P9 壞檔：截斷、亂字的 slide1.xml、0 byte（只記錄）', () => guard('P9', async () => {
  const bytes = await readFile(await pptxFromFodp(fodp({ pages: 1 })));
  const garbage = zipRead(bytes);
  garbage.set('ppt/slides/slide1.xml', Buffer.from('not xml <<<'));
  const cases = {
    truncated: bytes.subarray(0, Math.floor(bytes.length / 2)),
    garbageSlide: zipWrite([...garbage]),
    zeroByte: Buffer.alloc(0),
  };
  const out = {};
  for (const [name, b] of Object.entries(cases)) {
    const run = await mkdtemp(join(WORK, `p9-${name}-`));
    const input = join(run, 'deck.pptx');
    await writeFile(input, b);
    const r = await convert({ run, input });
    out[name] = { code: r.code, error: r.error, produced: Boolean(r.produced) };
  }
  probe('P9', out);
}));

test('P10 版本', () => guard('P10', async () => {
  const fakeHome = await mkdtemp(join(WORK, 'ver-'));
  let version;
  try {
    version = execFileSync('soffice', ['--version'], { timeout: 60000, env: { ...process.env, HOME: fakeHome } }).toString().trim().split('\n')[0];
  } catch (e) { version = `error:${e.code ?? e.name}`; }
  probe('P10', { version });
}));

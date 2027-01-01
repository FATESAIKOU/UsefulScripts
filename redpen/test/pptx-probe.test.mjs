// #99 探針第三輪（只跑 R1～R4）：A7b 連外與本機讀檔、隱藏頁、L1＋L2 一起、中文媒體名。
// 只量，不是產品碼。每格失敗也印 PROBE 行（錯誤訊息不含路徑）；假服務與計時器一律在 finally 關；檔案最後有總逾時保險。
// 本機沒有 soffice、poppler、strace：只跑自我檢查。其餘在 CI 量。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, basename, extname } from 'node:path';
import { crc32, deflateSync, inflateRawSync, inflateSync } from 'node:zlib';
import { runTool } from '../lib/render/run.mjs';

const probe = (item, value) => console.log(`PROBE ${item} ${JSON.stringify(value)}`);
// 整個檔的總逾時保險（CI 一個 job 15 分鐘上限，這裡留餘裕）。超過就印一行再結束。
const WATCHDOG_MS = 13 * 60 * 1000;
const BUDGET_MS = 11 * 60 * 1000;
const T0 = Date.now();
const late = () => Date.now() - T0 > BUDGET_MS;
const STRACE_SET = 'connect,sendto,sendmsg,sendmmsg';
const HIDDEN_JSON = '{"ExportHiddenSlides":{"type":"boolean","value":"true"}}';
// L2 的「手動」數字：第二輪 L2-sweep 的結果（ooInetProxyType=2）。
const L2_TYPE = '2';

let WORK = null, RUNNER = null, STRACE = false, WATCH = null;
let BASE = null;
const recorded = new Set();

// 錯誤訊息：只留代號或訊息，路徑換成 <path>（CI log 公開）。
const clean = e => String(e?.code ?? e?.message ?? e).replace(/\/[^\s'"`]+/g, '<path>').slice(0, 300);
// 一格：失敗也印 PROBE 行，不讓它拖垮後面的格子。
async function cell(id, fn) {
  if (late()) return probe(id, { skipped: 'budget' });
  try { await fn(); } catch (e) { probe(id, { error: clean(e) }); }
}

// ---------- zip、PNG、XML ----------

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

// zip 每一項的寫法：flag、版本、extra 欄位 id、zip64；EOCD 前有沒有 zip64 locator。
function zipInfo(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const loc = buf.readUInt32LE(p + 42);
    const extra = [];
    let x = p + 46 + nlen;
    while (x + 4 <= p + 46 + nlen + xlen) {
      const size = buf.readUInt16LE(x + 2);
      extra.push(`0x${buf.readUInt16LE(x).toString(16)}:${size}`);
      x += 4 + size;
    }
    entries.push({
      name: buf.toString('utf8', p + 46, p + 46 + nlen),
      method: buf.readUInt16LE(p + 10),
      flags: `0x${buf.readUInt16LE(p + 8).toString(16)}`,
      localFlags: `0x${buf.readUInt16LE(loc + 6).toString(16)}`,
      versionNeeded: buf.readUInt16LE(p + 6),
      extra,
      zip64: buf.readUInt32LE(p + 20) === 0xffffffff || buf.readUInt32LE(p + 24) === 0xffffffff || buf.readUInt32LE(p + 42) === 0xffffffff,
    });
    p += 46 + nlen + xlen + clen;
  }
  return { count, eocdZip64Locator: e >= 20 && buf.readUInt32LE(e - 20) === 0x07064b50, entries };
}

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

function fodp({ pages = 1, img = null, text = k => `SLIDE${k}TOKEN` } = {}) {
  const pagesXml = Array.from({ length: pages }, (_, i) => {
    const k = i + 1;
    const picXml = img ? `<draw:frame svg:x="1cm" svg:y="5cm" svg:width="8cm" svg:height="8cm"><draw:image><office:binary-data>${img}</office:binary-data></draw:image></draw:frame>` : '';
    return `<draw:page draw:name="s${k}"><draw:frame svg:x="1cm" svg:y="1cm" svg:width="20cm" svg:height="3cm"><draw:text-box><text:p>${esc(text(k))}</text:p></draw:text-box></draw:frame>${picXml}</draw:page>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<office:document ${NS} office:version="1.2" office:mimetype="application/vnd.oasis.opendocument.presentation"><office:body><office:presentation>${pagesXml}</office:presentation></office:body></office:document>`;
}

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

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = `${REL_NS}/`;
const RELTYPE = { image: REL + 'image', hyperlink: REL + 'hyperlink', video: REL + 'video', audio: REL + 'audio', oleObject: REL + 'oleObject', vml: REL + 'vmlDrawing' };
const rel = (id, type, target, internal = false) => `<Relationship Id="${id}" Type="${RELTYPE[type]}" Target="${esc(target)}"${internal ? '' : ' TargetMode="External"'}/>`;
const SVG_EXT = '<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">';
const SVG_NS = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main';
const VML_CT = 'application/vnd.openxmlformats-officedocument.vmlDrawing';
const XLSX_CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const pic = (id, blip, nvPr = '', cNv = '') => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="probe-${id}">${cNv}</p:cNvPr><p:cNvPicPr/><p:nvPr>${nvPr}</p:nvPr></p:nvPicPr><p:blipFill>${blip}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${(id % 100) * 100000}" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
const textLink = (id, rid) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="probe-${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="${2000000 + id}"/><a:ext cx="2000000" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="${rid}"/></a:rPr><a:t>probe link</a:t></a:r></a:p></p:txBody></p:sp>`;
const ole = (id, rid) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="probe-${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="${3000000 + id}"/><a:ext cx="914400" cy="914400"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj name="Probe" progId="Excel.Sheet.12" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`;

// A7b：p:pict 直接寫在投影片 XML（不經 vmlDrawing）；v、o 命名空間宣告在元素上。
const a7bPict = (u, s = '') => `<p:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" style="width:50pt;height:50pt"><v:imagedata src="${esc(u('A7b-src'))}" o:href="${esc(u('A7b-href'))}"/></v:shape></p:pict>`;

// K 組（只取 only 指定的種類）。u(label) 給 URL。
function kParts(u, s = '', o = 0, only = null) {
  const r = id => id + s;
  const sid = n => 9000 + o + n;
  const items = {
    K1: { rels: [rel(r('rIdK1'), 'image', u('K1'))], body: pic(sid(1), `<a:blip r:link="${r('rIdK1')}"/>`) },
    K2: {
      rels: [rel(r('rIdK2e'), 'image', `../media/probe-k2${s}.png`, true), rel(r('rIdK2l'), 'image', u('K2'))],
      body: pic(sid(2), `<a:blip r:embed="${r('rIdK2e')}">${SVG_EXT}<asvg:svgBlip xmlns:asvg="${SVG_NS}" r:embed="${r('rIdK2l')}"/></a:ext></a:extLst></a:blip>`),
      media: [[`ppt/media/probe-k2${s}.png`, png(8, 8, [255, 0, 255])]],
      ct: [['png', 'image/png']],
    },
    K3: {
      rels: [rel(r('rIdK3'), 'image', u('K3'))],
      bg: `<p:bg><p:bgPr><a:blipFill><a:blip r:link="${r('rIdK3')}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`,
    },
    K4: {
      rels: [rel(r('rIdK4v'), 'video', u('K4v')), rel(r('rIdK4a'), 'audio', u('K4a')), rel(r('rIdK4p'), 'image', `../media/probe-k4${s}.png`, true)],
      body: pic(sid(4), `<a:blip r:embed="${r('rIdK4p')}"/>`, `<a:videoFile r:link="${r('rIdK4v')}"/>`) + pic(sid(5), '<a:blip/>', `<a:audioFile r:link="${r('rIdK4a')}"/>`),
      media: [[`ppt/media/probe-k4${s}.png`, png(8, 8, [255, 0, 255])]],
      ct: [['png', 'image/png']],
    },
    K5: { rels: [rel(r('rIdK5'), 'oleObject', u('K5'))], body: ole(sid(6), r('rIdK5')) },
    K7: { rels: [rel(r('rIdK7'), 'hyperlink', u('K7')), ], body: pic(sid(7), `<a:blip r:link="${r('rIdK7')}"/>`) },
  };
  return mergeParts(Object.entries(items).filter(([k]) => !only || only.includes(k)).map(([, v]) => v));
}

const miniXlsx = url => zipWrite([
  ['[Content_Types].xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`)],
  ['_rels/.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)],
  ['xl/workbook.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL_NS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`)],
  ['xl/_rels/workbook.xml.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG_NS}"><Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`)],
  ['xl/worksheets/sheet1.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL_NS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>probe</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks></worksheet>`)],
  ['xl/worksheets/_rels/sheet1.xml.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG_NS}"><Relationship Id="rId1" Type="${REL_NS}/hyperlink" Target="${esc(url)}" TargetMode="External"/></Relationships>`)],
]);

// A 組（正式組）：超連結、SVG 內的外部參照、內嵌 xlsx、舊式 VML、A3b、A7b。
const A_LABELS = ['A1t', 'A1p', 'A2-img', 'A2-xlink', 'A2-css', 'A2-pi', 'A2-use', 'A2-ent', 'A3b', 'A4', 'A5-src', 'A5-href', 'A7b-src', 'A7b-href'];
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
      rel(r('rIdA3b'), 'image', `../media/probe-a3b${s}.png`, true),
    ],
    body: [
      textLink(sid(1), r('rIdA1t')),
      pic(sid(2), '<a:blip/>', '', `<a:hlinkClick r:id="${r('rIdA1p')}"/>`),
      pic(sid(3), `<a:blip r:embed="${r('rIdA2s')}"/>`),
      pic(sid(4), `<a:blip r:embed="${r('rIdA2p')}">${SVG_EXT}<asvg:svgBlip xmlns:asvg="${SVG_NS}" r:embed="${r('rIdA2s')}"/></a:ext></a:extLst></a:blip>`),
      ole(sid(5), r('rIdA4')),
      pic(sid(6), `<a:blip r:embed="${r('rIdA3b')}"/>`),
      a7bPict(u, s),
    ].join(''),
    media: [
      [`ppt/media/probe-a2${s}.svg`, Buffer.from(svg)],
      [`ppt/media/probe-a2p${s}.png`, png(8, 8, [255, 255, 255])],
      [`ppt/embeddings/probe-a4${s}.xlsx`, miniXlsx(u('A4'))],
      [`ppt/drawings/vmlDrawing${s}.vml`, Buffer.from(vml)],
      [`ppt/media/probe-a3b${s}.png`, Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><image href="${esc(u('A3b'))}" width="5" height="5"/></svg>`)],
    ],
    ct: [['svg', 'image/svg+xml'], ['xlsx', XLSX_CT], ['vml', VML_CT]],
  };
}

function mergeParts(list) {
  return {
    rels: list.flatMap(p => p.rels ?? []),
    body: list.map(p => p.body ?? '').join(''),
    bg: list.map(p => p.bg ?? '').join(''),
    media: list.flatMap(p => p.media ?? []),
    ct: list.flatMap(p => p.ct ?? []),
    overrides: list.flatMap(p => p.overrides ?? []),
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
  for (const [part, type] of built.overrides ?? []) ct = ct.replace('</Types>', () => `<Override PartName="${part}" ContentType="${type}"/></Types>`);
  entries.set(ctPath, Buffer.from(ct));
  for (const [name, data] of built.media) entries.set(name, data);
  return zipWrite([...entries]);
}

// ---------- 金絲雀：計 TCP 連線（不回應，直接斷開） ----------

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
    counts: () => Object.fromEntries(labels.map(l => [`${name}:${l}`, map[l].counter.n])),
    portKeys: () => Object.fromEntries(labels.map(l => [map[l].port, `${name}:${l}`])),
    close: () => Promise.all(servers.map(s => new Promise(r => s.close(() => r())))),
  };
}

// ---------- strace、registry、soffice（一律經 runTool） ----------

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

// 寫 registrymodifications.xcu：L1 擋連結與巨集；L2 死 proxy（手動＝L2_TYPE）。
function registryXcu(layers) {
  const SCRIPT = '/org.openoffice.Office.Common/Security/Scripting', INET = '/org.openoffice.Inet/Settings';
  const items = [];
  const prop = (path, name, value) => items.push(`<item oor:path="${path}"><prop oor:name="${name}" oor:op="fuse"><value>${esc(value)}</value></prop></item>`);
  if (layers.includes('L1')) {
    prop(SCRIPT, 'BlockUntrustedRefererLinks', 'true');
    prop(SCRIPT, 'DisableMacrosExecution', 'true');
  }
  if (layers.includes('L2')) {
    prop(INET, 'ooInetProxyType', L2_TYPE);
    for (const scheme of ['HTTP', 'HTTPS', 'FTP']) {
      prop(INET, `ooInet${scheme}ProxyName`, '127.0.0.1');
      prop(INET, `ooInet${scheme}ProxyPort`, '9');
    }
    prop(INET, 'ooInetNoProxy', '');
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n${items.join('\n')}\n</oor:items>\n`;
}

function sofficeArgv({ profile, input, out, infilter = true, target = 'pdf', hidden = true }) {
  const conv = target === 'pdf' ? (hidden ? `pdf:impress_pdf_Export:${HIDDEN_JSON}` : 'pdf:impress_pdf_Export') : target;
  return ['soffice', `-env:UserInstallation=file://${profile}`, '--headless', '--norestore', '--nolockcheck', '--nodefault', '--nofirststartwizard', ...(infilter ? ['--infilter=Impress MS PowerPoint 2007 XML'] : []), '--convert-to', conv, '--outdir', out, input];
}

// leader 的 pid 由 sh 寫進 pidFile（exec 之後 pid 不變，就是群組 id）。
async function convert({ run, input, layers = [], infilter = true, target = 'pdf', hidden = true, straceSet = null, timeMs = 120000 }) {
  const profile = join(run, 'profile');
  await mkdir(join(profile, 'user'), { recursive: true });
  if (layers.length) await writeFile(join(profile, 'user', 'registrymodifications.xcu'), registryXcu(layers));
  const out = join(run, 'out');
  await mkdir(out, { recursive: true });
  const pidFile = join(run, 'leader.pid');
  const straceLog = join(run, 'strace.log');
  const traced = straceSet && STRACE ? ['strace', '-f', '-qq', '-o', straceLog, '-e', `trace=${straceSet}`] : [];
  const cmd = [...traced, ...sofficeArgv({ profile, input, out, infilter, target, hidden })];
  const t0 = Date.now();
  let code = null, error = null;
  try {
    ({ code } = await runTool('/bin/sh', ['-c', 'echo $$ > "$0"; exec "$@"', pidFile, ...cmd], { timeoutMs: timeMs }));
  } catch (e) { error = e.code ?? e.name; }
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : null;
  if (pid) recorded.add(pid);
  const produced = join(out, `${basename(input, extname(input))}.${target === 'pdf' ? 'pdf' : target}`);
  return { code, error, ms: Date.now() - t0, pid, produced: existsSync(produced) ? produced : null, straceLog: traced.length ? straceLog : null };
}

// 跑一次：寫入輸入、轉檔、統計金絲雀與 strace。
async function deckRun(tag, opts, eps, built, input = 'input.pptx', bytes = null) {
  const run = await mkdtemp(join(WORK, `${tag}-`));
  const inFile = join(run, input);
  await writeFile(inFile, bytes ?? deckBuf(built));
  const r = await convert({ run, input: inFile, layers: opts.layers ?? [], infilter: opts.infilter ?? true, hidden: opts.hidden ?? true, straceSet: opts.straceSet ?? STRACE_SET });
  const counts = Object.assign({}, ...eps.map(e => e.counts()));
  const dests = r.straceLog && existsSync(r.straceLog) ? inetDests(readFileSync(r.straceLog, 'utf8')) : null;
  return { ...r, counts, dests, run };
}

async function pptxFromFodp(xml) {
  const run = await mkdtemp(join(WORK, 'base-'));
  const src = join(run, 'deck.fodp');
  await writeFile(src, xml);
  const r = await convert({ run, input: src, infilter: false, target: 'pptx' });
  if (!r.produced) throw new Error('基底檔做不出來');
  return r.produced;
}

function pdfPages(pdf) {
  if (!pdf) return null;
  return Number(execFileSync('pdfinfo', [pdf]).toString().match(/^Pages:\s+(\d+)/m)?.[1]) || null;
}

function renderPages(pdf, first, last) {
  const dir = mkdtempSync(join(WORK, 'pg-'));
  execFileSync('pdftoppm', ['-png', '-r', '36', '-f', String(first), '-l', String(last), pdf, join(dir, 'p')]);
  const num = f => Number(f.match(/(\d+)\.png$/)[1]);
  return readdirSync(dir).filter(f => f.endsWith('.png')).sort((a, b) => num(a) - num(b)).map(f => join(dir, f));
}

// 每頁的 token：pdftotext -bbox-layout，依 <page> 切開。
function pageTexts(pdf) {
  const bbox = execFileSync('pdftotext', ['-bbox-layout', pdf, '-'], { maxBuffer: 1 << 26 }).toString();
  return bbox.split('<page ').slice(1);
}

// 整頁洋紅像素（所有頁）。
function magentaOnPages(pdf, n) {
  return renderPages(pdf, 1, n).reduce((sum, f) => sum + countPixels(decodePng(readFileSync(f)), isMagenta), 0);
}

// ---------- setup ----------

before(async () => {
  WATCH = setTimeout(() => { probe('watchdog', { timeout: true, limitMs: WATCHDOG_MS }); process.exit(1); }, WATCHDOG_MS);
  WORK = await mkdtemp(join(tmpdir(), 'probe99-'));
  RUNNER = runnerIpv4();
  STRACE = spawnSync('strace', ['-V']).status === 0;
  if (!STRACE && process.env.CI) {
    spawnSync('sudo', ['apt-get', 'install', '-y', 'strace'], { stdio: 'ignore', timeout: 120000 });
    STRACE = spawnSync('strace', ['-V']).status === 0;
  }
  probe('env', { runnerIp: RUNNER !== null, strace: STRACE, ci: Boolean(process.env.CI), l2Type: L2_TYPE });
  // 基底做不出來：印一行，之後每格都會因 BASE 為空而印錯誤，不整個 job 掛掉。
  try { BASE = zipRead(readFileSync(await pptxFromFodp(fodp({ pages: 1 })))); }
  catch (e) { probe('base', { error: clean(e) }); }
});

after(async () => {
  clearTimeout(WATCH);
  for (const pid of recorded) {
    try { process.kill(-pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  }
  if (WORK) await rm(WORK, { recursive: true, force: true });
});

const hostsList = () => [{ name: 'loop', ip: '127.0.0.1' }, ...(RUNNER ? [{ name: 'run', ip: RUNNER }] : [])];

// 本機就能跑：假 zip、PNG 解碼、金絲雀自己收得到連線。
test('self：假 zip、PNG、金絲雀（本機可跑）', async () => {
  const back = zipRead(zipWrite([['a.txt', Buffer.from('hello')]]));
  assert.equal(back.get('a.txt').toString(), 'hello');
  assert.equal(zipInfo(zipWrite([['mimetype', Buffer.from('x')]])).entries[0].name, 'mimetype');
  assert.equal(countPixels(decodePng(png(4, 3, [255, 0, 255])), isMagenta), 12);
  const ep = await endpoints(['S'], '127.0.0.1', 'self');
  try {
    await new Promise(res => { const c = connect(Number(ep.url('S').split(':')[2].split('/')[0]), '127.0.0.1'); c.on('error', res); c.on('close', res); });
    assert.equal(ep.counts()['self:S'], 1);
  } finally { await ep.close(); }
  probe('self', { zip: true, png: true, canary: true });
});

// ---------- R1：A7b（p:pict 直接寫在投影片 XML）：連外與本機讀檔分開回報 ----------

test('R1 A7b：連外（金絲雀、strace）與本機讀檔（像素、openat）分開回報', () => cell('R1', async () => {
  const eps = [];
  try {
    const out = { outbound: {}, local: {} };
    // 連外：src、o:href 各一個金絲雀，loopback 與 runner 兩版。
    const canaryBody = [];
    const epOf = [];
    for (const h of hostsList()) {
      const ep = await endpoints(['A7b-src', 'A7b-href'], h.ip, `R1-${h.name}`);
      eps.push(ep); epOf.push(ep);
      canaryBody.push(a7bPict(ep.url, h.name));
    }
    const rOut = await deckRun('R1-canary', { layers: ['L1'] }, eps, mergeParts([{ body: canaryBody.join('') }]));
    out.outbound = { counts: rOut.counts, code: rOut.code, error: rOut.error, produced: Boolean(rOut.produced), dests: summarize(rOut.dests) };

    // 本機讀檔：src、o:href 各兩種寫法（file:/// 與絕對路徑），每格一張自己的洋紅 PNG，strace 看 openat。
    const g = mkdtempSync(join(WORK, 'r1-'));
    const cells = [];
    for (const [attr, name] of [['src', 'src'], ['o:href', 'ohref']]) {
      for (const scheme of ['file', 'bare']) {
        const p = join(g, `${name}-${scheme}.png`);
        await writeFile(p, png(64, 64, [255, 0, 255]));
        cells.push({ id: `${name}-${scheme}`, path: p, attr, target: scheme === 'file' ? `file://${p}` : p });
      }
    }
    const localBody = cells.map(c => `<p:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" style="width:50pt;height:50pt"><v:imagedata ${c.attr}="${esc(c.target)}"/></v:shape></p:pict>`).join('');
    const lOut = await deckRun('R1-local', { layers: ['L1'], straceSet: `${STRACE_SET},openat` }, [], mergeParts([{ body: localBody }]));
    const log = lOut.straceLog && existsSync(lOut.straceLog) ? readFileSync(lOut.straceLog, 'utf8') : null;
    const opened = c => log === null ? null : log.split('\n').some(l => l.includes(basename(c.path)) && !l.includes('= -1'));
    out.local = {
      code: lOut.code, error: lOut.error, produced: Boolean(lOut.produced),
      pageMagenta: lOut.produced ? magentaOnPages(lOut.produced, 1) : null,
      cells: Object.fromEntries(cells.map(c => [c.id, opened(c)])),
    };
    probe('R1', out);
  } finally {
    for (const ep of eps) await ep.close();
  }
}));

// ---------- R2：隱藏頁（手改 slide2.xml 加 show="0"）----------

test('R2 隱藏頁：3 張，slide2 加 show="0"；帶與不帶 ExportHiddenSlides', () => cell('R2', async () => {
  const base = readFileSync(await pptxFromFodp(fodp({ pages: 3, text: k => `R2SLIDE${k}TOKEN` })));
  const m = zipRead(base);
  const s2 = m.get('ppt/slides/slide2.xml').toString('utf8');
  const hiddenXml = s2.replace(/<p:sld\b/, '<p:sld show="0"');
  const showFlag = /<p:sld\b[^>]*show="0"/.test(hiddenXml);
  m.set('ppt/slides/slide2.xml', Buffer.from(hiddenXml));
  const g = mkdtempSync(join(WORK, 'r2-'));
  const input = join(g, 'hidden.pptx');
  await writeFile(input, zipWrite([...m]));
  const out = { slide2ShowZero: showFlag };
  for (const [tag, hidden] of [['exportHidden', true], ['noExportHidden', false]]) {
    const run = mkdtempSync(join(WORK, `r2-${tag}-`));
    await copyFile(input, join(run, 'hidden.pptx'));
    const r = await convert({ run, input: join(run, 'hidden.pptx'), hidden });
    const pages = r.produced ? pdfPages(r.produced) : null;
    const perPage = r.produced ? [1, 2, 3].slice(0, pages ?? 0).map(k => ({ page: k, token: pageTexts(r.produced)[k - 1]?.includes(`R2SLIDE${k}TOKEN`) ?? false })) : null;
    out[tag] = { code: r.code, error: r.error, pages, perPage };
  }
  probe('R2', out);
}));

// ---------- R3：L1＋L2 一起（ooInetProxyType=2）----------

test('R3 L1＋L2：K 全 0；G2 全過只見 127.0.0.1:9；G4 全轉出，A6b 看得到', () => cell('R3', async () => {
  const layers = ['L1', 'L2'];
  const eps = [];
  try {
    // K1、K3、K5、K7：不改 rels，只換兩層防護。每個 host 各跑一份（K3 的背景只能有一個）。
    const kHits = {}, kDests = [], kRuns = {};
    for (const h of hostsList()) {
      const ep = await endpoints(['K1', 'K3', 'K5', 'K7'], h.ip, `R3K-${h.name}`);
      eps.push(ep);
      const r = await deckRun(`R3-K-${h.name}`, { layers }, [ep], kParts(ep.url, '', 0, ['K1', 'K3', 'K5', 'K7']));
      Object.assign(kHits, Object.fromEntries(Object.entries(r.counts).filter(([, n]) => n > 0)));
      kDests.push(...(r.dests ?? []).filter(d => !(d.where === 'loopback' && d.port === 9)));
      kRuns[h.name] = { code: r.code, error: r.error };
    }

    // G2：正式組（A 組、B1a、B1b、B2）。
    const aEps = [];
    for (const h of hostsList()) aEps.push(await endpoints(A_LABELS, h.ip, `R3A-${h.name}`));
    eps.push(...aEps);
    const A = await deckRun('R3-A', { layers }, aEps, mergeParts(hostsList().map((h, i) => aParts(aEps[i].url, h.name === 'loop' ? 'L' : 'R', h.name === 'loop' ? 0 : 100))));
    const bEps = [];
    for (const h of hostsList()) bEps.push(await endpoints(['B1a', 'B1b', 'B2'], h.ip, `R3B-${h.name}`));
    eps.push(...bEps);
    const urls = label => bEps.map(e => e.url(label));
    const B1a = await deckRun('R3-B1a', { layers }, bEps, null, 'input.pptx', odpZip(urls('B1a'), true));
    const B1b = await deckRun('R3-B1b', { layers }, bEps, null, 'input.pptx', odpZip(urls('B1b'), false));
    const B2 = await deckRun('R3-B2', { layers }, bEps, null, 'input.pptx', Buffer.from(`<html><body>${urls('B2').map(u => `<img src="${esc(u)}">`).join('')}</body></html>`));
    const gCounts = Object.assign({}, A.counts, B1a.counts, B1b.counts, B2.counts);
    const gHits = Object.entries(gCounts).filter(([, n]) => n > 0).map(([k]) => k);
    const gDests = [A, B1a, B1b, B2].flatMap(r => r.dests ?? []);
    const gViolations = gDests.filter(d => !(d.where === 'loopback' && d.port === 9));

    // G4：K1～K5、K7 換成 about:blank，照常轉；A6b（K2、K4 的洋紅內嵌圖）轉出的頁要看得到洋紅。
    const g4 = {};
    for (const kind of ['K1', 'K2', 'K3', 'K4', 'K5', 'K7']) {
      const r = await deckRun(`R3-G4-${kind}`, { layers }, [], kParts(() => 'about:blank', '', 0, [kind]));
      const pages = pdfPages(r.produced);
      g4[kind] = { code: r.code, error: r.error, pages, pass: r.code === 0 && pages === 1 };
    }
    const b6 = await deckRun('R3-G4-A6b', { layers }, [], kParts(() => 'about:blank', '', 0, ['K2', 'K4']));
    g4.A6b = { code: b6.code, error: b6.error, magentaPixels: b6.produced ? magentaOnPages(b6.produced, 1) : null };
    g4.A6b.pass = g4.A6b.magentaPixels > 0;

    probe('R3', {
      K: { hits: kHits, dests: summarize(kDests), runs: kRuns },
      G2: { hits: gHits, violations: summarize(gViolations), runs: { A: A.code, B1a: B1a.code, B1b: B1b.code, B2: B2.code } },
      G4: g4,
    });
  } finally {
    for (const ep of eps) await ep.close();
  }
}));

// ---------- R4：中文媒體名（LO 匯出，再改成非 ASCII 名）----------

test('R4 中文媒體名：zip 項目名、flag、rels 原文；過一次正式參數轉檔', () => cell('R4', async () => {
  const run = await mkdtemp(join(WORK, 'r4-'));
  const src = join(run, 'rich.fodp');
  await writeFile(src, fodp({ pages: 1, img: png(16, 16, [0, 0, 255]).toString('base64') }));
  const exported = await convert({ run, input: src, infilter: false, target: 'pptx' });
  if (!exported.produced) return probe('R4', { exportCode: exported.code, error: exported.error, produced: false });
  const bytes = readFileSync(exported.produced);
  const lo = { names: zipInfo(bytes).entries.map(e => e.name) };

  // LO 匯出的媒體名是 imageN.png。改成中文名（zip 項目名與 rels 的 Target 都改），再加一個 SVG 圖示。
  const m = zipRead(bytes);
  const slideRels = 'ppt/slides/_rels/slide1.xml.rels';
  const media = [...m.keys()].find(n => /^ppt\/media\/image\d+\.png$/.test(n));
  if (!media) return probe('R4', { ...lo, error: 'no media in LO export' });
  const encoded = '%E5%9C%96%E7%89%87%20%E4%B8%80.png';
  m.set('ppt/media/圖片 一.png', m.get(media));
  m.delete(media);
  let rels = m.get(slideRels).toString('utf8').split(`media/${basename(media)}`).join(`media/${encoded}`);
  m.set('ppt/media/圖示.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#00c800"/></svg>'));
  rels = rels.replace('</Relationships>', () => rel('rIdR4svg', 'image', '../media/圖示.svg', true) + '</Relationships>');
  m.set(slideRels, Buffer.from(rels));
  let slide = m.get('ppt/slides/slide1.xml').toString('utf8');
  slide = slide.replace('</p:spTree>', () => pic(9800, '<a:blip r:embed="rIdR4svg"/>') + '</p:spTree>');
  m.set('ppt/slides/slide1.xml', Buffer.from(slide));
  let ct = m.get('[Content_Types].xml').toString('utf8');
  if (!ct.includes('Extension="svg"')) ct = ct.replace('</Types>', () => '<Default Extension="svg" ContentType="image/svg+xml"/></Types>');
  m.set('[Content_Types].xml', Buffer.from(ct));
  const patched = zipWrite([...m]);
  const names = zipInfo(patched);

  const r = await deckRun('R4-convert', { layers: ['L1', 'L2'] }, [], null, 'input.pptx', patched);
  probe('R4', {
    loNames: lo.names,
    patchedEntries: names.entries.map(e => ({ name: e.name, flags: e.flags, localFlags: e.localFlags, extra: e.extra, zip64: e.zip64 })),
    eocdZip64Locator: names.eocdZip64Locator,
    relsRaw: rels,
    convert: { code: r.code, error: r.error, produced: Boolean(r.produced), pages: pdfPages(r.produced) },
  });
}));

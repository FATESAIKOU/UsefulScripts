// #99 PPTX 測試共用的假檔建構：raw zip（可指定壞的欄位）與最小的 PPTX 項目。給 pptx-check、pptx-fake 等測試用。
import { deflateRawSync } from 'node:zlib';
import { crc32, readZip } from '../lib/render/zip.mjs';

export const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
export const CT = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>';
export const SLIDE = `<?xml version="1.0"?><p:sld xmlns:p="${NS_P}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree/></p:cSld></p:sld>`;
export const rels = body => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PKG_NS}">${body}</Relationships>`;
export const rel = (id, type, target, mode) => `<Relationship Id="${id}" Type="${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`;
export const IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
export const HYPERLINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';

// 原始 zip 的寫法由測試指定：方法、旗標、CRC、大小、本地位移、是否佔位 zip64。預設是正常的 zip。
export function rawZip(entries, { count, zip64 = false, trailing = Buffer.alloc(0) } = {}) {
  const parts = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const method = e.method ?? 0;
    const data = e.data ?? Buffer.alloc(0);
    const comp = method === 8 ? deflateRawSync(data) : data;
    const flags = e.flags ?? (/[^\x00-\x7f]/.test(e.name) ? 0x800 : 0);
    const crc = e.crc ?? crc32(data);
    const csize = e.csize ?? comp.length, usize = e.usize ?? data.length;
    const loc = e.localOffset ?? offset;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(csize, 18);
    lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(csize, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(loc, 42);
    if (e.localOffset === undefined) { parts.push(lh, name, comp); offset += 30 + name.length + comp.length; }
    central.push(ch, name);
  }
  const cd = Buffer.concat(central);
  const cdOffset = offset;
  const eocd = Buffer.alloc(22);
  const n = count ?? entries.length;
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(zip64 ? 0xffff : n, 8); eocd.writeUInt16LE(zip64 ? 0xffff : n, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([...parts, cd, eocd, trailing]);
}

// 最小正常的 PPTX 項目；extra 加進去，slideRels 是第 1 張投影片的關係檔內容（XML 片段）。
export function pptxEntries({ extra = [], slideRels = '' } = {}) {
  return [
    { name: '[Content_Types].xml', data: Buffer.from(CT) },
    { name: 'ppt/presentation.xml', data: Buffer.from(`<?xml version="1.0"?><p:presentation xmlns:p="${NS_P}"/>`) },
    { name: 'ppt/slides/slide1.xml', data: Buffer.from(SLIDE) },
    { name: 'ppt/slides/_rels/slide1.xml.rels', data: Buffer.from(rels(slideRels)) },
    ...extra,
  ];
}
export const pptxWith = (opts) => rawZip(pptxEntries(opts));
export const text = (zipBytes, name) => readZip(zipBytes).find(e => e.name === name)?.data.toString('utf8');
export const entry = (zipBytes, name) => readZip(zipBytes).find(e => e.name === name);


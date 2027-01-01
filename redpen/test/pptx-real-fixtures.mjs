// #99 真的 officecli 那組用的 fixture：全部假內容（測試程式自己產生）。
// 最小的 PPTX（不經 officecli 產生）：沒有在 officecli 1.0.169 上驗過，CI 第一次跑才知道收不收（DESIGN 第 11 節）。
import { crc32, deflateSync } from 'node:zlib';

const EMU = 9525;   // 1 CSS px
// srgbClr 的 val 是 6 位十六進位、不含 #；帶 # 或格式不對就拋錯（CI 曾因 # 讓底色無效而假紅）。
export const srgb = v => {
  if (!/^[0-9A-Fa-f]{6}$/.test(v)) throw new Error(`srgbClr 要 6 位十六進位、不含 #：${JSON.stringify(v)}`);
  return v;
};
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
export const RELTYPE = { image: `${REL}/image`, hyperlink: `${REL}/hyperlink`, oleObject: `${REL}/oleObject`, video: `${REL}/video`, svg: 'http://schemas.microsoft.com/office/2016/relationships/image' };

// 純色 RGB 的 PNG（8 bit、無濾波）。
export function png(w, h, [r, g, b]) {
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'latin1');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// 不壓縮的 zip（STORE）：本機、假內容用，不需要 zip 函式庫。
export function zip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6);
    lh.writeUInt16LE(0, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    parts.push(lh, nameBuf, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8);
    ch.writeUInt16LE(0, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, eocd]);
}

// 形狀（座標與尺寸是 CSS px）。
export const text = ({ id, x, y, w, h, value, lang = 'en-US', sz = 2400, color = '000000', font = 'Arial', fill, link }) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="t${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x * EMU}" y="${y * EMU}"/><a:ext cx="${w * EMU}" cy="${h * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill ? `<a:solidFill><a:srgbClr val="${srgb(fill)}"/></a:solidFill>` : '<a:noFill/>'}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"/><a:lstStyle/><a:p><a:r><a:rPr lang="${lang}" sz="${sz}"><a:solidFill><a:srgbClr val="${srgb(color)}"/></a:solidFill><a:latin typeface="${font}"/><a:ea typeface="${font}"/>${link ? `<a:hlinkClick r:id="${link}"/>` : ''}</a:rPr><a:t>${esc(value)}</a:t></a:r></a:p></p:txBody></p:sp>`;
// 矩形色塊。
export const rect = ({ id, x, y, w, h, fill }) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="r${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x * EMU}" y="${y * EMU}"/><a:ext cx="${w * EMU}" cy="${h * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${srgb(fill)}"/></a:solidFill></p:spPr></p:sp>`;
// 圖片：linked 為 true 用 r:link（連結圖片），否則 r:embed；svg 是 SVG 的關係 id（內嵌 SVG，點陣後備圖是 rid）。
export const pic = ({ id, x, y, w, h, rid, linked = false, svg }) => {
  const attr = linked ? `r:link="${rid}"` : `r:embed="${rid}"`;
  const ext = svg ? `<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svg}"/></a:ext></a:extLst>` : '';
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="p${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip ${attr}>${ext}</a:blip><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${x * EMU}" y="${y * EMU}"/><a:ext cx="${w * EMU}" cy="${h * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
};
// 連結的 OLE 物件（外部目標）。
export const ole = ({ id, x, y, w, h, rid }) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="o${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x * EMU}" y="${y * EMU}"/><a:ext cx="${w * EMU}" cy="${h * EMU}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj showAsIcon="1" progId="Excel.Sheet.12" r:id="${rid}"><p:link updateAutomatic="1"/></p:oleObj></a:graphicData></a:graphic></p:graphicFrame>`;
// 背景：embed 或 link（連結的背景圖）。
export const bgBlip = (rid, linked = false) => `<p:bg><p:bgPr><a:blipFill><a:blip ${linked ? 'r:link' : 'r:embed'}="${rid}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`;
// 背景：點陣後備圖＋SVG（asvg:svgBlip，照 PowerPoint 的結構）。
export const bgBlipSvg = (rid, svg) => `<p:bg><p:bgPr><a:blipFill><a:blip r:embed="${rid}"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svg}"/></a:ext></a:extLst></a:blip><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`;
export const bgSolid = color => `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${srgb(color)}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`;

// 一整份 PPTX：slides 每張 {shapes, bg, rels, hidden}，rels 是 [id, type, target, external]；media 是 {路徑: Buffer}（壓進 ppt/ 底下的絕對名）。
export function deck({ slides, media = {} }) {
  const count = slides.length;
  const slideRel = (id, type, target, external) => `<Relationship Id="${id}" Type="${type}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ''}/>`;
  const rels = body => `${XML}<Relationships xmlns="${PKG}">${body}</Relationships>`;
  const slideParts = slides.flatMap((s, i) => [
    { name: `ppt/slides/slide${i + 1}.xml`, data: Buffer.from(`${XML}<p:sld ${NS}${s.hidden ? ' show="0"' : ''}><p:cSld>${s.bg ?? ''}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${(s.shapes ?? []).join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`) },
    { name: `ppt/slides/_rels/slide${i + 1}.xml.rels`, data: Buffer.from(rels(slideRel('rId1', `${REL}/slideLayout`, '../slideLayouts/slideLayout1.xml') + (s.rels ?? []).map(r => slideRel(...r)).join(''))) },
  ]);
  const sldIds = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('');
  const presRels = [slideRel('rId1', `${REL}/slideMaster`, 'slideMasters/slideMaster1.xml'), ...slides.map((_, i) => slideRel(`rId${i + 2}`, `${REL}/slide`, `slides/slide${i + 1}.xml`)), slideRel(`rId${count + 2}`, `${REL}/theme`, 'theme/theme1.xml')];
  const emptyTree = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
  const mediaParts = Object.entries(media).map(([name, data]) => ({ name: `ppt/${name}`, data }));
  return zip([
    { name: '[Content_Types].xml', data: Buffer.from(`${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="svg" ContentType="image/svg+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}</Types>`) },
    { name: '_rels/.rels', data: Buffer.from(rels(slideRel('rId1', `${REL}/officeDocument`, 'ppt/presentation.xml'))) },
    { name: 'ppt/presentation.xml', data: Buffer.from(`${XML}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIds}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`) },
    { name: 'ppt/_rels/presentation.xml.rels', data: Buffer.from(rels(presRels.join(''))) },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: Buffer.from(`${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${emptyTree}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`) },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: Buffer.from(rels(slideRel('rId1', `${REL}/slideLayout`, '../slideLayouts/slideLayout1.xml') + slideRel('rId2', `${REL}/theme`, '../theme/theme1.xml'))) },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: Buffer.from(`${XML}<p:sldLayout ${NS} type="blank"><p:cSld name="blank"><p:spTree>${emptyTree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`) },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: Buffer.from(rels(slideRel('rId1', `${REL}/slideMaster`, '../slideMasters/slideMaster1.xml'))) },
    { name: 'ppt/theme/theme1.xml', data: Buffer.from(THEME) },
    ...slideParts,
    ...mediaParts,
  ]);
}

const color = v => `<a:srgbClr val="${srgb(v)}"/>`;
const THEME = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="t"><a:themeElements><a:clrScheme name="c"><a:dk1>${color('000000')}</a:dk1><a:lt1>${color('FFFFFF')}</a:lt1><a:dk2>${color('1F2937')}</a:dk2><a:lt2>${color('F3F4F6')}</a:lt2><a:accent1>${color('2563EB')}</a:accent1><a:accent2>${color('DC2626')}</a:accent2><a:accent3>${color('16A34A')}</a:accent3><a:accent4>${color('CA8A04')}</a:accent4><a:accent5>${color('9333EA')}</a:accent5><a:accent6>${color('0891B2')}</a:accent6><a:hlink>${color('0563C1')}</a:hlink><a:folHlink>${color('954F72')}</a:folHlink></a:clrScheme><a:fontScheme name="f"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="x"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes, } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32 } from 'node:zlib';
import { foldAscii, readZip, writeZip } from './zip.mjs';
import { decodeEntities, renderPdf, tool } from './pdf.mjs';

// PPTX（DESIGN 第 8 節）：檢查並重寫 zip（關係檔、有外部參照的 SVG），用 soffice 轉 PDF，之後走 renderPdf。
// checkPptx 是純函式，不起任何工具；convertPptx 只轉檔，不做檢查。
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const SOFFICE_MS = 120000;
const MAX_RELS = 1024 * 1024, MAX_RELS_TOTAL = 10 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const fail = message => { throw new Error(message); };
const ATTR_NAMES = new Set(['Id', 'Type', 'Target', 'TargetMode']);
const REGISTRY = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Inet/Settings"><prop oor:name="ooInetProxyType" oor:op="fuse"><value>2</value></prop></item>
<item oor:path="/org.openoffice.Inet/Settings"><prop oor:name="ooInetHTTPProxyName" oor:op="fuse"><value>127.0.0.1</value></prop></item>
<item oor:path="/org.openoffice.Inet/Settings"><prop oor:name="ooInetHTTPProxyPort" oor:op="fuse"><value>9</value></prop></item>
<item oor:path="/org.openoffice.Inet/Settings"><prop oor:name="ooInetHTTPSProxyName" oor:op="fuse"><value>127.0.0.1</value></prop></item>
<item oor:path="/org.openoffice.Inet/Settings"><prop oor:name="ooInetHTTPSProxyPort" oor:op="fuse"><value>9</value></prop></item>
<item oor:path="/org.openoffice.Inet/Settings"><prop oor:name="ooInetFTPProxyName" oor:op="fuse"><value>127.0.0.1</value></prop></item>
<item oor:path="/org.openoffice.Inet/Settings"><prop oor:name="ooInetFTPProxyPort" oor:op="fuse"><value>9</value></prop></item>
<item oor:path="/org.openoffice.Inet/Settings"><prop oor:name="ooInetNoProxy" oor:op="fuse"><value></value></prop></item>
</oor:items>
`;

// 關係檔：UTF-8（可有 BOM），不是 UTF-16、不含 NUL。
function utf8Text(bytes) {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) fail('關係檔是 UTF-16');
  if (bytes.includes(0)) fail('關係檔含 NUL（不是 UTF-8）');
  let text;
  try { text = utf8.decode(bytes); } catch { fail('關係檔不是合法 UTF-8'); }
  return text.replace(/^\uFEFF/, '');
}

// 屬性值：字元參照只解一次；不合法的 & 直接拒。
function attrValue(raw) {
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(raw)) fail('關係檔屬性含不合法的 &');
  return decodeEntities(raw);
}

// 嚴格解析關係檔：只收 <Relationships xmlns=套件命名空間> 底下不帶前綴的 <Relationship>（自閉合或空的成對標籤）。
function parseRels(text) {
  const s = text;
  let i = 0;
  const skipWs = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  if (s.startsWith('<?xml')) {
    const end = s.indexOf('?>');
    if (end < 0) fail('關係檔的 XML 宣告不完整');
    i = end + 2;
  }
  skipWs();
  const head = /<Relationships xmlns=(?:"([^"<]*)"|'([^'<]*)')\s*(\/?)>/y;
  head.lastIndex = i;
  const h = head.exec(s);
  if (!h) fail('關係檔格式不對');
  if ((h[1] ?? h[2]) !== PKG_NS) fail('關係檔的命名空間不對');
  i = head.lastIndex;
  const rels = [];
  if (h[3] !== '/') {
    const tag = /<Relationship((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
    for (;;) {
      skipWs();
      if (s.startsWith('</Relationships>', i)) { i += '</Relationships>'.length; break; }
      tag.lastIndex = i;
      const t = tag.exec(s);
      if (!t) fail('關係檔格式不對（不認得的元素或寫法）');
      i = tag.lastIndex;
      if (t[2] !== '/') {
        if (!s.startsWith('</Relationship>', i)) fail('關係檔格式不對（Relationship 不是空的）');
        i += '</Relationship>'.length;
      }
      rels.push(relAttrs(t[1] ?? ''));
    }
  }
  skipWs();
  if (i !== s.length) fail('關係檔結尾有多餘內容');
  return rels;
}

// 一個 <Relationship> 的屬性：只有 Id、Type、Target、TargetMode，不重複，單雙引號皆可；字元集照 DESIGN。
function relAttrs(group) {
  const parts = [...group.matchAll(/\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g)];
  if (parts.map(p => p[0]).join('') !== group) fail('關係檔屬性格式不對');
  const out = {};
  for (const p of parts) {
    const name = p[1];
    if (!ATTR_NAMES.has(name)) fail('關係檔有不認得的屬性');
    if (name in out) fail('關係檔屬性重複');
    out[name] = attrValue(p[2] ?? p[3]);
  }
  if (out.Id === undefined || out.Type === undefined || out.Target === undefined) fail('關係缺 Id、Type 或 Target');
  if (!/^[A-Za-z0-9_.-]+$/.test(out.Id)) fail('關係 Id 含字元集外的字');
  if (!/^[A-Za-z0-9:/._#-]+$/.test(out.Type)) fail('關係 Type 含字元集外的字');
  if (out.TargetMode !== undefined && out.TargetMode !== 'External' && out.TargetMode !== 'Internal') fail('TargetMode 不是 External 或 Internal');
  return out;
}

// Internal 的 Target：解一次 %XX（照 UTF-8），ASCII 只含 A-Za-z0-9 ._~#/-（空白可），首尾不是空白、不以 // 開頭，不含 : \ % &。只驗證，寫出時用原字串。
function checkInternalTarget(target) {
  let decoded;
  try { decoded = decodeURIComponent(target); } catch { fail('Target 的 %XX 不是合法 UTF-8'); }
  for (const ch of decoded) {
    const code = ch.codePointAt(0);
    if (code < 0x80) {
      if (!/[A-Za-z0-9 ._~#/-]/.test(ch)) fail('Target 含不允許的字元');
    } else if (code < 0xa0) fail('Target 含控制字元');
  }
  if (decoded !== decoded.trim()) fail('Target 首尾有空白');
  if (decoded.startsWith('//')) fail('Target 以 // 開頭');
  if (/[:\\%&]/.test(decoded)) fail('Target 含 : \\ % &');
  return decoded;
}

// 相對來源部件的目錄解析；跑出套件根就拒。target 可能帶 #fragment，查部件時去掉。
function resolvePart(dir, target) {
  const clean = target.split('#')[0];
  const out = clean.startsWith('/') ? [] : dir.split('/').filter(Boolean);
  for (const seg of clean.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) fail('Target 跑出套件根');
      out.pop();
    } else out.push(seg);
  }
  return out.join('/');
}

// Internal 的 Target 解到套件內的部件：每一個都要過（含非圖片）；含非 ASCII 的，解析後要和某個 zip 項目名完全相同。
function internalPart(dir, target, names) {
  const decoded = checkInternalTarget(target);
  const part = resolvePart(dir, decoded);
  if (/[^\x00-\x7f]/.test(decoded) && !names.has(part)) fail('Target 指到的項目不在套件裡');
  return part;
}

// 關係檔所在的來源部件目錄：ppt/slides/_rels/slide1.xml.rels → ppt/slides/；_rels/.rels → 根。
function sourceDir(relsName) {
  const i = relsName.lastIndexOf('_rels/');
  return i <= 0 ? '' : relsName.slice(0, i);
}

// 圖片是不是 SVG，而且寫了外部參照（DESIGN 第 8 節「SVG 清空」）。
// 先跳過 BOM、拿掉 NUL；第一個非空白是 < 且含 <svg（或 <前綴:svg）才算 SVG。之後解一次字元參照再看：
// 外部實體（含參數實體，名稱後是 SYSTEM 或 PUBLIC）、@import、href 值不是 # 或非 svg 的 data:image/、url( 之後不是 #。
// DOCTYPE 自己的 SYSTEM／PUBLIC 不算。
function svgText(buf) {
  let start = 0;
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) start = 3;
  else if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) start = 2;
  return Buffer.from(buf.subarray(start).filter(b => b !== 0)).toString('utf8');
}
function svgHasExternal(buf) {
  const text = svgText(buf);
  if (!/^\s*</.test(text) || !/<(?:[^\s<>/:]+:)?svg[\s/>]/i.test(text)) return false;
  const t = decodeEntities(text);
  if (/<!ENTITY\s+(?:%\s+)?[^\s>]+\s+(?:SYSTEM|PUBLIC)\b/i.test(t)) return true;
  if (/@import/i.test(t)) return true;
  for (const m of t.matchAll(/(?:^|[\s<"';])(?:[\w.-]+:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const v = (m[1] ?? m[2]).trim();
    if (!(v.startsWith('#') || /^data:image\/(?!svg)/i.test(v))) return true;
  }
  for (const m of t.matchAll(/url\(\s*["']?\s*(.?)/gi)) {
    if (m[1] !== '#') return true;
  }
  return false;
}

// 一條關係的處理：外部網址與 ppaction 一律換成 about:blank；只有超連結的外部關聯不算 blocked。
function rewriteRel(rel, dir, names) {
  if (rel.Target.toLowerCase().startsWith('ppaction://')) return { rel: { ...rel, Target: 'about:blank', TargetMode: 'External' }, blocked: false };
  if (rel.TargetMode === 'External') {
    return { rel: { ...rel, Target: 'about:blank', TargetMode: 'External' }, blocked: !rel.Type.endsWith('/hyperlink') };
  }
  internalPart(dir, rel.Target, names);
  return { rel, blocked: false };
}

function relsXml(rels) {
  const e = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PKG_NS}">${rels.map(r => `\n<Relationship Id="${e(r.Id)}" Type="${e(r.Type)}" Target="${e(r.Target)}"${r.TargetMode ? ` TargetMode="${e(r.TargetMode)}"` : ''}/>`).join('')}\n</Relationships>\n`;
}

const sameRels = (a, b) => a.length === b.length && a.every((r, i) => r.Id === b[i].Id && r.Type === b[i].Type && r.Target === b[i].Target && r.TargetMode === b[i].TargetMode);

// 檢查並重寫 PPTX。回傳 {zip（重打包的 zip）, blocked}；不合就拋錯（訊息不引用檔案內容）。
export function checkPptx(bytes) {
  const entries = readZip(bytes);
  const names = new Set(entries.map(e => e.name));
  const folded = new Map(entries.map(e => [foldAscii(e.name), e]));
  if (!names.has('[Content_Types].xml') || !names.has('ppt/presentation.xml')) fail('缺 [Content_Types].xml 或 ppt/presentation.xml');
  let blocked = false;
  let relsBytes = 0;
  const rewritten = new Map();
  const imageTargets = [];
  for (const entry of entries) {
    if (!entry.name.toLowerCase().endsWith('.rels')) continue;
    if (entry.data.length > MAX_RELS) fail('關係檔超過 1 MB');
    relsBytes += entry.data.length;
    if (relsBytes > MAX_RELS_TOTAL) fail('關係檔合計超過 10 MB');
    const rels = parseRels(utf8Text(entry.data));
    const dir = sourceDir(entry.name);
    const out = rels.map(rel => {
      const { rel: next, blocked: b } = rewriteRel(rel, dir, names);
      if (b) blocked = true;
      if (rel.Type.endsWith('/image') && !rel.Target.toLowerCase().startsWith('ppaction://') && rel.TargetMode !== 'External') {
        // 原始寫法與解一次後的寫法都要找：字面帶 %20 的項目名也要對得上。
        imageTargets.push(resolvePart(dir, rel.Target), resolvePart(dir, decodeURIComponent(rel.Target)));
      }
      return next;
    });
    // 寫出後用同一個解析器讀回，對不上就拒。
    const text = relsXml(out);
    if (!sameRels(parseRels(text), out)) fail('關係檔寫出後讀回不一致');
    rewritten.set(entry.name, Buffer.from(text, 'utf8'));
  }
  // 查找：ASCII 字母不分大小寫（其他字元逐一相同）。
  const cleared = new Set();
  for (const part of new Set(imageTargets)) {
    const entry = folded.get(foldAscii(part));
    if (entry && svgHasExternal(entry.data)) cleared.add(entry.name);
  }
  if (cleared.size > 0) blocked = true;
  const out = entries.map(entry => {
    if (rewritten.has(entry.name)) {
      const data = rewritten.get(entry.name);
      return { name: entry.name, method: 0, crc: crc32(data), size: data.length, data };
    }
    if (cleared.has(entry.name)) return { name: entry.name, method: 0, crc: 0, size: 0, data: Buffer.alloc(0) };
    return { name: entry.name, method: entry.method, crc: entry.crc, size: entry.size, data: entry.raw };
  });
  return { zip: writeZip(out), blocked };
}

// 轉 PDF：工作資料夾裡開子資料夾（0700），input.pptx 與 profile 都在裡面；參數固定，原檔名不進指令列。
// 只轉檔，不做檢查；呼叫前要先 checkPptx。
export async function convertPptx(bytes, { workDir, signal } = {}) {
  if (workDir === undefined) fail('PPTX 需要工作資料夾');
  const dir = path.join(workDir, `pptx-${randomBytes(6).toString('hex')}`);
  mkdirSync(dir, { mode: 0o700 });
  const input = path.join(dir, 'input.pptx');
  writeFileSync(input, bytes, { flag: 'wx', mode: 0o600 });
  const profile = path.join(dir, 'profile');
  mkdirSync(path.join(profile, 'user'), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(profile, 'user', 'registrymodifications.xcu'), REGISTRY, { flag: 'wx', mode: 0o600 });
  const args = [
    `-env:UserInstallation=${pathToFileURL(profile).href}`, '--headless', '--norestore', '--nolockcheck', '--nodefault', '--nofirststartwizard',
    '--infilter=Impress MS PowerPoint 2007 XML',
    '--convert-to', 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}',
    '--outdir', dir, input,
  ];
  // 測試用 REDPEN_RENDER_TIMEOUT_MS 改短（同 PDF）。
  const totalMs = Number(process.env.REDPEN_RENDER_TIMEOUT_MS || SOFFICE_MS);
  const code = await tool('soffice', args, { timeoutMs: totalMs, signal, totalMs });
  if (code === null) fail('soffice 被中途結束');
  if (code !== 0) fail(`soffice 轉不了這個 PPTX（結束碼 ${code}）（可能檔案損壞）`);
  const pdfPath = path.join(dir, 'input.pdf');
  const pdf = existsSync(pdfPath) ? readFileSync(pdfPath) : null;
  if (!pdf || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') fail('soffice 轉不了這個 PPTX（沒有產生 PDF）');
  return pdf;
}

// 轉一個 PPTX：snap.packed 是 index 的 check 已經檢查過的結果，沒有就自己檢查。
export async function renderPptx(snap, { workDir, signal } = {}) {
  let packed = snap.packed;
  snap.packed = undefined;
  if (!packed) packed = checkPptx(snap.data);
  const pdf = await convertPptx(packed.zip, { workDir, signal });
  const out = await renderPdf({ data: pdf }, { workDir, signal });
  return { ...out, kind: 'pptx', warnings: [...(packed.blocked ? ['external_blocked'] : []), ...out.warnings] };
}

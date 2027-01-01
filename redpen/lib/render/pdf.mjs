import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { runTool } from './run.mjs';

// PDF 轉換（DESIGN 第 8 節）：poppler 的 pdftotext 取文字框、pdftoppm 出每頁 PNG；不用 Chrome。
// 解析（parseBbox、placePage）是純函式，不需要 poppler 就能測。
export const MAX_PAGES = 100;
const NAME_MAX = 501;              // 元素文字最多 501 碼點（同 page.mjs）
const RATIO_TOLERANCE = 0.01;      // 圖文長寬比差超過 1% 就不信這一頁的文字框
const TOTAL_MS = 120000;           // 每個 PDF 兩個子行程合計 120 秒（測試用 REDPEN_RENDER_TIMEOUT_MS 改短）
const TOOL_ENV = { pdftotext: 'REDPEN_PDFTOTEXT', pdftoppm: 'REDPEN_PDFTOPPM', soffice: 'REDPEN_SOFFICE' };
const INSTALL = 'PDF 需要 poppler（pdftotext、pdftoppm）：macOS 用 brew install poppler；Linux 用套件管理員裝 poppler-utils；也可以用 REDPEN_PDFTOTEXT、REDPEN_PDFTOPPM 指定路徑';
const POPPLER_FOR_PPTX = 'PPTX 需要 poppler（pdftotext、pdftoppm）：macOS 用 brew install poppler；Linux 用套件管理員裝 poppler-utils；也可以用 REDPEN_PDFTOTEXT、REDPEN_PDFTOPPM 指定路徑';
const SOFFICE_INSTALL = 'PPTX 需要 LibreOffice（soffice）：macOS 用 brew install --cask libreoffice；Linux 用套件管理員裝 libreoffice-impress；也可以用 REDPEN_SOFFICE 指定路徑';
const HELP = { pdftotext: INSTALL, pdftoppm: INSTALL, soffice: SOFFICE_INSTALL };

// 一次解碼，不二次解：&amp;lt; 解成 &lt;，不解成 <（C-104）。
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function decodeEntities(text) {
  return text.replace(/&(?:(amp|lt|gt|quot|apos)|#(\d+)|#x([0-9a-fA-F]+));/g, (whole, name, dec, hex) => {
    if (name) return NAMED[name];
    const code = dec !== undefined ? Number(dec) : parseInt(hex, 16);
    if (!Number.isSafeInteger(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
    return String.fromCodePoint(code);
  });
}
const attrs = tag => Object.fromEntries([...tag.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
const cap = text => { const t = text.trim(); return t === '' ? null : [...t].slice(0, NAME_MAX).join(''); };

// 解析 pdftotext -bbox-layout 的輸出：每頁的寬高（未旋轉）與區塊、行、字。座標是旋轉後的框、字的文字已解碼。
export function parseBbox(html) {
  return [...html.matchAll(/<page\b([^>]*)>([\s\S]*?)<\/page>/g)].map(([, pageAttrs, body]) => {
    const page = attrs(pageAttrs);
    const blocks = [...body.matchAll(/<block\b([^>]*)>([\s\S]*?)<\/block>/g)].map(([, blockAttrs, blockBody]) => ({
      box: attrs(blockAttrs),
      lines: [...blockBody.matchAll(/<line\b([^>]*)>([\s\S]*?)<\/line>/g)].map(([, lineAttrs, lineBody]) => ({
        box: attrs(lineAttrs),
        words: [...lineBody.matchAll(/<word\b([^>]*)>([^<]*)<\/word>/g)].map(([, wordAttrs, text]) => ({ box: attrs(wordAttrs), text: decodeEntities(text) })),
      })),
    }));
    return { width: Number(page.width), height: Number(page.height), blocks };
  });
}

// 寬高比：兩個方向各算與 PNG 的相對差，取較小者；相等時取原方向。差超過 1% 的頁沒有元素（H1、L7）。
// 座標系是旋轉後的（design-87 第 5 點）：對調時座標的寬是頁的高，反之亦然。
export function placePage(page, { width: pngW, height: pngH }) {
  const aspect = pngW / pngH;
  const direct = Math.abs(page.width / page.height - aspect) / aspect;
  const swapped = Math.abs(page.height / page.width - aspect) / aspect;
  const swap = swapped < direct;
  if (Math.min(direct, swapped) > RATIO_TOLERANCE) return [];
  const coordW = swap ? page.height : page.width;
  const coordH = swap ? page.width : page.height;
  const sx = pngW / coordW, sy = pngH / coordH;
  const toBox = box => {
    const x0 = Math.min(Math.max(Number(box.xMin) * sx, 0), pngW), x1 = Math.min(Math.max(Number(box.xMax) * sx, 0), pngW);
    const y0 = Math.min(Math.max(Number(box.yMin) * sy, 0), pngH), y1 = Math.min(Math.max(Number(box.yMax) * sy, 0), pngH);
    const x = Math.floor(x0), y = Math.floor(y0), w = Math.ceil(x1) - x, h = Math.ceil(y1) - y;
    return w >= 1 && h >= 1 ? { x, y, w, h } : null;
  };
  const items = [];
  let lineNo = 0;
  page.blocks.forEach((block, bi) => {
    const blockBox = toBox(block.box);
    if (!blockBox) return;   // 區塊框不合規則：連它的行一起不要
    const id = `b${bi + 1}`;
    const lines = block.lines.map(line => ({ ...line, seq: ++lineNo })).map(line => ({ line, box: toBox(line.box) })).filter(({ box }) => box);
    items.push({ id, box: blockBox, parent: null, text: cap(block.lines.map(line => line.words.map(w => w.text).join(' ')).join(' ')), line: null });
    for (const { line, box } of lines) {
      items.push({ id: `${id}-l${line.seq}`, box, parent: id, text: cap(line.words.map(w => w.text).join(' ')), line: null });
    }
  });
  return items;
}

// PNG 檔頭的寬高（長度與簽名不對就拋錯）。
export function pngSize(bytes) {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('不是 PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// 輸出資料夾裡的 PNG 名稱：page-<數字>.png，編號必須恰好是 1～n 各一個（少、多、跳號都拒絕）。回傳 第 k 頁 → 檔名。
export function pngNames(names, n) {
  const byPage = new Map();
  for (const name of names) {
    const m = /^page-(\d+)\.png$/.exec(name);
    if (!m) throw new Error('pdftoppm 的輸出檔名不對');
    const k = Number(m[1]);
    if (byPage.has(k)) throw new Error('pdftoppm 的輸出頁號重複');
    byPage.set(k, name);
  }
  if (byPage.size !== n || [...byPage.keys()].some(k => k < 1 || k > n)) throw new Error('pdftoppm 的輸出頁數和 PDF 頁數不符');
  return byPage;
}

const toolBin = name => process.env[TOOL_ENV[name]] || name;
// 起工具，回傳結束碼（null 表示被訊號結束）。失敗的訊息不含工具的輸出；指出工具名與怎麼裝。結束碼由呼叫端判斷。
export async function tool(name, args, { timeoutMs, signal, totalMs, install }) {
  try { return (await runTool(toolBin(name), args, { timeoutMs, signal })).code; }
  catch (error) {
    if (error.code === 'TOOL_ABORTED') throw error;
    if (error.code === 'TOOL_TIMEOUT') throw new Error(`轉檔逾時（超過 ${Math.round(totalMs / 1000)} 秒）`);
    if (error.code === 'ENOENT' || error.code === 'EACCES') throw new Error(`找不到 ${name}（${install ?? HELP[name]}）`);
    throw new Error(`無法執行 ${name}`);
  }
}

// 轉一個 PDF 檔。workDir 必給（redpen 建、轉完就收）；轉換器不自己建。source 是 'pptx' 時，頁數與 poppler 的訊息改說投影片（PPTX 是先轉成 PDF 才到這裡）。
export async function renderPdf(snap, { workDir, signal, source } = {}) {
  const install = source === 'pptx' ? POPPLER_FOR_PPTX : undefined;
  if (workDir === undefined) throw new Error('PDF 需要工作資料夾');
  const totalMs = Number(process.env.REDPEN_RENDER_TIMEOUT_MS || TOTAL_MS);
  const deadline = Date.now() + totalMs;
  // 每個檔一個子資料夾（0700，mkdir 不帶 recursive）；輸入與輸出都用固定檔名，原檔名不進指令列。
  const dir = path.join(workDir, `pdf-${randomBytes(6).toString('hex')}`);
  mkdirSync(dir, { mode: 0o700 });
  const input = path.join(dir, 'input.pdf');
  writeFileSync(input, snap.data, { flag: 'wx', mode: 0o600 });
  const bbox = path.join(dir, 'bbox.html');
  const prefix = path.join(dir, 'page');
  const run = async (name, args) => {
    const code = await tool(name, args, { timeoutMs: deadline - Date.now(), signal, totalMs, install });
    if (code === null) throw new Error(`${name} 被中途結束`);
    if (code !== 0) throw new Error(`${name} 讀不了這個 PDF（結束碼 ${code}）（可能有密碼或檔案損壞）`);
  };
  await run('pdftotext', ['-bbox-layout', '-cropbox', '-l', String(MAX_PAGES + 1), input, bbox]);
  let pages;
  try { pages = parseBbox(readFileSync(bbox, 'utf8')); }
  catch { throw new Error('pdftotext 沒有給出頁面'); }
  if (pages.length === 0) throw new Error('pdftotext 沒有給出頁面');
  if (pages.length > MAX_PAGES) throw new Error(source === 'pptx' ? `投影片最多 ${MAX_PAGES} 張（超過就拒絕）` : `超過 ${MAX_PAGES} 頁（PDF 最多 ${MAX_PAGES} 頁）`);
  await run('pdftoppm', ['-png', '-scale-to', '2000', '-cropbox', input, prefix]);
  const names = pngNames(readdirSync(dir).filter(name => name.endsWith('.png')), pages.length);
  let noText = false;
  const out = pages.map((page, k) => {
    const png = readFileSync(path.join(dir, names.get(k + 1)));
    let size;
    try { size = pngSize(png); }
    catch { throw new Error('pdftoppm 的輸出不是 PNG'); }
    const items = placePage(page, size);
    if (items.length === 0) noText = true;
    return { width: size.width, height: size.height, tiles: [{ png, y: 0, height: size.height }], items };
  });
  return { kind: 'pdf', type: 'image/png', warnings: noText ? ['no_text_layer'] : [], pages: out };
}

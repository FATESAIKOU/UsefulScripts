import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { runTool } from './run.mjs';
import { COLLECT, SCALE, checkItems, openPage, segmentMs, withTimeout } from './page.mjs';

// PPTX 轉換（DESIGN 第 8 節「PPTX」）：officecli 把整份檔轉成一份 HTML，隔離分頁裡一張投影片拍一頁。
// 不解析 zip、不用 LibreOffice；版面是 officecli 排的。
export const MAX_SLIDES = 100;
const TOOL_MS = 120000;                  // officecli 轉檔 120 秒（測試用 REDPEN_RENDER_TIMEOUT_MS 改短，同 PDF）
// 整份 HTML 以 base64 放進一則 CDP 訊息，超過約 75 MiB 會斷線（實測 74 可、76 不行），所以上限是 70 MiB。
const MAX_HTML = 70 * 1024 * 1024;
const MAX_SIDE = 5400;                   // 投影片邊長（CSS px）在 1～5400 之間
const INSTALL = 'PPTX 需要它：brew install officecli 或 npm install -g @officecli/officecli；也可以用 REDPEN_OFFICECLI 指定路徑';
const UNREADABLE = 'officecli 的輸出讀不懂（在 officecli 1.0.169 測過）';
const ROOT = '.main > .slide-container[data-redpen] > .slide-wrapper > .slide';

// 拍圖前的樣式（DESIGN 第 8 節「PPTX」）：只留投影片，蓋過 officecli 的縮放（!important 蓋得掉 inline transform 與 wrapper 尺寸）。
const HIDE_CSS = [
  '.sidebar,.sidebar-toggle,.toggle-zone,.page-counter,.slide-label,.slide-notes,.file-title{display:none!important}',
  'html,body{margin:0!important;padding:0!important;display:block!important;height:auto!important;overflow:visible!important;background:#fff!important}',
  '.main{display:block!important;margin:0!important;padding:0!important;overflow:visible!important}',
  '.main>.slide-container{display:none!important}',
  '.main>.slide-container[data-redpen]{display:block!important;margin:0!important;padding:0!important}',
  '.slide-container[data-redpen]>.slide-wrapper{display:block!important;width:auto!important;height:auto!important;margin:0!important}',
  '.slide-container[data-redpen]>.slide-wrapper>.slide{transform:none!important;margin:0!important;box-shadow:none!important;border-radius:0!important}',
].join('\n');

// 日文字型別名（DESIGN 第 8 節「PPTX」）：每個名字各一組 400、700；自己的名字放第一個，機器上真的有就不被蓋掉。
const MINCHO = {
  names: ['游明朝', 'Yu Mincho', 'ＭＳ 明朝', 'ＭＳ Ｐ明朝', 'MS Mincho', 'MS PMincho'],
  regular: ['YuMin-Medium', 'HiraMinProN-W3'],
  bold: ['YuMin-Demibold', 'HiraMinProN-W6'],
};
const GOTHIC = {
  names: ['游ゴシック', '游ゴシック Light', '游ゴシック Medium', 'Yu Gothic', 'Yu Gothic Light', 'Yu Gothic Medium', 'Yu Gothic UI', 'ＭＳ ゴシック', 'ＭＳ Ｐゴシック', 'MS Gothic', 'MS PGothic', 'メイリオ', 'Meiryo'],
  regular: ['YuGo-Medium', 'HiraKakuProN-W3'],
  bold: ['YuGo-Bold', 'HiraKakuProN-W6'],
};
const face = (family, weight, sources) => `@font-face{font-family:${JSON.stringify(family)};font-weight:${weight};src:${sources.map(s => `local(${JSON.stringify(s)})`).join(',')}}`;
export function fontAliasCss() {
  const rules = [];
  for (const { names, regular, bold } of [MINCHO, GOTHIC]) {
    for (const name of names) {
      rules.push(face(name, 400, [name, ...regular]));
      rules.push(face(name, 700, [`${name} Bold`, ...bold]));
    }
  }
  return rules.join('\n');
}

// officecli 的 HTML 裡投影片容器的序號必須是 1～N 依序；沒有、跳號都讀不懂；超過 100 張在拍任何一張之前就擋。回傳 N。
export function slideCount(html) {
  const numbers = [...html.matchAll(/<div class="slide-container" data-slide="(\d+)"/g)].map(m => Number(m[1]));
  if (numbers.length === 0 || numbers.some((n, i) => n !== i + 1)) throw new Error(UNREADABLE);
  if (numbers.length > MAX_SLIDES) throw new Error(`投影片最多 ${MAX_SLIDES} 張`);
  return numbers.length;
}

// 起 officecli（DESIGN 第 8 節「PPTX」）：參數固定，原檔名不進指令列；工具的輸出不進錯誤訊息。
async function convert(input, out, dir, { timeoutMs, signal, totalMs }) {
  let outcome;
  try {
    // 含路徑分隔的相對路徑照執行指令時的資料夾解析（起行程時 cwd 已是工作資料夾）；單純的名字照舊走 PATH。
    const bin = process.env.REDPEN_OFFICECLI || 'officecli';
    outcome = await runTool(bin.includes(path.sep) ? path.resolve(bin) : bin, ['view', input, 'html', '-o', out], {
      timeoutMs, signal, cwd: dir, env: { OFFICECLI_SKIP_UPDATE: '1', OFFICECLI_NO_AUTO_RESIDENT: '1' },
    });
  } catch (error) {
    if (error.code === 'TOOL_ABORTED') throw error;
    if (error.code === 'TOOL_TIMEOUT') throw new Error(`轉檔逾時（超過 ${Math.round(totalMs / 1000)} 秒）`);
    if (error.code === 'ENOENT' || error.code === 'EACCES') throw new Error(`找不到 officecli（${INSTALL}）`);
    throw new Error('無法執行 officecli');
  }
  if (outcome.code === null) throw new Error('officecli 被中途結束');
  if (outcome.code !== 0) throw new Error(`officecli 讀不了這個 PPTX（結束碼 ${outcome.code}）（可能有密碼或檔案損壞；也可以匯出成 PDF 再開）`);
}

// 輸出的 HTML：要在，而且先看大小再讀（超過上限不進記憶體）。
function readOutput(out) {
  let size;
  try { size = statSync(out).size; } catch { throw new Error(UNREADABLE); }
  if (size > MAX_HTML) throw new Error('這份簡報太大（轉成網頁超過 70 MiB），請匯出成 PDF 再開');
  return readFileSync(out);
}

// 數值是不是能當投影片的邊長（整數、1～5400）。
const validSide = v => Number.isInteger(v) && v >= 1 && v <= MAX_SIDE;

// 拍圖前的樣式與結構（獨立世界裡執行）。
const INJECT = `(() => { for (const css of ${JSON.stringify([HIDE_CSS, fontAliasCss()])}) { const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style); } })()`;
// 每個容器：data-slide 要等於它的序號，裡面要有 .slide。
const STRUCTURE = `[...document.querySelectorAll('.main > .slide-container')].map((c, k) => c.dataset.slide === String(k + 1) && c.querySelector(':scope > .slide-wrapper > .slide') !== null)`;
// 第 k 張：標成 data-redpen（同時只有一張），回傳設計尺寸。
const SELECT = k => `(() => {
  document.querySelectorAll('[data-redpen]').forEach(el => el.removeAttribute('data-redpen'));
  scrollTo(0, 0);
  const container = document.querySelectorAll('.main > .slide-container')[${k - 1}];
  container.setAttribute('data-redpen', '');
  const slide = container.querySelector(':scope > .slide-wrapper > .slide');
  return [slide.offsetWidth, slide.offsetHeight];
})()`;
// 拍之前：圖改成立即載入並等解碼；空的公式照 officecli 自己的後備（文字填 data-formula）；字型與兩個畫格。
const PREP = `(async () => {
  const slide = document.querySelector(${JSON.stringify(ROOT)});
  for (const img of slide.querySelectorAll('img')) { img.loading = 'eager'; await img.decode().catch(() => {}); }
  for (const el of slide.querySelectorAll('.katex-formula:not(.katex-rendered)')) {
    if (el.textContent.trim() !== '') continue;
    el.textContent = el.dataset.formula ?? '';
    el.style.fontFamily = 'monospace';
    el.style.color = '#666';
    el.classList.add('katex-rendered');
  }
  await document.fonts.ready;
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
})()`;
// 原點＝.slide 的框，換算和元素相同（×2、取 floor）。
const ORIGIN = `(() => { const r = document.querySelector(${JSON.stringify(ROOT)}).getBoundingClientRect(); return [Math.floor((r.left + scrollX) * 2), Math.floor((r.top + scrollY) * 2)]; })()`;
const UNSELECT = `document.querySelectorAll('[data-redpen]').forEach(el => el.removeAttribute('data-redpen'))`;

// 元素框減掉原點、夾進頁內；寬或高 <1 的丟掉。
function fit(items, [ox, oy], width, height) {
  const clamp = (v, max) => Math.min(Math.max(v, 0), max);
  return items.flatMap(item => {
    const x0 = clamp(item.box.x - ox, width), x1 = clamp(item.box.x + item.box.w - ox, width);
    const y0 = clamp(item.box.y - oy, height), y1 = clamp(item.box.y + item.box.h - oy, height);
    const box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    return box.w >= 1 && box.h >= 1 ? [{ ...item, box }] : [];
  });
}

// 轉一個 PPTX 檔。workDir 必給（redpen 建、轉完就收）；轉換器不自己建。
export async function renderPptx(browser, snap, { workDir, signal } = {}) {
  if (workDir === undefined) throw new Error('PPTX 需要工作資料夾');
  const totalMs = Number(process.env.REDPEN_RENDER_TIMEOUT_MS || TOOL_MS);
  // 每個檔一個子資料夾（0700，mkdir 不帶 recursive）；輸入與輸出都用固定檔名，原檔名不進指令列。
  const dir = path.join(workDir, `pptx-${randomBytes(6).toString('hex')}`);
  mkdirSync(dir, { mode: 0o700 });
  const input = path.join(dir, 'input.pptx');
  writeFileSync(input, snap.data, { flag: 'wx', mode: 0o600 });
  const out = path.join(dir, 'out.html');
  await convert(input, out, dir, { timeoutMs: totalMs, signal, totalMs });
  const html = readOutput(out);
  const slides = slideCount(html.toString('utf8'));
  const limit = segmentMs();
  const page = await openPage(browser, { main: { name: 'deck.html', bytes: html, type: 'text/html' }, folder: null });
  const { evaluate, send } = page;
  try {
    // 第 (1) 段：載入到檢查完輸出，有上限。
    await withTimeout((async () => {
      await page.load();
      await evaluate(INJECT);
      const structure = await evaluate(STRUCTURE);
      if (!Array.isArray(structure) || structure.length !== slides || !structure.every(Boolean)) throw new Error(UNREADABLE);
    })(), limit);
    // 第 (2) 段：每一張各自有上限。
    const pages = [];
    for (let k = 1; k <= slides; k++) {
      pages.push(await withTimeout((async () => {
        const [width, height] = await evaluate(SELECT(k));
        if (!validSide(width) || !validSide(height)) throw new Error(UNREADABLE);
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: SCALE, mobile: false });
        await evaluate(PREP);
        const origin = await evaluate(ORIGIN);
        const items = checkItems(await evaluate(`${COLLECT}("html", ${JSON.stringify(ROOT)})`));
        const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: origin[0] / SCALE, y: origin[1] / SCALE, width, height, scale: 1 } });
        await evaluate(UNSELECT);
        const pageWidth = width * SCALE, pageHeight = height * SCALE;
        return { width: pageWidth, height: pageHeight, tiles: [{ png: Buffer.from(shot.data, 'base64'), y: 0, height: pageHeight }], items: fit(items, origin, pageWidth, pageHeight) };
      })(), limit));
    }
    return { kind: 'pptx', type: 'image/png', warnings: [...page.warnings].sort(), pages };
  } finally {
    await page.close();
  }
}

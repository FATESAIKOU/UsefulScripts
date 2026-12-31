// #87 實作第一步：在 CI 的真 poppler 上驗 11 項（design-87 第一步）。這支是探針，送審前刪掉或改成正式測試。
// 結果都用 t.diagnostic 印出；不符設計假設也照樣印完，不中途停。每個工具呼叫都有時限。
// 假內容 PDF 由下面的程式產生，不放二進位檔。本機沒有 poppler：探針略過，只有 PDF 產生器的自我檢查會跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { mkdirSync, mkdtempSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REQUIRE = process.env.REDPEN_REQUIRE_ALL === '1';
const TOOL_MS = 60000;

// —— 假內容 PDF（程式產生）。Helvetica 是標準字型；fontName 可指定沒有嵌入的字型。——
function makePdf(pages, { encrypt = false, cropbox = false, badXref = false, font = 'Helvetica', mutate } = {}) {
  const objs = [];
  const add = body => { objs.push(body); return objs.length; };
  add(null); // 1 Catalog
  add(null); // 2 Pages
  const fontId = add(`<< /Type /Font /Subtype /Type1 /BaseFont /${font} >>`);
  const kids = [];
  for (const page of pages) {
    const texts = page.text ? [].concat(page.text) : [];
    const content = texts.map(t => `BT /F1 24 Tf ${t.x} ${t.y} Td (${t.str}) Tj ET`).join('\n');
    const contentId = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const [ox, oy] = page.origin ?? [0, 0];
    const media = `[${ox} ${oy} ${ox + page.w} ${oy + page.h}]`;
    const crop = cropbox && page.crop ? ` /CropBox [${page.crop.join(' ')}]` : '';
    const rotate = page.rotate ? ` /Rotate ${page.rotate}` : '';
    const pageId = add(`<< /Type /Page /Parent 2 0 R /MediaBox ${media}${crop}${rotate} /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    kids.push(`${pageId} 0 R`);
  }
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  let encrypted = '';
  if (encrypt) {
    const id = add(`<< /Filter /Standard /V 1 /R 2 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> /P -4 >>`);
    encrypted = ` /Encrypt ${id} 0 R`;
  }
  // 物件編號：1 Catalog、2 Pages、3 字型，之後每頁兩個：內容流（4+2i）、頁物件（5+2i）。mutate 可改任何物件的內容。
  if (mutate) mutate(objs);
  let out = '%PDF-1.4\n';
  const offsets = objs.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(badXref ? at + 7 : at).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${encrypted} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// 組裝 PDF：objs 第 i 項是物件 i+1 的內容（字串，每個字元一個位元組）。
function assemble(objs) {
  let out = '%PDF-1.4\n';
  const offsets = objs.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(at).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
// 一頁，裡面是一張內嵌的灰階大圖（Flate 壓縮；大部分白、中間一塊黑）。
function makeImagePdf(imgW, imgH) {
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

// —— 工具與輔助 ——
const have = name => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0;
// 缺工具：CI（REDPEN_REQUIRE_ALL=1）紅，本機略過。回傳 false 表示已略過。
function ready(t, names) {
  const missing = names.filter(name => !have(name));
  if (!missing.length) return true;
  if (REQUIRE) assert.fail(`缺工具：${missing.join(', ')}`);
  t.skip(`略過：沒有 ${missing.join(', ')}`);
  return false;
}
const diag = (t, label, value) => t.diagnostic(`[#87 探針] ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
const dirOf = () => mkdtempSync(path.join(tmpdir(), 'redpen-pdf-probe-'));
const write = (dir, name, data) => { const file = path.join(dir, name); writeFileSync(file, data); return file; };
function run(cmd, args, { timeout = TOOL_MS } = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status, signal: r.signal, timedOut: r.error?.code === 'ETIMEDOUT', stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
const vmHwm = pid => { try { const m = readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmHWM:\s+(\d+) kB/); return m ? Number(m[1]) : 0; } catch { return 0; } };
function childrenOf(pid) {
  const out = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      if (Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) === pid) out.push(Number(name));
    } catch {}
  }
  return out;
}
// 有 /usr/bin/time 用它的 %M（子行程最高 RSS）；沒有就抽樣 /proc 的 VmHWM。抽不到樣本 → peakKb 為 null，報告寫「沒量到」。
function timedRun(cmd, args, { timeout = 120000 } = {}) {
  const useTime = existsSync('/usr/bin/time');
  const timeFile = path.join(tmpdir(), `probe-time-${process.pid}-${Math.random().toString(36).slice(2)}.txt`);
  return new Promise(resolve => {
    const started = Date.now();
    const child = useTime
      ? spawn('/usr/bin/time', ['-f', '%M %e', '-o', timeFile, cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let samples = 0;
    let polled = 0;
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const poll = useTime ? null : setInterval(() => { samples++; polled = Math.max(polled, vmHwm(child.pid)); }, 20);
    const killer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('exit', (code, signal) => {
      if (poll) clearInterval(poll);
      clearTimeout(killer);
      let peakKb = null;
      let method = '沒量到';
      if (useTime) {
        try { peakKb = Number(readFileSync(timeFile, 'utf8').trim().split(/\s+/)[0]); method = '/usr/bin/time %M'; } catch {}
        try { rmSync(timeFile, { force: true }); } catch {}
      } else if (samples > 0 && polled > 0) { peakKb = polled; method = '/proc 抽樣'; }
      resolve({ code, signal, stdout, stderr, elapsedMs: Date.now() - started, peakKb, method, timedOut: signal === 'SIGKILL' });
    });
  });
}
// 同時看到的子行程數（抽樣）；只記錄，太快結束的行程可能漏掉。

function measure(cmd, args, { timeout = TOOL_MS } = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let peakKb = 0;
    let maxChildren = 0;
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const poll = setInterval(() => {
      peakKb = Math.max(peakKb, vmHwm(child.pid));
      maxChildren = Math.max(maxChildren, childrenOf(child.pid).length);
    }, 50);
    const killer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('exit', (code, signal) => {
      clearInterval(poll);
      clearTimeout(killer);
      resolve({ code, signal, stdout, stderr, elapsedMs: Date.now() - started, peakKb, maxChildren, timedOut: signal === 'SIGKILL' });
    });
  });
}
const pngSize = file => { const b = readFileSync(file); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };
const pagesIn = html => [...html.matchAll(/<page width="([\d.]+)" height="([\d.]+)"/g)].map(m => ({ w: Number(m[1]), h: Number(m[2]) }));
const wordsIn = html => [...html.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)].map(m => ({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], text: m[5] }));
// PGM（poppler 的 -gray 輸出）：P5 寬 高 maxval 後接位元組；墨 = 灰階 < 200。
function readPgm(file) {
  const b = readFileSync(file);
  const head = b.subarray(0, 64).toString('latin1').match(/^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/);
  if (!head) return null;
  return { w: +head[1], h: +head[2], px: b.subarray(head[0].length) };
}
function inkIn(pgm, x0, y0, x1, y1) {
  let n = 0;
  for (let y = Math.max(0, y0); y < Math.min(pgm.h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(pgm.w, x1); x++) if (pgm.px[y * pgm.w + x] < 200) n++;
  return n;
}
function inkOuter(pgm) {
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let y = 0; y < pgm.h; y++) for (let x = 0; x < pgm.w; x++) if (pgm.px[y * pgm.w + x] < 200) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  return maxX < 0 ? null : { x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1 };
}
const pngIn = (dir, prefix) => readdirSync(dir).filter(n => n.startsWith(prefix) && n.endsWith('.png')).sort();

// —— 自我檢查：不需要 poppler，本機也會跑 ——
test('#87 探針 0 PDF 產生器：xref 偏移與頁數正確', () => {
  const pdf = makePdf([{ w: 300, h: 200, text: { x: 20, y: 100, str: 'Hello' } }, { w: 300, h: 200 }, { w: 100, h: 100 }]);
  const text = pdf.toString('latin1');
  const start = Number(text.match(/startxref\n(\d+)\n%%EOF/)[1]);
  assert.equal(text.slice(start, start + 4), 'xref');
  const entries = text.slice(start).split('\n').filter(line => /^\d{10} 00000 n $/.test(line)).map(line => Number(line.slice(0, 10)));
  assert.ok(entries.length >= 5);
  entries.forEach((offset, i) => assert.equal(text.slice(offset, offset + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  assert.match(text, /\/Count 3 /);
});

// —— 探針 1–11 ——
test('#87 探針 1 沒有文字的頁有沒有 <page>', { timeout: 120000 }, t => {
  if (!ready(t, ['pdftotext'])) return;
  const dir = dirOf();
  try {
    const file = write(dir, 'p1.pdf', makePdf([{ w: 300, h: 200, text: { x: 20, y: 100, str: 'Hello' } }, { w: 300, h: 200 }]));
    const r = run('pdftotext', ['-bbox-layout', file, '-']);
    const pages = (r.stdout.match(/<page /g) ?? []).length;
    diag(t, '1 結束碼與頁數', { code: r.code, pages, words: (r.stdout.match(/<word /g) ?? []).length });
    diag(t, '1 符不符設計假設（有 <page>，2 頁都有）', pages === 2 ? '符' : '不符');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 2 加密、截斷、壞交叉表：pdftotext 的結束碼與輸出', { timeout: 120000 }, t => {
  if (!ready(t, ['pdftotext'])) return;
  const dir = dirOf();
  try {
    const good = makePdf([{ w: 300, h: 200, text: { x: 20, y: 100, str: 'Hello' } }, { w: 300, h: 200, text: { x: 20, y: 100, str: 'World' } }, { w: 300, h: 200, text: { x: 20, y: 100, str: 'Three' } }]);
    const cases = {
      加密: makePdf([{ w: 300, h: 200, text: { x: 20, y: 100, str: 'Secret' } }], { encrypt: true }),
      截斷: good.subarray(0, Math.floor(good.length * 0.6)),
      壞交叉表: makePdf([{ w: 300, h: 200, text: { x: 20, y: 100, str: 'Broken' } }], { badXref: true }),
    };
    for (const [name, data] of Object.entries(cases)) {
      const r = run('pdftotext', ['-bbox-layout', write(dir, `${name}.pdf`, data), '-']);
      diag(t, `2 ${name}`, { code: r.code, stdoutBytes: r.stdout.length, stderr: r.stderr.split('\n')[0] });
    }
    diag(t, '2 符不符設計假設（加密為非 0）', '見上一行 加密.code');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 3 壞檔：pdftotext 的 <page> 數與 pdftoppm 的 PNG 張數（兩個結束碼一起印）', { timeout: 300000 }, t => {
  if (!ready(t, ['pdftotext', 'pdftoppm'])) return;
  const dir = dirOf();
  try {
    const N = 5;
    const pages = Array.from({ length: N }, (_, i) => ({ w: 200, h: 100, text: { x: 10, y: 40, str: `Page${i + 1}` } }));
    const good = makePdf(pages);
    // 物件 id → 陣列索引：id 是 1 起算。第 k 頁（0 起算）的內容流是 4+2k、頁物件是 5+2k。
    const contentIndex = k => 3 + 2 * k;
    const pageIndex = k => 4 + 2 * k;
    const variants = {
      中間頁內容流壞掉: makePdf(pages, { mutate: objs => { objs[contentIndex(2)] = '<< /Length 6 >>\nstream\n@@@@@@\nendstream'; } }),
      中間頁物件壞掉: makePdf(pages, { mutate: objs => { objs[pageIndex(3)] = '<< /Type /Page garbage'; } }),
      頁樹Count寫多: makePdf(pages, { mutate: objs => { objs[1] = objs[1].replace(`/Count ${N}`, `/Count ${N + 3}`); } }),
      頁樹Count寫少: makePdf(pages, { mutate: objs => { objs[1] = objs[1].replace(`/Count ${N}`, `/Count 2`); } }),
      尾端截掉80: good.subarray(0, Math.floor(good.length * 0.8)),
      尾端截掉90: good.subarray(0, Math.floor(good.length * 0.9)),
      尾端截掉95: good.subarray(0, Math.floor(good.length * 0.95)),
      尾端截掉99: good.subarray(0, Math.floor(good.length * 0.99)),
    };
    const rows = [];
    Object.entries(variants).forEach(([name, data], k) => {
      const file = write(dir, `v${k}.pdf`, data);
      const html = run('pdftotext', ['-bbox-layout', file, '-']);
      const pdftotextPages = (html.stdout.match(/<page /g) ?? []).length;
      const ppm = run('pdftoppm', ['-r', '36', '-png', file, path.join(dir, `v${k}-`)]);
      const pngs = pngIn(dir, `v${k}-`).length;
      // 兩個都 exit 0、張數一致、但和真正頁數不同：這種最危險（成功條件會通過）。
      const sameWrong = html.code === 0 && ppm.code === 0 && pdftotextPages === pngs && pngs !== N;
      rows.push({ name, sameWrong, pdftotextPages, pngs });
      diag(t, `3 ${name}`, { trueN: N, pdftotext: { code: html.code, pages: pdftotextPages }, pdftoppm: { code: ppm.code, signal: ppm.signal, pngs }, sameWrong });
    });
    const list = rows.filter(r => r.sameWrong).map(r => `${r.name}（<page> ${r.pdftotextPages}、PNG ${r.pngs}、真實 ${N}）`);
    diag(t, '3 摘要：兩個都 exit 0、張數一致、但和真正頁數不同', list.length ? list : '無');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 4 10、100、101 頁時 PNG 檔名的補零', { timeout: 300000 }, t => {
  if (!ready(t, ['pdftoppm'])) return;
  const dir = dirOf();
  try {
    for (const n of [10, 100, 101]) {
      const sub = path.join(dir, `n${n}`);
      rmSync(sub, { recursive: true, force: true });
      mkdirSync(sub);
      const file = write(sub, 'doc.pdf', makePdf(Array.from({ length: n }, () => ({ w: 20, h: 20 }))));
      const r = run('pdftoppm', ['-r', '10', '-png', file, path.join(sub, 'page')]);
      const pngs = pngIn(sub, 'page');
      const digits = pngs.length ? pngs[0].match(/-(\d+)\.png$/)?.[1].length : null;
      const allMatch = pngs.every(name => /^page-\d+\.png$/.test(name));
      diag(t, `4 ${n} 頁`, { code: r.code, count: pngs.length, first: pngs[0], last: pngs.at(-1), digits, allMatch });
    }
    diag(t, '4 符不符設計假設（page-<數字>.png）', '見上面三行的 allMatch');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 5 Rotate 0/90/180/270 × 原點／CropBox 組合（16 組）：文字框有沒有蓋到墨', { timeout: 600000 }, t => {
  if (!ready(t, ['pdftotext', 'pdftoppm'])) return;
  const dir = dirOf();
  const W = 300;
  const H = 200;
  const variants = {
    一般: { origin: [0, 0], crop: null },
    原點非0: { origin: [20, 30], crop: null },
    CropBox不從原點: { origin: [0, 0], crop: [40, 40, 240, 160] },
    兩者都有: { origin: [20, 30], crop: [60, 70, 260, 190] },
  };
  // 四個角各一個字，放在「可見範圍」（有 CropBox 就是 CropBox，否則 MediaBox）的角落裡面。
  const cornersIn = ([x0, y0, x1, y1]) => [
    { x: x0 + 10, y: y1 - 30, str: 'TL' },
    { x: x1 - 40, y: y1 - 30, str: 'TR' },
    { x: x0 + 10, y: y0 + 10, str: 'BL' },
    { x: x1 - 40, y: y0 + 10, str: 'BR' },
  ];
  // 三類：蓋到墨、沒蓋到墨、沒有字框可驗（找到 0 個字）。
  const covered = [];
  const uncovered = [];
  const noBox = [];
  try {
    for (const rotate of [0, 90, 180, 270]) {
      for (const [name, v] of Object.entries(variants)) {
        const [ox, oy] = v.origin;
        const media = [ox, oy, ox + W, oy + H];
        const visible = v.crop ?? media;
        // CropBox 的組合再放一個在 CropBox 外面的字（MediaBox 左上角），看它會不會進 bbox、座標是多少
        const texts = cornersIn(visible);
        if (v.crop) texts.push({ x: media[0] + 2, y: media[3] - 10, str: 'OUT' });
        const page = { w: W, h: H, origin: v.origin, text: texts, crop: v.crop ?? undefined };
        const combo = `r${rotate}-${name}`;
        const file = write(dir, `${combo}.pdf`, makePdf([{ ...page, rotate }], { cropbox: v.crop !== null }));
        const html = run('pdftotext', ['-bbox-layout', '-cropbox', file, '-']).stdout;
        const page2 = pagesIn(html)[0];
        const words = wordsIn(html);
        const outside = words.filter(w => w.text === 'OUT');
        const inside = words.filter(w => w.text !== 'OUT');
        run('pdftoppm', ['-cropbox', '-gray', '-r', '72', file, path.join(dir, combo)]);
        const pgmName = readdirSync(dir).find(n => n.startsWith(`${combo}`) && n.endsWith('.pgm'));
        const pgm = pgmName ? readPgm(path.join(dir, pgmName)) : null;
        if (!pgm || !page2) { diag(t, `5 ${combo}`, { error: 'no pgm or page', pgm: !!pgm, page: page2 ?? null }); noBox.push(combo); continue; }
        // 顯示寬高：<page> 寬高比與 PGM 差 ≤1% 就照用，否則對調
        const ratioPgm = pgm.w / pgm.h;
        const asIs = Math.abs(page2.w / page2.h - ratioPgm) / ratioPgm <= 0.01;
        const dispW = asIs ? page2.w : page2.h;
        const dispH = asIs ? page2.h : page2.w;
        const scale = pgm.w / dispW;
        const boxes = inside.map(w => {
          const x0 = Math.floor(w.x0 * scale), x1 = Math.ceil(w.x1 * scale), y0 = Math.floor(w.y0 * scale), y1 = Math.ceil(w.y1 * scale);
          return { text: w.text, inkPixels: inkIn(pgm, x0, y0, x1, y1) };
        });
        const missing = boxes.filter(b => b.inkPixels === 0).map(b => b.text);
        if (!boxes.length) noBox.push(combo);
        else if (missing.length) uncovered.push(`${combo}(${missing.join(',')})`);
        else covered.push(combo);
        diag(t, `5 ${combo}`, {
          page: page2, pgm: { w: pgm.w, h: pgm.h }, dispShape: asIs ? 'asIs' : 'swapped', disp: { w: dispW, h: dispH },
          found: inside.length, expectedFound: 4, boxes, inkOuter: inkOuter(pgm), missing,
          outside: outside.map(w => ({ text: w.text, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 })),
        });
      }
    }
    // 摘要分三類；有任何一組沒有字框可驗，就不能把「沒蓋到墨」印成「無」。
    diag(t, '5 摘要：蓋到墨', { count: covered.length, combos: covered });
    diag(t, '5 摘要：沒蓋到墨', uncovered.length ? uncovered : (noBox.length ? '未確定（有組沒有字框可驗）' : '無'));
    diag(t, '5 摘要：沒有字框可驗', noBox.length ? noBox : '無');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 6 -cropbox 下兩工具的頁寬高（有、無 CropBox）', { timeout: 120000 }, t => {
  if (!ready(t, ['pdftotext', 'pdftoppm'])) return;
  const dir = dirOf();
  try {
    for (const [name, pdf] of Object.entries({
      有CropBox: makePdf([{ w: 400, h: 300, crop: [50, 50, 250, 200], text: { x: 60, y: 100, str: 'Crop' } }], { cropbox: true }),
      無CropBox: makePdf([{ w: 400, h: 300, text: { x: 60, y: 100, str: 'Crop' } }]),
    })) {
      const file = write(dir, `${name}.pdf`, pdf);
      const plain = pagesIn(run('pdftotext', ['-bbox-layout', file, '-']).stdout)[0];
      const crop = pagesIn(run('pdftotext', ['-bbox-layout', '-cropbox', file, '-']).stdout)[0];
      const ppmPlain = run('pdftoppm', ['-r', '72', '-png', file, path.join(dir, `${name}-plain`)]);
      const ppmCrop = run('pdftoppm', ['-r', '72', '-png', '-cropbox', file, path.join(dir, `${name}-crop`)]);
      const pngPlain = pngIn(dir, `${name}-plain`)[0];
      const pngCrop = pngIn(dir, `${name}-crop`)[0];
      const a = pngPlain ? pngSize(path.join(dir, pngPlain)) : null;
      const b = pngCrop ? pngSize(path.join(dir, pngCrop)) : null;
      diag(t, `6 ${name}`, { pdftotextPlain: plain, pdftotextCropbox: crop, pdftoppmPlain: a, pdftoppmCrop: b, ppmCodes: [ppmPlain.code, ppmCrop.code] });
      diag(t, `6 ${name} 符不符（兩工具一致）`, JSON.stringify({ plain: plain && a && plain.w === a.w && plain.h === a.h, crop: crop && b && crop.w === b.w && crop.h === b.h }));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 7 設計的產品指令：時間與最高記憶體（100 頁、極大頁、內嵌大圖）', { timeout: 900000 }, async t => {
  if (!ready(t, ['pdftotext', 'pdftoppm'])) return;
  const dir = dirOf();
  const mem = r => (r.peakKb === null ? '沒量到' : `${r.peakKb} kB（${r.method}）`);
  try {
    // 產品旗標：pdftotext -bbox-layout -cropbox -l 101；pdftoppm -png -scale-to 2000 -cropbox
    const hundred = write(dir, 'hundred.pdf', makePdf(Array.from({ length: 100 }, (_, i) => ({ w: 612, h: 792, text: { x: 72, y: 700, str: `Page ${i + 1}` } }))));
    const t100 = await timedRun('pdftotext', ['-bbox-layout', '-cropbox', '-l', '101', hundred, path.join(dir, 'hundred.html')]);
    const i100 = await timedRun('pdftoppm', ['-png', '-scale-to', '2000', '-cropbox', hundred, path.join(dir, 'h')]);
    diag(t, '7 100 頁 pdftotext', { code: t100.code, elapsedMs: t100.elapsedMs, peak: mem(t100) });
    diag(t, '7 100 頁 pdftoppm -scale-to 2000', { code: i100.code, elapsedMs: i100.elapsedMs, peak: mem(i100), pngs: pngIn(dir, 'h').length });
    diag(t, '7 100 頁合計秒數（設計假設：120 秒內）', Math.round((t100.elapsedMs + i100.elapsedMs) / 1000));

    const giant = write(dir, 'giant.pdf', makePdf([{ w: 14400, h: 14400, text: { x: 100, y: 100, str: 'Giant' } }]));
    const gt = await timedRun('pdftotext', ['-bbox-layout', '-cropbox', '-l', '101', giant, path.join(dir, 'giant.html')]);
    const gi = await timedRun('pdftoppm', ['-png', '-scale-to', '2000', '-cropbox', giant, path.join(dir, 'g')]);
    diag(t, '7 極大頁 14400×14400 pdftotext', { code: gt.code, elapsedMs: gt.elapsedMs, peak: mem(gt) });
    diag(t, '7 極大頁 14400×14400 pdftoppm -scale-to 2000', { code: gi.code, signal: gi.signal, timedOut: gi.timedOut, elapsedMs: gi.elapsedMs, peak: mem(gi), stderr: gi.stderr.split('\n')[0] });

    const image = write(dir, 'image.pdf', makeImagePdf(8000, 6000));
    const it = await timedRun('pdftotext', ['-bbox-layout', '-cropbox', '-l', '101', image, path.join(dir, 'image.html')]);
    const ii = await timedRun('pdftoppm', ['-png', '-scale-to', '2000', '-cropbox', image, path.join(dir, 'i')]);
    diag(t, '7 內嵌大圖 8000×6000 pdftotext', { code: it.code, elapsedMs: it.elapsedMs, peak: mem(it) });
    diag(t, '7 內嵌大圖 8000×6000 pdftoppm -scale-to 2000', { code: ii.code, signal: ii.signal, timedOut: ii.timedOut, elapsedMs: ii.elapsedMs, peak: mem(ii), pngs: pngIn(dir, 'i').length });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 8 工具會不會起子行程', { timeout: 300000 }, async t => {
  if (!ready(t, ['pdftotext', 'pdftoppm'])) return;
  const dir = dirOf();
  try {
    const file = write(dir, 'kids.pdf', makePdf(Array.from({ length: 3 }, (_, i) => ({ w: 300, h: 200, text: { x: 20, y: 100, str: `K${i}` } }))));
    const a = await measure('pdftotext', ['-bbox-layout', file, path.join(dir, 'k.html')]);
    const b = await measure('pdftoppm', ['-r', '72', '-png', file, path.join(dir, 'k')]);
    diag(t, '8 子行程（同時看到的最多數）', { pdftotext: a.maxChildren, pdftoppm: b.maxChildren });
    diag(t, '8 符不符設計假設（有沒有都不影響：收整個群組）', '數字只是記錄；收群組的程式在本體裡');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 9 bbox 寫到指定檔名', { timeout: 120000 }, t => {
  if (!ready(t, ['pdftotext'])) return;
  const dir = dirOf();
  try {
    const file = write(dir, 'b.pdf', makePdf([{ w: 300, h: 200, text: { x: 20, y: 100, str: 'Named' } }]));
    const target = path.join(dir, 'named-output.html');
    const r = run('pdftotext', ['-bbox-layout', file, target]);
    const wrote = existsSync(target) && statSync(target).size > 0;
    diag(t, '9 結束碼與檔案', { code: r.code, wrote, size: wrote ? statSync(target).size : 0 });
    diag(t, '9 符不符設計假設（寫得出來）', wrote ? '符' : '不符');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 10 缺字型時的 bbox 與版面（含字框內有沒有墨）', { timeout: 120000 }, t => {
  if (!ready(t, ['pdftotext', 'pdftoppm'])) return;
  const dir = dirOf();
  try {
    const word = 'WWWWWW';
    const cases = {
      標準字型Helvetica: makePdf([{ w: 400, h: 200, text: { x: 20, y: 100, str: word } }]),
      缺字型: makePdf([{ w: 400, h: 200, text: { x: 20, y: 100, str: word } }], { font: 'ZZFakeSansNotInstalled' }),
    };
    for (const [name, data] of Object.entries(cases)) {
      const file = write(dir, `${name}.pdf`, data);
      const r = run('pdftotext', ['-bbox-layout', file, '-']);
      const w = wordsIn(r.stdout).find(x => x.text === word);
      run('pdftoppm', ['-cropbox', '-gray', '-r', '72', file, path.join(dir, `${name}-g`)]);
      const pgmName = readdirSync(dir).find(n => n.startsWith(`${name}-g`) && n.endsWith('.pgm'));
      const pgm = pgmName ? readPgm(path.join(dir, pgmName)) : null;
      const inkInBox = w && pgm ? inkIn(pgm, Math.floor(w.x0), Math.floor(w.y0), Math.ceil(w.x1), Math.ceil(w.y1)) : null;
      diag(t, `10 ${name}`, {
        code: r.code,
        bbox: w ? { x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1 } : null,
        ratio: w ? +((w.x1 - w.x0) / (w.y1 - w.y0)).toFixed(3) : null,
        inkInBox, inkOuter: pgm ? inkOuter(pgm) : null,
      });
    }
    diag(t, '10 符不符設計假設（不會讓比例檢查誤判）', '看上面兩個 ratio 與 inkInBox：框內要有墨（>0）');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#87 探針 11 pdftotext -v、pdftoppm -v 的版本', { timeout: 60000 }, t => {
  if (!ready(t, ['pdftotext', 'pdftoppm'])) return;
  for (const tool of ['pdftotext', 'pdftoppm']) {
    const r = run(tool, ['-v']);
    diag(t, `11 ${tool} -v`, { code: r.code, line: (r.stderr || r.stdout).split('\n')[0] });
  }
});

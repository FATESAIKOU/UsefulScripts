// #87 renderPdf 用假工具（C-46、C-102、C-103、C-105 合計時限、C-111、C-112）。假工具是 sh 腳本，不需要 poppler。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renderPdf } from '../lib/render/pdf.mjs';

const pdf = Buffer.from('%PDF-1.4\nfake\n%%EOF\n');
// 最小的 PNG 檔頭（簽名 + IHDR 的寬高），pngSize 只讀這些。
function pngFile(width, height) {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}
// bbox 的一頁：每頁一個區塊、一行、一個字（夠讓頁不是 no_text_layer）。
const bboxPage = (w, h, i) => `<page width="${w}.000000" height="${h}.000000"><flow><block xMin="10.0" yMin="10.0" xMax="50.0" yMax="20.0"><line xMin="10.0" yMin="10.0" xMax="50.0" yMax="20.0"><word xMin="10.0" yMin="10.0" xMax="50.0" yMax="20.0">P${i}</word></line></block></flow></page>`;
const bboxOf = pages => `<doc>\n${pages.join('\n')}\n</doc>`;

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-fake-'));
  const work = path.join(dir, 'work');
  mkdirSync(work, { mode: 0o700 });
  const dirs = { dir, work, pngs: path.join(dir, 'pngs'), argsFile: path.join(dir, 'args.txt'), ppmArgsFile: path.join(dir, 'ppm-args.txt'), stdinFile: path.join(dir, 'stdin.txt'), ppmCalled: path.join(dir, 'ppm-called') };
  mkdirSync(dirs.pngs);
  return dirs;
}
// 假工具：pdftotext 寫 bbox（內容 bboxHtml）；pdftoppm 把 pngs 資料夾的 PNG 複製到輸出前綴的資料夾。
function fakeTools(box, { bboxHtml, textBody, ppmBody, textExit = 0, ppmExit = 0, textStderr = '' } = {}) {
  const textFile = path.join(box.dir, 'bbox-source.html');
  writeFileSync(textFile, bboxHtml ?? '');
  const text = path.join(box.dir, 'pdftotext');
  writeFileSync(text, `#!/bin/sh
for a in "$@"; do out="$a"; done
printf '%s\\n' "$@" > '${box.argsFile}'
read line; echo "stdin:\${line:-eof}" > '${box.stdinFile}'
${textStderr ? `echo '${textStderr}' >&2` : ''}
${textBody ?? `cat '${textFile}' > "$out"`}
exit ${textExit}
`);
  const ppm = path.join(box.dir, 'pdftoppm');
  writeFileSync(ppm, `#!/bin/sh
for a in "$@"; do prefix="$a"; done
echo called > '${box.ppmCalled}'
printf '%s\n' "$@" > '${box.ppmArgsFile}'
dest=$(dirname "$prefix")
for f in '${box.pngs}'/*.png; do [ -e "$f" ] && cp "$f" "$dest/$(basename "$f")"; done
${ppmBody ?? ''}
exit ${ppmExit}
`);
  chmodSync(text, 0o755);
  chmodSync(ppm, 0o755);
  return { text, ppm };
}
// 測試用的環境變數：指向假工具，結束時還原。
function withTools(tools, fn) {
  const saved = { text: process.env.REDPEN_PDFTOTEXT, ppm: process.env.REDPEN_PDFTOPPM, ms: process.env.REDPEN_RENDER_TIMEOUT_MS };
  process.env.REDPEN_PDFTOTEXT = tools.text;
  process.env.REDPEN_PDFTOPPM = tools.ppm;
  return fn().finally(() => {
    for (const [key, value] of [['REDPEN_PDFTOTEXT', saved.text], ['REDPEN_PDFTOPPM', saved.ppm], ['REDPEN_RENDER_TIMEOUT_MS', saved.ms]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}
const pngsFor = (box, sizes) => { for (const [name, [w, h]] of Object.entries(sizes)) writeFileSync(path.join(box.pngs, name), pngFile(w, h)); };
const numbered = n => Array.from({ length: n }, (_, i) => i + 1);

test('C-46 pdftotext／pdftoppm 指向不存在的路徑 → 1 的錯誤：指出工具名與裝法，不提工具的輸出', async () => {
  const box = sandbox();
  try {
    await withTools({ text: '/nonexistent/pdftotext', ppm: '/nonexistent/pdftoppm' }, async () => {
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => {
        assert.match(error.message, /找不到 pdftotext/);
        assert.match(error.message, /brew install poppler/);
        assert.match(error.message, /REDPEN_PDFTOTEXT/);
        return true;
      });
    });
    const good = fakeTools(box, { bboxHtml: bboxOf([bboxPage(100, 100, 1)]) });
    await withTools({ text: good.text, ppm: '/nonexistent/pdftoppm' }, async () => {
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => /找不到 pdftoppm/.test(error.message));
    });
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-102 加密或讀不了的 PDF（pdftotext 結束碼非 0）→ 拒絕、指出工具；訊息不含工具的輸出', async () => {
  const box = sandbox();
  try {
    const tools = fakeTools(box, { textExit: 1, textStderr: 'SECRET-TEXT-FROM-TOOL' });
    await withTools(tools, async () => {
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => {
        assert.match(error.message, /pdftotext 讀不了這個 PDF/);
        assert.match(error.message, /可能有密碼或檔案損壞/);
        assert.doesNotMatch(error.message, /SECRET-TEXT/);
        return true;
      });
    });
    assert.equal(existsSync(box.ppmCalled), false, '讀不了就不呼叫 pdftoppm');
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-103 超過 100 頁 → 1，pdftoppm 沒被呼叫；100 頁剛好照收', async () => {
  const box = sandbox();
  try {
    const over = fakeTools(box, { bboxHtml: bboxOf(numbered(101).map(i => bboxPage(100, 100, i))) });
    await withTools(over, async () => {
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => /超過 100 頁/.test(error.message));
    });
    assert.equal(existsSync(box.ppmCalled), false, '超過就不跑 pdftoppm');
    rmSync(box.ppmCalled, { force: true });
    pngsFor(box, Object.fromEntries(numbered(100).map(i => [`page-${String(i).padStart(3, '0')}.png`, [100, 100]])));
    const exact = fakeTools(box, { bboxHtml: bboxOf(numbered(100).map(i => bboxPage(100, 100, i))) });
    const result = await withTools(exact, () => renderPdf({ data: pdf }, { workDir: box.work }));
    assert.equal(result.pages.length, 100);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-105 兩個假工具各睡超過總時限的一半 → 1（合計時限，第二個拿到的只剩一半）', async () => {
  const box = sandbox();
  try {
    pngsFor(box, { 'page-1.png': [100, 100] });
    const tools = fakeTools(box, { bboxHtml: bboxOf([bboxPage(100, 100, 1)]), textBody: `sleep 0.7\ncat '${box.dir}/bbox-source.html' > "$out"`, ppmBody: 'sleep 0.7' });
    process.env.REDPEN_RENDER_TIMEOUT_MS = '1000';
    await withTools(tools, async () => {
      const started = Date.now();
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => /轉檔逾時/.test(error.message));
      assert.ok(Date.now() - started < 5000, '超時後很快結束');
    });
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-111 假工具：結束碼非 0、bbox 沒有 <page>、PNG 編號少／多／跳號 → 各自拒絕，指出工具', async () => {
  const box = sandbox();
  try {
    await withTools(fakeTools(box, { bboxHtml: '<doc>nothing</doc>' }), async () => {
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => /沒有給出頁面/.test(error.message));
    });
    await withTools(fakeTools(box, { bboxHtml: bboxOf([bboxPage(100, 100, 1)]), ppmExit: 2 }), async () => {
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => /pdftoppm 讀不了/.test(error.message));
    });
    const cases = {
      少: { 'page-1.png': [100, 100], 'page-2.png': [100, 100] },
      多: { 'page-1.png': [100, 100], 'page-2.png': [100, 100], 'page-3.png': [100, 100], 'page-4.png': [100, 100] },
      跳號: { 'page-1.png': [100, 100], 'page-2.png': [100, 100], 'page-4.png': [100, 100] },
    };
    for (const [name, sizes] of Object.entries(cases)) {
      for (const f of readdirSync(box.pngs)) rmSync(path.join(box.pngs, f));
      pngsFor(box, sizes);
      const tools = fakeTools(box, { bboxHtml: bboxOf(numbered(3).map(i => bboxPage(100, 100, i))) });
      await withTools(tools, async () => {
        await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => {
          assert.match(error.message, /pdftoppm 的輸出頁數和 PDF 頁數不符/, name);
          return true;
        });
      });
    }
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-111 十頁以上、檔名補零：照頁號配對，第 k 頁的寬高是第 k 張 PNG 的', async () => {
  const box = sandbox();
  try {
    const sizes = Object.fromEntries(numbered(10).map(i => [`page-${String(i).padStart(2, '0')}.png`, [100 + i, 200]]));
    pngsFor(box, sizes);
    const tools = fakeTools(box, { bboxHtml: bboxOf(numbered(10).map(i => bboxPage(100, 200, i))) });
    const result = await withTools(tools, () => renderPdf({ data: pdf }, { workDir: box.work }));
    assert.equal(result.pages.length, 10);
    assert.deepEqual(result.pages.map(p => p.width), numbered(10).map(i => 100 + i));
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-112 假工具記下參數：輸入是子資料夾裡的 input.pdf，輸出在同一個子資料夾，原檔名不在參數裡；stdin 直接到結尾', async () => {
  const box = sandbox();
  try {
    pngsFor(box, { 'page-1.png': [100, 100] });
    const tools = fakeTools(box, { bboxHtml: bboxOf([bboxPage(100, 100, 1)]) });
    await withTools(tools, () => renderPdf({ data: pdf }, { workDir: box.work }));
    const args = readFileSync(box.argsFile, 'utf8').trim().split('\n');
    const input = args.find(a => a.endsWith('input.pdf'));
    assert.ok(input, '參數裡有 input.pdf');
    const d = path.dirname(input);
    assert.deepEqual(args, ['-bbox-layout', '-cropbox', '-l', '101', path.join(d, 'input.pdf'), path.join(d, 'bbox.html')], 'pdftotext 完整參數');
    assert.deepEqual(readFileSync(box.ppmArgsFile, 'utf8').trim().split('\n'), ['-png', '-scale-to', '2000', '-cropbox', path.join(d, 'input.pdf'), path.join(d, 'page')], 'pdftoppm 完整參數');
    assert.equal(path.dirname(input).startsWith(box.work), true, '在工作資料夾底下');
    assert.equal(args.at(-1), path.join(path.dirname(input), 'bbox.html'));
    assert.equal(args.some(a => /original|source|\.pdf$/.test(path.basename(a)) && !a.endsWith('input.pdf')), false, '原檔名不在參數裡');
    assert.equal(readFileSync(box.stdinFile, 'utf8').trim(), 'stdin:eof');
    assert.equal(readFileSync(input).equals(pdf), true);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-102 工具被訊號殺掉（沒有結束碼）→ 1，訊息是一句人看得懂的話，不是「結束碼 null」', async () => {
  const box = sandbox();
  try {
    const tools = fakeTools(box, { textBody: 'kill -KILL $$' });
    await withTools(tools, async () => {
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => {
        assert.match(error.message, /pdftotext 被中途結束/);
        assert.doesNotMatch(error.message, /null/);
        return true;
      });
    });
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-104 沒有文字層：兩頁沒字 → 該檔只有一次 no_text_layer；有字的頁照常；全部有字 → 沒有', async () => {
  const box = sandbox();
  try {
    pngsFor(box, { 'page-1.png': [100, 100], 'page-2.png': [100, 100], 'page-3.png': [100, 100] });
    const blank = '<page width="100.000000" height="100.000000"><flow></flow></page>';
    const mixed = fakeTools(box, { bboxHtml: bboxOf([blank, bboxPage(100, 100, 2), blank]) });
    const result = await withTools(mixed, () => renderPdf({ data: pdf }, { workDir: box.work }));
    assert.deepEqual(result.warnings, ['no_text_layer'], '兩頁沒字，警告只有一次');
    assert.deepEqual(result.pages.map(p => p.items.length > 0), [false, true, false]);
    for (const f of readdirSync(box.pngs)) rmSync(path.join(box.pngs, f));
    pngsFor(box, { 'page-1.png': [100, 100] });
    const full = fakeTools(box, { bboxHtml: bboxOf([bboxPage(100, 100, 1)]) });
    const ok = await withTools(full, () => renderPdf({ data: pdf }, { workDir: box.work }));
    assert.deepEqual(ok.warnings, []);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-46 工具存在但不能執行（EACCES）→ 同樣指出工具名與裝法', async () => {
  const box = sandbox();
  try {
    const notExec = path.join(box.dir, 'pdftotext-noexec');
    writeFileSync(notExec, '#!/bin/sh\nexit 0\n');
    chmodSync(notExec, 0o644);
    await withTools({ text: notExec, ppm: '/nonexistent/pdftoppm' }, async () => {
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => {
        assert.match(error.message, /找不到 pdftotext/);
        assert.match(error.message, /brew install poppler/);
        return true;
      });
    });
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-111 pdftoppm 的輸出不是 PNG → 拒絕，訊息指出 pdftoppm', async () => {
  const box = sandbox();
  try {
    writeFileSync(path.join(box.pngs, 'page-1.png'), Buffer.from('this is not a png file at all, really'));
    const tools = fakeTools(box, { bboxHtml: bboxOf([bboxPage(100, 100, 1)]) });
    await withTools(tools, async () => {
      await assert.rejects(renderPdf({ data: pdf }, { workDir: box.work }), error => {
        assert.match(error.message, /pdftoppm 的輸出不是 PNG/);
        return true;
      });
    });
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-112 權限：PDF 的子資料夾 0700、input.pdf 0600（實際產生的模式）', async () => {
  const box = sandbox();
  try {
    pngsFor(box, { 'page-1.png': [100, 100] });
    const tools = fakeTools(box, { bboxHtml: bboxOf([bboxPage(100, 100, 1)]) });
    await withTools(tools, () => renderPdf({ data: pdf }, { workDir: box.work }));
    const sub = readdirSync(box.work).find(name => name.startsWith('pdf-'));
    assert.ok(sub, '子資料夾有建');
    assert.equal(statSync(path.join(box.work, sub)).mode & 0o777, 0o700);
    assert.equal(statSync(path.join(box.work, sub, 'input.pdf')).mode & 0o777, 0o600);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

// #99 renderPptx 用假 soffice 與假 poppler（C-23 正式流程、C-133 重打包、C-134 參數與失敗、C-135 成功路徑、C-105 逾時與中止）。
// 假工具是 sh 腳本；soffice 記下參數、收到的檔、設定檔，再照指定的方式結束。真的 soffice 見 pptx-real.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkPptx, renderPptx } from '../lib/render/pptx.mjs';
import { readZip } from '../lib/render/zip.mjs';
import { IMAGE, HYPERLINK, rel, rawZip, pptxEntries, pptxWith } from './pptx-fixtures.mjs';

const pngFile = (width, height) => {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
};
const bboxPage = (i) => `<page width="200.000000" height="100.000000"><flow><block xMin="10.0" yMin="10.0" xMax="50.0" yMax="20.0"><line xMin="10.0" yMin="10.0" xMax="50.0" yMax="20.0"><word xMin="10.0" yMin="10.0" xMax="50.0" yMax="20.0">P${i}</word></line></block></flow></page>`;
const bboxOf = pages => `<doc>\n${pages.join('\n')}\n</doc>`;
const DEFAULT_PDF = '%PDF-1.4\nfake\n%%EOF\n';

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-fake-'));
  const work = path.join(dir, 'work');
  mkdirSync(work, { mode: 0o700 });
  const box = {
    dir, work,
    pngs: path.join(dir, 'pngs'),
    sofficeArgs: path.join(dir, 'soffice-args.txt'),
    sofficeCalled: path.join(dir, 'soffice-called'),
    received: path.join(dir, 'received.pptx'),
    xcu: path.join(dir, 'registrymodifications.xcu'),
    child: path.join(dir, 'child.pid'),
  };
  mkdirSync(box.pngs);
  return box;
}

// 假 soffice：記下參數、收到的檔（最後一個參數）、設定檔；body 是結束前做的事（預設寫一個假 PDF 到 --outdir）。
function fakeSoffice(box, { body = `printf '%s' '${DEFAULT_PDF}' > "$outdir/input.pdf"`, exit = 0 } = {}) {
  const file = path.join(box.dir, 'soffice');
  writeFileSync(file, `#!/bin/sh
prev=""; prof=""; outdir=""; last=""
for a in "$@"; do
  case "$a" in -env:UserInstallation=file://*) prof="\${a#-env:UserInstallation=file://}" ;; esac
  if [ "$prev" = "--outdir" ]; then outdir="$a"; fi
  prev="$a"; last="$a"
done
printf '%s\\n' "$@" > '${box.sofficeArgs}'
cp "$last" '${box.received}'
cp "$prof/user/registrymodifications.xcu" '${box.xcu}'
echo called > '${box.sofficeCalled}'
echo 'SECRET-TOOL-OUTPUT' >&2
${body}
exit ${exit}
`);
  chmodSync(file, 0o755);
  return file;
}
// 假 poppler：pdftotext 寫 bbox（兩頁）；pdftoppm 把 pngs 資料夾的 PNG 複製到輸出前綴的資料夾。
function fakePoppler(box, { pages = 2 } = {}) {
  const bboxFile = path.join(box.dir, 'bbox-source.html');
  writeFileSync(bboxFile, bboxOf(Array.from({ length: pages }, (_, i) => bboxPage(i + 1))));
  const text = path.join(box.dir, 'pdftotext');
  writeFileSync(text, `#!/bin/sh
for a in "$@"; do out="$a"; done
cat '${bboxFile}' > "$out"
exit 0
`);
  const ppm = path.join(box.dir, 'pdftoppm');
  writeFileSync(ppm, `#!/bin/sh
for a in "$@"; do prefix="$a"; done
dest=$(dirname "$prefix")
for f in '${box.pngs}'/*.png; do [ -e "$f" ] && cp "$f" "$dest/$(basename "$f")"; done
exit 0
`);
  chmodSync(text, 0o755);
  chmodSync(ppm, 0o755);
  for (let i = 1; i <= pages; i++) writeFileSync(path.join(box.pngs, `page-${i}.png`), pngFile(200, 100));
  return { text, ppm };
}
// 測試用的環境變數：指向假工具，結束時還原。
async function withTools(box, { soffice, poppler, timeoutMs }, fn) {
  const keys = ['REDPEN_SOFFICE', 'REDPEN_PDFTOTEXT', 'REDPEN_PDFTOPPM', 'REDPEN_RENDER_TIMEOUT_MS'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  process.env.REDPEN_SOFFICE = soffice;
  process.env.REDPEN_PDFTOTEXT = poppler.text;
  process.env.REDPEN_PDFTOPPM = poppler.ppm;
  if (timeoutMs !== undefined) process.env.REDPEN_RENDER_TIMEOUT_MS = String(timeoutMs);
  else delete process.env.REDPEN_RENDER_TIMEOUT_MS;
  try { return await fn(); }
  finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
}
// 行程還活著（/proc 的狀態不是殭屍或已結束）。只用來確認自己起的子行程已收掉。
function alive(pid) {
  try { return !/\) [ZX]/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); }
  catch { return false; }
}

// ---------- C-134：參數、設定檔與失敗 ----------

test('C-134 參數順序固定；輸入是工作資料夾子資料夾裡的 input.pptx，輸出在同一個子資料夾，指令列沒有原檔名', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box);
  const poppler = fakePoppler(box);
  await withTools(box, { soffice, poppler }, () => renderPptx({ data: pptxWith() }, { workDir: box.work }));
  const args = readFileSync(box.sofficeArgs, 'utf8').split('\n').filter(Boolean);
  assert.equal(args.length, 12);
  assert.match(args[0], /^-env:UserInstallation=file:\/\/\//);
  assert.deepEqual(args.slice(1, 7), ['--headless', '--norestore', '--nolockcheck', '--nodefault', '--nofirststartwizard', '--infilter=Impress MS PowerPoint 2007 XML']);
  assert.equal(args[7], '--convert-to');
  assert.equal(args[8], 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}');
  assert.equal(args[9], '--outdir');
  const input = args[11];
  assert.equal(path.basename(input), 'input.pptx');
  assert.equal(path.dirname(input), args[10]);
  assert.ok(path.dirname(input).startsWith(box.work + path.sep), 'input 在工作資料夾底下');
  assert.equal(path.basename(path.dirname(input)).startsWith('pptx-'), true);
});

test('C-134 設定檔在工作資料夾裡，帶封網與防護項（BlockUntrustedRefererLinks、DisableMacrosExecution、手動 proxy 2 指到 127.0.0.1:9）', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box);
  const poppler = fakePoppler(box);
  await withTools(box, { soffice, poppler }, () => renderPptx({ data: pptxWith() }, { workDir: box.work }));
  const xcu = readFileSync(box.xcu, 'utf8');
  // 每一項都錨在自己的 oor:name 上，不能跨到別的項目的值。
  const fuse = (name, value) => new RegExp(`oor:name="${name}" oor:op="fuse"><value>${value}</value>`);
  assert.match(xcu, fuse('BlockUntrustedRefererLinks', 'true'));
  assert.match(xcu, fuse('DisableMacrosExecution', 'true'));
  assert.match(xcu, fuse('ooInetProxyType', '2'));
  for (const key of ['ooInetHTTPProxyName', 'ooInetHTTPSProxyName', 'ooInetFTPProxyName']) assert.match(xcu, fuse(key, '127\\.0\\.0\\.1'));
  for (const key of ['ooInetHTTPProxyPort', 'ooInetHTTPSProxyPort', 'ooInetFTPProxyPort']) assert.match(xcu, fuse(key, '9'));
  assert.match(xcu, fuse('ooInetNoProxy', ''));
});

test('C-134 soffice 結束碼非 0 → 1，指出 soffice 與結束碼，訊息不含工具的輸出', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box, { exit: 3 });
  const poppler = fakePoppler(box);
  await assert.rejects(
    withTools(box, { soffice, poppler }, () => renderPptx({ data: pptxWith() }, { workDir: box.work })),
    e => /soffice 轉不了這個 PPTX（結束碼 3）/.test(e.message) && !/SECRET-TOOL-OUTPUT/.test(e.message),
  );
});

test('C-134 soffice 結束碼 0 但沒有 input.pdf → 1（沒有產生 PDF）', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box, { body: ':' });
  const poppler = fakePoppler(box);
  await assert.rejects(
    withTools(box, { soffice, poppler }, () => renderPptx({ data: pptxWith() }, { workDir: box.work })),
    /沒有產生 PDF/,
  );
});

test('C-134 soffice 結束碼 0 但 input.pdf 不是 %PDF- 開頭 → 1（LibreOffice 失敗時可能仍回 0）', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box, { body: `printf 'not a pdf' > "$outdir/input.pdf"` });
  const poppler = fakePoppler(box);
  await assert.rejects(
    withTools(box, { soffice, poppler }, () => renderPptx({ data: pptxWith() }, { workDir: box.work })),
    /沒有產生 PDF/,
  );
});

test('C-134 soffice 逾時 → 1，子行程收掉（沒有殘留的 sleep）', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box, { body: `sleep 30 & echo $! > '${box.child}'; sleep 30` });
  const poppler = fakePoppler(box);
  await assert.rejects(
    withTools(box, { soffice, poppler, timeoutMs: 1500 }, () => renderPptx({ data: pptxWith() }, { workDir: box.work })),
    /轉檔逾時/,
  );
  const pid = Number(readFileSync(box.child, 'utf8').trim());
  await new Promise(r => setTimeout(r, 300));
  assert.equal(alive(pid), false, '子行程應該已收掉');
});

test('C-105 轉檔中被中止（AbortSignal）→ 拒絕，子行程收掉，不呼叫 renderPdf', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box, { body: `sleep 30 & echo $! > '${box.child}'; sleep 30` });
  const poppler = fakePoppler(box);
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 400);
  await assert.rejects(withTools(box, { soffice, poppler }, () => renderPptx({ data: pptxWith() }, { workDir: box.work, signal: ctl.signal })));
  const pid = Number(readFileSync(box.child, 'utf8').trim());
  await new Promise(r => setTimeout(r, 300));
  assert.equal(alive(pid), false, '子行程應該已收掉');
});

// ---------- C-23／C-133：送進 soffice 的檔 ----------

test('C-23 外部關聯的網址不進 soffice 收到的檔；超連結以外的外部關聯 → blocked，只有超連結 → 不 blocked', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box);
  const poppler = fakePoppler(box);
  const withImage = pptxWith({ slideRels: rel('rIdI', IMAGE, 'https://attacker.example/pic.png', 'External') });
  const withHyper = pptxWith({ slideRels: rel('rIdH', HYPERLINK, 'https://attacker.example/page', 'External') });
  const r1 = await withTools(box, { soffice, poppler }, () => renderPptx({ data: withImage }, { workDir: box.work }));
  assert.equal(r1.kind, 'pptx');
  assert.ok(r1.warnings.includes('external_blocked'));
  assert.equal(readFileSync(box.received).includes('attacker.example'), false);
  const r2 = await withTools(box, { soffice, poppler }, () => renderPptx({ data: withHyper }, { workDir: box.work }));
  assert.equal(r2.warnings.includes('external_blocked'), false);
  assert.equal(readFileSync(box.received).includes('attacker.example'), false);
});

test('C-133 原檔有尾端多餘資料與中央目錄沒列的項目 → soffice 收到的檔沒有多餘資料，項目只有中央目錄列的', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box);
  const poppler = fakePoppler(box);
  const extra = [{ name: 'docProps/core.xml', data: Buffer.from('<core/>') }];
  const src = rawZip(pptxEntries({ extra }), { trailing: Buffer.from('JUNK AFTER EOCD') });
  await withTools(box, { soffice, poppler }, () => renderPptx({ data: src }, { workDir: box.work }));
  const received = readFileSync(box.received);
  assert.equal(received.includes('JUNK AFTER EOCD'), false);
  const names = readZip(received).map(e => e.name).sort();
  assert.deepEqual(names, ['[Content_Types].xml', 'docProps/core.xml', 'ppt/presentation.xml', 'ppt/slides/_rels/slide1.xml.rels', 'ppt/slides/slide1.xml']);
});

test('C-131 結構不合 → 拒絕，soffice 沒被呼叫（不留 soffice 的記號）', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box);
  const poppler = fakePoppler(box);
  const bad = Buffer.from('not zip at all, plain text with no local header signature');
  await assert.rejects(
    withTools(box, { soffice, poppler }, () => renderPptx({ data: bad }, { workDir: box.work })),
    /不是 zip/,
  );
  assert.equal(existsSync(box.sofficeCalled), false);
});

test('C-135 成功：kind 是 pptx、頁數與文字依投影片；blocked 時警告 external_blocked', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box);
  const poppler = fakePoppler(box, { pages: 2 });
  const out = await withTools(box, { soffice, poppler }, () => renderPptx({ data: pptxWith({ slideRels: rel('rIdI', IMAGE, 'https://x.example/p.png', 'External') }) }, { workDir: box.work }));
  assert.equal(out.kind, 'pptx');
  assert.equal(out.pages.length, 2);
  assert.ok(out.pages[0].items.some(i => i.text === 'P1'));
  assert.ok(out.pages[1].items.some(i => i.text === 'P2'));
  assert.deepEqual(out.warnings, ['external_blocked']);
});

test('C-135 投影片超過 100 張 → 1，訊息說「投影片最多 100 張」，不是「PDF 最多 100 頁」', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box);
  const poppler = fakePoppler(box, { pages: 101 });
  await assert.rejects(
    withTools(box, { soffice, poppler }, () => renderPptx({ data: pptxWith() }, { workDir: box.work })),
    /投影片最多 100 張/,
  );
});

test('C-134 有 soffice 但沒有 poppler → 1，訊息說 PPTX 需要 poppler 與怎麼裝', async () => {
  const box = sandbox();
  const soffice = fakeSoffice(box);
  const poppler = { text: '/nonexistent/pdftotext', ppm: '/nonexistent/pdftoppm' };
  await assert.rejects(
    withTools(box, { soffice, poppler }, () => renderPptx({ data: pptxWith() }, { workDir: box.work })),
    e => /PPTX 需要 poppler/.test(e.message) && /brew install poppler/.test(e.message) && !/PDF 需要/.test(e.message),
  );
});

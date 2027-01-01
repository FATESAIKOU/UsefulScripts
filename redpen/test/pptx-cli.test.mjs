// #99 命令列的 PPTX（C-131 拒絕訊息、C-134 找不到 soffice、C-135 成功與 SIGINT）：假 soffice、假 poppler、假 Chrome，不拿瀏覽器鎖。
// 每個測試把 TMPDIR 指到自己的資料夾，工作資料夾是否刪掉看得到。只收自己記下的 pid。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rawZip, pptxEntries } from './pptx-fixtures.mjs';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const fake = fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url));
const pngFile = (width, height) => {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
};
const bboxOf = pages => `<doc>\n${pages.map((_, i) => `<page width="200.000000" height="100.000000"><flow><block xMin="10.0" yMin="10.0" xMax="50.0" yMax="20.0"><line xMin="10.0" yMin="10.0" xMax="50.0" yMax="20.0"><word xMin="10.0" yMin="10.0" xMax="50.0" yMax="20.0">P${i + 1}</word></line></block></flow></page>`).join('\n')}\n</doc>`;

function sandbox({ pages = 1 } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-cli-'));
  const tmp = path.join(dir, 'tmp');
  mkdirSync(tmp);
  const wrapper = path.join(dir, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const box = {
    dir, tmp, out: path.join(dir, 'out'),
    pptxFile: path.join(dir, 'deck.pptx'),
    pngs: path.join(dir, 'pngs'),
    sofficeCalled: path.join(dir, 'soffice-called'),
    sofficePid: path.join(dir, 'soffice.pid'),
    bboxSource: path.join(dir, 'bbox.html'),
  };
  mkdirSync(box.pngs);
  for (let i = 1; i <= pages; i++) writeFileSync(path.join(box.pngs, `page-${i}.png`), pngFile(200, 100));
  writeFileSync(box.bboxSource, bboxOf(Array.from({ length: pages }, (_, i) => i)));
  box.env = { ...process.env, CHROME: wrapper, TMPDIR: tmp, REDPEN_STATE_DIR: path.join(dir, 'state') };
  delete box.env.REDPEN_SOFFICE; delete box.env.REDPEN_PDFTOTEXT; delete box.env.REDPEN_PDFTOPPM;
  return box;
}
// 假 soffice：記下 called、寫 input.pdf 到 --outdir；hang=true 時記下自己的 pid 後睡眠（exec 讓 pid 是行程群組的 leader）。
function fakeSoffice(box, { hang = false } = {}) {
  const file = path.join(box.dir, 'soffice');
  writeFileSync(file, `#!/bin/sh
echo called > '${box.sofficeCalled}'
${hang ? `echo $$ > '${box.sofficePid}'\nexec sleep 600` : ''}
prev=""; outdir=""
for a in "$@"; do if [ "$prev" = "--outdir" ]; then outdir="$a"; fi; prev="$a"; done
printf '%s' '%PDF-1.4 fake' > "$outdir/input.pdf"
exit 0
`);
  chmodSync(file, 0o755);
  return file;
}
function fakePoppler(box) {
  const text = path.join(box.dir, 'pdftotext');
  writeFileSync(text, `#!/bin/sh\nfor a in "$@"; do out="$a"; done\ncat '${box.bboxSource}' > "$out"\nexit 0\n`);
  const ppm = path.join(box.dir, 'pdftoppm');
  writeFileSync(ppm, `#!/bin/sh\nfor a in "$@"; do prefix="$a"; done\ndest=$(dirname "$prefix")\nfor f in '${box.pngs}'/*.png; do cp "$f" "$dest/$(basename "$f")"; done\nexit 0\n`);
  chmodSync(text, 0o755);
  chmodSync(ppm, 0o755);
  return { text, ppm };
}
// 假 poppler 的環境變數（REDPEN_PDFTOTEXT、REDPEN_PDFTOPPM）。
function popplerEnv(box) {
  const tools = fakePoppler(box);
  return { REDPEN_PDFTOTEXT: tools.text, REDPEN_PDFTOPPM: tools.ppm };
}
// 合法的最小 PPTX：有 [Content_Types].xml 與 ppt/presentation.xml。
const goodPptx = () => rawZip(pptxEntries());

function start(args, env) {
  const child = spawn(process.execPath, [redpen, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const state = { child, stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', chunk => { state.stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { state.stderr += chunk; });
  return state;
}
async function until(check, ms = 20000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return check();
}
async function exitWithin(child, ms = 30000) {
  if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
  return Promise.race([
    new Promise(resolve => child.once('exit', code => resolve(code))),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`還沒結束（${ms} ms）`)), ms)),
  ]);
}
function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/\) [ZX]/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
}
const leftoverWork = tmp => readdirSync(tmp).filter(name => name.startsWith('redpen-work-'));

test('C-131 CLI：結構不合的 PPTX → 1，訊息是「不能開這個 PPTX：…」並提示匯出 PDF；soffice 沒被呼叫，輸出資料夾沒建', async () => {
  const box = sandbox();
  try {
    writeFileSync(box.pptxFile, Buffer.from('not a zip, plain text, no local header'));
    const env = { ...box.env, REDPEN_SOFFICE: fakeSoffice(box), ...popplerEnv(box) };
    const state = start(['--no-open', '--out', box.out, box.pptxFile], env);
    assert.equal(await exitWithin(state.child), 1, state.stderr);
    assert.match(state.stderr, /不能開這個 PPTX：.*（可以在 PowerPoint 或 Keynote 匯出成 PDF 再開）/);
    assert.equal(existsSync(box.sofficeCalled), false);
    assert.equal(existsSync(box.out), false);
    assert.deepEqual(leftoverWork(box.tmp), []);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-134 CLI：找不到 soffice → 1，指出 soffice 與怎麼裝（Linux 的 libreoffice-impress、REDPEN_SOFFICE）', async () => {
  const box = sandbox();
  try {
    writeFileSync(box.pptxFile, goodPptx());
    const env = { ...box.env, REDPEN_SOFFICE: '/nonexistent/soffice', ...popplerEnv(box) };
    const state = start(['--no-open', '--out', box.out, box.pptxFile], env);
    assert.equal(await exitWithin(state.child), 1, state.stderr);
    assert.match(state.stderr, /找不到 soffice/);
    assert.match(state.stderr, /libreoffice-impress/);
    assert.match(state.stderr, /REDPEN_SOFFICE/);
    assert.deepEqual(leftoverWork(box.tmp), []);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-135 CLI：成功轉出的 PPTX 印出網址時工作資料夾已不存在；收到 SIGINT → 2', async () => {
  const box = sandbox({ pages: 2 });
  try {
    writeFileSync(box.pptxFile, goodPptx());
    const env = { ...box.env, REDPEN_SOFFICE: fakeSoffice(box), ...popplerEnv(box) };
    const state = start(['--no-open', '--out', box.out, box.pptxFile], env);
    assert.equal(await until(() => /redpen: http:\/\/127\.0\.0\.1:\d+/.test(state.stderr)), true, state.stderr);
    assert.deepEqual(leftoverWork(box.tmp), [], '印出網址時工作資料夾還在');
    state.child.kill('SIGINT');
    assert.equal(await exitWithin(state.child), 2);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-135 CLI：soffice 轉檔中收到 SIGINT → 2、行程群組收掉、不留任何檔（工作資料夾已刪、輸出資料夾已清）', async () => {
  const box = sandbox();
  try {
    writeFileSync(box.pptxFile, goodPptx());
    const env = { ...box.env, REDPEN_SOFFICE: fakeSoffice(box, { hang: true }), ...popplerEnv(box) };
    const state = start(['--no-open', '--out', box.out, box.pptxFile], env);
    assert.equal(await until(() => existsSync(box.sofficePid)), true, `soffice 沒有起來：${state.stderr}`);
    const pid = Number(readFileSync(box.sofficePid, 'utf8').trim());
    state.child.kill('SIGINT');
    assert.equal(await exitWithin(state.child), 2);
    assert.equal(await until(() => !alive(pid)), true, 'soffice 行程沒有收掉');
    assert.equal(existsSync(box.out), false);
    assert.deepEqual(leftoverWork(box.tmp), []);
  } finally {
    if (existsSync(box.sofficePid)) {
      const pid = Number(readFileSync(box.sofficePid, 'utf8').trim());
      if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
    rmSync(box.dir, { recursive: true, force: true });
  }
});

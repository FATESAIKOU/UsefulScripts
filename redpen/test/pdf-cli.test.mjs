// #87 命令列（C-46、C-105、C-106）：用假 Chrome（test/fake-chrome.mjs）與假工具，不拿瀏覽器鎖。
// 每個測試都把 TMPDIR 指到自己的資料夾，工作資料夾是否刪掉看得到。只收自己記下的 pid。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const fake = fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
const pdf = Buffer.from('%PDF-1.4\nfake\n%%EOF\n');

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-cli-'));
  const tmp = path.join(dir, 'tmp');
  mkdirSync(tmp);
  const wrapper = path.join(dir, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const hangPid = path.join(dir, 'tool.pid');
  // 假工具：記下自己的 pid 後一直睡（exec 讓 pid 就是行程群組的 leader）。
  const hang = path.join(dir, 'hang-pdftotext');
  writeFileSync(hang, `#!/bin/sh\necho $$ > '${hangPid}'\nexec sleep 600\n`);
  chmodSync(hang, 0o755);
  const env = { ...process.env, CHROME: wrapper, TMPDIR: tmp, REDPEN_STATE_DIR: path.join(dir, 'state') };
  delete env.REDPEN_PDFTOTEXT;
  delete env.REDPEN_PDFTOPPM;
  return { dir, tmp, env, hang, hangPid, pdfFile: path.join(dir, 'deck.pdf'), pngFile: path.join(dir, 'a.png'), out: path.join(dir, 'out') };
}
function start(args, env) {
  const child = spawn(process.execPath, [redpen, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const state = { child, stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', chunk => { state.stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { state.stderr += chunk; });
  return state;
}
async function until(check, ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return check();
}
async function exitWithin(child, ms = 20000) {
  if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
  const code = await Promise.race([
    new Promise(resolve => child.once('exit', code => resolve(code))),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`還沒結束（${ms} ms）`)), ms)),
  ]);
  return code;
}
function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
}
const leftoverWork = tmp => readdirSync(tmp).filter(name => name.startsWith('redpen-work-'));

test('C-106 .pptx 還不支援 → 1，訊息提示先匯出 PDF；不開 Chrome、不建輸出資料夾', () => {
  const box = sandbox();
  try {
    writeFileSync(path.join(box.dir, 'deck.pptx'), 'not really');
    const result = spawnSync(process.execPath, [redpen, '--out', box.out, path.join(box.dir, 'deck.pptx')], { env: box.env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /還不支援 \.pptx/);
    assert.match(result.stderr, /匯出成 PDF/);
    assert.equal(existsSync(box.out), false);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-46 PDF 缺 poppler（REDPEN_PDFTOTEXT 指向不存在的路徑）→ 1，指出工具名與裝法；輸出資料夾與工作資料夾都清掉', async () => {
  const box = sandbox();
  try {
    writeFileSync(box.pdfFile, pdf);
    const env = { ...box.env, REDPEN_PDFTOTEXT: '/nonexistent/pdftotext' };
    const state = start(['--no-open', '--out', box.out, box.pdfFile], env);
    const code = await exitWithin(state.child);
    assert.equal(code, 1);
    assert.match(state.stderr, /找不到 pdftotext/);
    assert.match(state.stderr, /brew install poppler/);
    assert.equal(existsSync(box.out), false, '輸出資料夾沒發布就刪掉');
    assert.deepEqual(leftoverWork(box.tmp), [], '工作資料夾刪掉');
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-46 只開圖片、缺 poppler 不受影響：照常開埠（印出網址）；收到 SIGINT → 2', async () => {
  const box = sandbox();
  try {
    writeFileSync(box.pngFile, png);
    const env = { ...box.env, REDPEN_PDFTOTEXT: '/nonexistent/pdftotext', REDPEN_PDFTOPPM: '/nonexistent/pdftoppm' };
    const state = start(['--no-open', '--out', box.out, box.pngFile], env);
    assert.equal(await until(() => /redpen: http:\/\/127\.0\.0\.1:\d+/.test(state.stderr)), true, state.stderr);
    state.child.kill('SIGINT');
    assert.equal(await exitWithin(state.child), 2);
    assert.doesNotMatch(state.stderr, /找不到 pdftotext/);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});

test('C-105 轉檔中收到 SIGINT → 2、不留任何檔（工作資料夾已刪、輸出資料夾已清）、工具行程群組收掉', async () => {
  const box = sandbox();
  try {
    writeFileSync(box.pdfFile, pdf);
    const env = { ...box.env, REDPEN_PDFTOTEXT: box.hang };
    const state = start(['--no-open', '--out', box.out, box.pdfFile], env);
    assert.equal(await until(() => existsSync(box.hangPid)), true, `工具沒有起來：${state.stderr}`);
    const tool = Number(readFileSync(box.hangPid, 'utf8'));
    state.child.kill('SIGINT');
    assert.equal(await exitWithin(state.child), 2);
    assert.equal(await until(() => !alive(tool)), true, '工具行程沒有收掉');
    assert.equal(existsSync(box.out), false);
    assert.deepEqual(leftoverWork(box.tmp), [], '工作資料夾刪掉');
  } finally {
    if (existsSync(box.hangPid)) { const tool = Number(readFileSync(box.hangPid, 'utf8')); if (alive(tool)) process.kill(tool, 'SIGKILL'); }
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test('C-105 轉檔中連按兩次 SIGINT → 2，第二次同步刪工作資料夾；工具行程收掉', async () => {
  const box = sandbox();
  try {
    writeFileSync(box.pdfFile, pdf);
    const env = { ...box.env, REDPEN_PDFTOTEXT: box.hang };
    const state = start(['--no-open', '--out', box.out, box.pdfFile], env);
    assert.equal(await until(() => existsSync(box.hangPid)), true, `工具沒有起來：${state.stderr}`);
    const tool = Number(readFileSync(box.hangPid, 'utf8'));
    state.child.kill('SIGINT');
    state.child.kill('SIGINT');
    assert.equal(await exitWithin(state.child), 2);
    assert.equal(await until(() => !alive(tool)), true, '工具行程沒有收掉');
    assert.deepEqual(leftoverWork(box.tmp), [], '工作資料夾刪掉');
  } finally {
    if (existsSync(box.hangPid)) { const tool = Number(readFileSync(box.hangPid, 'utf8')); if (alive(tool)) process.kill(tool, 'SIGKILL'); }
    rmSync(box.dir, { recursive: true, force: true });
  }
});

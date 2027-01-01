// render 的回覆分支：拍圖卡住時收到 SIGINT、SIGTERM 要結束（C-144）。用假 Chrome（test/fake-chrome.mjs），不拿瀏覽器鎖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const fake = fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');

// 整個測試的時限（毫秒）：超過就是卡住，不等。
const LIMIT = 60000;
// 訊號送出後要在這段時間內結束（收尾約 3 秒的 Chrome 寬限；卡住的版本會一直等，超過就紅）
const EXIT_WITHIN = 20000;

// 兩張圖；回覆的 pages 決定哪些圖會拍圖（有意見的圖走 renderShots，沒有的走 renderImage）。
function setup(pages) {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-render-int-'));
  const wrapper = path.join(dir, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const a = path.join(dir, 'a.png');
  const b = path.join(dir, 'b.png');
  writeFileSync(a, png);
  writeFileSync(b, png);
  const sha256 = createHash('sha256').update(png).digest('hex');
  const reply = path.join(dir, 'reply.json');
  writeFileSync(reply, JSON.stringify({
    v: 1, count: 2,
    pages: pages.map(i => ({ i, sha256, width: 1, height: 1, marks: [{ box: [0, 0, 1, 1], itemId: null, label: 'x', comment: 'y', input: 'typed' }] })),
  }));
  const files = { pid: path.join(dir, 'pid'), argv: path.join(dir, 'argv'), mark: path.join(dir, 'mark') };
  const env = {
    ...process.env, CHROME: wrapper, REDPEN_STATE_DIR: path.join(dir, 'state'),
    // 第一個 Runtime.evaluate 卡住（不回應），Browser.close 也不理：只能靠 redpen 強制結束 Chrome
    FAKE_HANG_ON: 'Runtime.evaluate', FAKE_MARK_ON: 'Runtime.evaluate', FAKE_MARK_FILE: files.mark,
    FAKE_IGNORE_CLOSE: '1', FAKE_PID_FILE: files.pid, FAKE_ARGV_FILE: files.argv,
  };
  const out = path.join(dir, 'out');
  const child = spawn(process.execPath, [redpen, 'render', '--marks', reply, '--out', out, a, b], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', c => { stdout += c; });
  child.stderr.setEncoding('utf8').on('data', c => { stderr += c; });
  child.stdin.end();
  return {
    dir, child, files, out,
    stdout: () => stdout,
    stderr: () => stderr,
    exited: () => once(child, 'exit').then(([code]) => code),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

// 等條件成立；時限到就失敗。只看狀態，不固定等秒數。
async function until(check, what) {
  const end = Date.now() + LIMIT;
  while (!check()) {
    if (Date.now() > end) assert.fail(`逾時：${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

// 在時限內等行程結束；回傳結束碼，超時回 null（卡住不結束）。
function exitWithin(p, ms) {
  return Promise.race([p, new Promise(resolve => setTimeout(() => resolve(null), ms))]);
}

// 行程還活著？殭屍不算活著；沒有 /proc 的系統只看 kill(pid, 0)。
function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return true; }
}

function chromeTrace(s) {
  const pid = Number(readFileSync(s.files.pid, 'utf8'));
  const argv = JSON.parse(readFileSync(s.files.argv, 'utf8'));
  const profile = argv.find(a => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
  return { pid, profile };
}

// 兩個拍圖點 × 兩個訊號。
// renderImage：只有第二張有意見 → 第一張沒有意見，走 renderImage，第一次 Runtime.evaluate 就卡在那裡。
// renderShots：兩張都有意見 → 兩張都走 renderShots，第一張卡在 renderShots。
const points = [
  { name: 'renderImage（解碼沒意見的圖）', pages: [2] },
  { name: 'renderShots（畫框有意見的圖）', pages: [1, 2] },
];
for (const point of points) {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    test(`C-144 render 卡在 ${point.name} 時只有 redpen 收到 ${signal} → 幾秒內以 2 結束、stdout 空、沒有 feedback.json；Chrome 主行程與暫存設定檔都收掉`, { timeout: LIMIT }, async t => {
      const s = setup(point.pages);
      const child = s.child;
      // 收尾先掛好：卡住的版本會留下 redpen 與假 Chrome，測試結束前一律收掉（只殺自己記下的 pid）
      t.after(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        if (existsSync(s.files.pid)) {
          const { pid } = chromeTrace(s);
          if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
        }
        s.cleanup();
      });
      const exited = s.exited();
      // 等假 Chrome 收到第一個 Runtime.evaluate（它不回應）才送訊號
      await until(() => existsSync(s.files.mark), '假 Chrome 要收到第一個 Runtime.evaluate');
      child.kill(signal);   // 只送給 redpen，不送給 Chrome
      const code = await exitWithin(exited, EXIT_WITHIN);
      assert.notEqual(code, null, `送 ${signal} 後 ${EXIT_WITHIN / 1000} 秒內沒結束（卡住）：${s.stderr()}`);
      assert.equal(code, 2, s.stderr());
      assert.equal(s.stdout(), '', 'stdout 要是空的');
      assert.equal(existsSync(path.join(s.out, 'feedback.json')), false, '不產生 feedback.json');
      const { pid, profile } = chromeTrace(s);
      await until(() => !alive(pid), 'Chrome 主行程要結束');
      assert.equal(existsSync(profile), false, '暫存設定檔要刪掉');
    });
  }
}

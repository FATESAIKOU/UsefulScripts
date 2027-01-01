// Chrome 開得起來但不回第一個指令：啟動上限、訊號中止。用假 Chrome（test/fake-chrome.mjs），不拿瀏覽器鎖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const fake = fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');

// 整個測試的時限（毫秒）：超過就是卡住，不等。
const LIMIT = 60000;

function setup(extraEnv = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-launch-'));
  const wrapper = path.join(dir, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const file = path.join(dir, 'a.png');
  writeFileSync(file, png);
  const files = { pid: path.join(dir, 'pid'), argv: path.join(dir, 'argv'), mark: path.join(dir, 'mark') };
  const env = {
    ...process.env, CHROME: wrapper, REDPEN_STATE_DIR: path.join(dir, 'state'),
    FAKE_HANG_ON: 'Browser.getVersion', FAKE_PID_FILE: files.pid, FAKE_ARGV_FILE: files.argv, FAKE_MARK_FILE: files.mark,
    ...extraEnv,
  };
  const out = path.join(dir, 'out');
  const child = spawn(process.execPath, [redpen, '--no-open', '--out', out, file], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', c => { stderr += c; });
  child.stdout.resume();
  const exited = once(child, 'exit').then(([code]) => code);
  return { dir, child, exited, files, out, stderr: () => stderr, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// 等條件成立；時限到就失敗。只看狀態，不固定等秒數。
async function until(check, what) {
  const end = Date.now() + LIMIT;
  while (!check()) {
    if (Date.now() > end) assert.fail(`逾時：${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

// 行程還活著？殭屍（已結束、沒被收掉）不算活著；沒有 /proc 的系統只看 kill(pid, 0)。
function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return true; }
}

// 假 Chrome 留下的痕跡：主行程的 pid、暫存設定檔（從它的 --user-data-dir= 取）。
function chromeTrace(s) {
  const pid = Number(readFileSync(s.files.pid, 'utf8'));
  const argv = JSON.parse(readFileSync(s.files.argv, 'utf8'));
  const profile = argv.find(a => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
  return { pid, profile };
}

test('C-142 Chrome 開得起來但不回第一個指令 → 到啟動上限後以 1 結束、stderr 說沒有回應；Chrome 主行程已結束、暫存設定檔已刪、沒有 feedback.json', { timeout: LIMIT }, async t => {
  // 上限改成 1 秒：1 毫秒時假 Chrome 還沒寫下 pid 就被收掉，測不到收尾
  const s = setup({ REDPEN_START_TIMEOUT_MS: '1000' });
  t.after(() => { if (s.child.exitCode === null) s.child.kill('SIGKILL'); s.cleanup(); });
  const code = await s.exited;
  assert.equal(code, 1, s.stderr());
  assert.match(s.stderr(), /沒有回應/);
  const { pid, profile } = chromeTrace(s);
  await until(() => !alive(pid), 'Chrome 主行程要結束');
  assert.equal(existsSync(profile), false, '暫存設定檔要刪掉');
  assert.equal(existsSync(path.join(s.out, 'feedback.json')), false, '不產生 feedback.json');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`C-143 等第一個回覆時只有 redpen 收到 ${signal} → 不等上限就以 2 結束；Chrome 主行程與暫存設定檔都收掉`, { timeout: LIMIT }, async t => {
    // 不設 REDPEN_START_TIMEOUT_MS：用預設上限；要證明的是訊號讓它提早結束
    const s = setup({ FAKE_MARK_ON: 'Browser.getVersion' });
    t.after(() => { if (s.child.exitCode === null) s.child.kill('SIGKILL'); s.cleanup(); });
    // 等假 Chrome 收到第一個指令（它會一直不回）：標記出現才送訊號
    await until(() => existsSync(s.files.mark), '假 Chrome 要收到第一個指令');
    const started = Date.now();
    s.child.kill(signal);   // 只送給 redpen，不送給 Chrome
    const code = await s.exited;
    assert.equal(code, 2, s.stderr());
    // 預設上限是 30 秒；訊號要讓它在那之前就結束（沒有 signal 時會等到上限才回 2）
    assert.ok(Date.now() - started < 10000, `不等上限：要在 10 秒內結束（實際 ${Date.now() - started} 毫秒）`);
    const { pid, profile } = chromeTrace(s);
    await until(() => !alive(pid), 'Chrome 主行程要結束');
    assert.equal(existsSync(profile), false, '暫存設定檔要刪掉');
  });
}

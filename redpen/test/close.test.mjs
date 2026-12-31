// 用假 Chrome（test/fake-chrome.mjs）測關閉的行為；不開真的瀏覽器，不需要 flock。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../lib/chrome.mjs';

const fake = fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url));
const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

// 包一層 shell，讓 CHROME 指向它；它 exec 假 Chrome，行程 pid 不變。
function fakeChrome(dir) {
  const wrapper = path.join(dir, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  return wrapper;
}

test('close() 以主行程 exit 為準：孫行程握著 stderr 也要在 3 秒內結束，並收掉它', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-close-'));
  const saved = { CHROME: process.env.CHROME, FAKE_HOLD_FILE: process.env.FAKE_HOLD_FILE };
  process.env.CHROME = fakeChrome(dir);
  process.env.FAKE_HOLD_FILE = path.join(dir, 'grandchild.pid');
  let grandchild;
  try {
    const browser = await launch();
    grandchild = Number(readFileSync(process.env.FAKE_HOLD_FILE, 'utf8'));
    assert.ok(alive(grandchild), '孫行程應該還在');
    const started = Date.now();
    await browser.close();
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 3000, `close 用了 ${elapsed} ms`);
    assert.equal(browser.proc.exitCode, 0);
  } finally {
    if (grandchild && alive(grandchild)) process.kill(grandchild, 'SIGKILL');
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('量完圖就關無頭 Chrome：圈圖期間假 Chrome 已經結束，SIGTERM 3 秒內結束', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-review-'));
  const file = path.join(dir, 'a.png');
  writeFileSync(file, png);
  const chromePid = path.join(dir, 'chrome.pid');
  const child = spawn(process.execPath, [redpen, '--no-open', file], {
    env: { ...process.env, CHROME: fakeChrome(dir), FAKE_PID_FILE: chromePid, REDPEN_STATE_DIR: path.join(dir, 'state') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  try {
    while (!/http:\/\/127\.0\.0\.1:\d+\/#c=/.test(stderr)) {
      if (child.exitCode !== null) assert.fail(`exited early: ${stderr}`);
      await sleep(30);
    }
    const pid = Number(readFileSync(chromePid, 'utf8'));
    assert.equal(alive(pid), false, '圈圖期間無頭 Chrome 不該還在');
    const started = Date.now();
    child.kill('SIGTERM');
    const [code] = await once(child, 'exit');
    assert.equal(code, 2, stderr);
    assert.ok(Date.now() - started < 3000, `SIGTERM 收尾用了 ${Date.now() - started} ms`);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('launch 失敗（CHROME 指向不存在的檔）會結束，不卡住', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-nochrome-'));
  const saved = process.env.CHROME;
  process.env.CHROME = path.join(dir, 'no-such-chrome');
  try {
    const started = Date.now();
    await assert.rejects(launch(), /Chrome 無法啟動/);
    assert.ok(Date.now() - started < 3000, `失敗用了 ${Date.now() - started} ms`);
    assert.equal(existsSync(path.join(dir, 'no-such-chrome')), false);
  } finally {
    if (saved === undefined) delete process.env.CHROME; else process.env.CHROME = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('轉檔中收到 Ctrl-C（Chrome 同時被殺）→ 2，不是 1', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-sigint-'));
  const file = path.join(dir, 'a.png');
  writeFileSync(file, png);
  const child = spawn(process.execPath, [redpen, '--no-open', file], {
    env: { ...process.env, CHROME: fakeChrome(dir), FAKE_SIGINT_PARENT: '1', REDPEN_STATE_DIR: path.join(dir, 'state') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  try {
    const [code] = await once(child, 'exit');
    assert.equal(code, 2, stderr);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('收尾中收到第二次訊號：結束碼不變、--out 沒有 .redpen、同一個 --out 能再用', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-second-'));
  const file = path.join(dir, 'a.png');
  writeFileSync(file, png);
  const out = path.join(dir, 'out');
  mkdirSync(out, { mode: 0o700 });
  const env = { ...process.env, CHROME: fakeChrome(dir), REDPEN_STATE_DIR: path.join(dir, 'state') };
  const run = (extraEnv) => {
    const child = spawn(process.execPath, [redpen, '--no-open', '--out', out, file], { env: { ...env, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    return { child, stderr: () => stderr };
  };
  const waitFor = async (state, text) => {
    while (!state.stderr().includes(text)) {
      if (state.child.exitCode !== null) assert.fail(`exited early: ${state.stderr()}`);
      await sleep(20);
    }
  };
  const first = run({ REDPEN_TEST_HOLD: 'teardown' });
  try {
    await waitFor(first, '#c=');
    first.child.kill('SIGTERM');
    await waitFor(first, 'redpen: hold teardown');
    first.child.kill('SIGTERM');
    const [code] = await once(first.child, 'exit');
    assert.equal(code, 2, first.stderr());
    assert.equal(readdirSync(out).includes('.redpen'), false, '收尾中的第二次訊號後不該留下 .redpen');
  } finally {
    if (first.child.exitCode === null) first.child.kill('SIGKILL');
  }
  const again = run({});
  try {
    await waitFor(again, '#c=');
    again.child.kill('SIGTERM');
    const [code] = await once(again.child, 'exit');
    assert.equal(code, 2, again.stderr());
    assert.doesNotMatch(again.stderr(), /不是空的/, '同一個 --out 應該能再用');
  } finally {
    if (again.child.exitCode === null) again.child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

// 暫時設定環境變數，跑完還原。
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]));
  Object.assign(process.env, vars);
  try { return await fn(); }
  finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

test('C-8 關閉後 Chrome 暫存設定檔已刪', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-profile-'));
  try {
    await withEnv({ CHROME: fakeChrome(dir) }, async () => {
      const browser = await launch();
      assert.equal(existsSync(browser.profile), true, '啟動後設定檔應該存在');
      await browser.close();
      assert.equal(existsSync(browser.profile), false, '關閉後設定檔要刪掉');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-27 Chrome 啟動旗標含封網 proxy 與 WebRTC 限制', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-flags-'));
  const argvFile = path.join(dir, 'argv.json');
  try {
    await withEnv({ CHROME: fakeChrome(dir), FAKE_ARGV_FILE: argvFile }, async () => {
      const browser = await launch();
      await browser.close();
    });
    const argv = JSON.parse(readFileSync(argvFile, 'utf8'));
    assert.ok(argv.includes('--proxy-server=http://127.0.0.1:1'), argv.join(' '));
    assert.ok(argv.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'), argv.join(' '));
    assert.ok(argv.includes('--webrtc-ip-handling-policy=disable_non_proxied_udp'), argv.join(' '));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-8 Chrome 不理會關閉要求時，close 會強制結束它', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-stubborn-'));
  const pidFile = path.join(dir, 'chrome.pid');
  let pid;
  try {
    await withEnv({ CHROME: fakeChrome(dir), FAKE_IGNORE_CLOSE: '1', FAKE_PID_FILE: pidFile }, async () => {
      const browser = await launch();
      pid = Number(readFileSync(pidFile, 'utf8'));
      assert.equal(alive(pid), true, '啟動後假 Chrome 應該在跑');
      await browser.close();
      assert.equal(browser.proc.signalCode, 'SIGKILL', '應該被強制結束');
      assert.equal(alive(pid), false, '強制結束後不該還活著');
    });
  } finally {
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C-8 刪不掉 Chrome 暫存設定檔 → stderr 講出位置，不吞掉', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-stuck-'));
  const lines = [];
  const original = console.error;
  let profile;
  try {
    console.error = (...args) => lines.push(args.join(' '));
    await withEnv({ CHROME: fakeChrome(dir) }, async () => {
      const browser = await launch();
      profile = browser.profile;
      // 裡面放一個檔、目錄不可寫：遞迴刪除會失敗
      writeFileSync(path.join(profile, 'stuck'), '');
      chmodSync(profile, 0o500);
      await browser.close();
    });
    assert.ok(lines.some(line => line.includes(profile) && line.includes('刪不掉')), lines.join('\n'));
  } finally {
    console.error = original;
    if (profile) { chmodSync(profile, 0o700); rmSync(profile, { recursive: true, force: true }); }
    rmSync(dir, { recursive: true, force: true });
  }
});

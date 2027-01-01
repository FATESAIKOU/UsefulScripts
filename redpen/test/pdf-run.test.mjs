// #87 runTool（C-105）：行程群組、逾時、中止。假工具是 sh 腳本；背景子行程的 pid 寫進檔案，測試只收自己記下的 pid。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runTool } from '../lib/render/run.mjs';

// 行程還活著：kill(0) 成功，而且不是殭屍（殭屍的 state 是 Z）。
function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
}
async function until(check, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return check();
}
const sh = (body, dir) => {
  const file = path.join(dir, `tool-${Math.random().toString(36).slice(2)}.sh`);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};
function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-run-'));
  return { dir, pidFile: path.join(dir, 'bg.pid'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
// 背景子行程：起在工具裡，pid 寫進 pidFile。測試結束時只收這個 pid。
const background = pidFile => `sleep 600 & echo $! > '${pidFile}'`;
const readPid = file => (existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0);

test('C-105 逾時：工具整個行程群組（含它起的背景子行程）被收掉；拒絕碼 TOOL_TIMEOUT', async () => {
  const box = sandbox();
  try {
    const tool = sh(`${background(box.pidFile)}\nsleep 600`, box.dir);
    await assert.rejects(runTool(tool, [], { timeoutMs: 400 }), error => error.code === 'TOOL_TIMEOUT');
    const bg = readPid(box.pidFile);
    assert.ok(bg > 0, '背景子行程有起來');
    assert.equal(await until(() => !alive(bg)), true, '背景子行程沒被收掉');
  } finally {
    const bg = readPid(box.pidFile);
    if (bg > 0 && alive(bg)) process.kill(bg, 'SIGKILL');
    box.cleanup();
  }
});

test('C-105 工具正常結束（結束碼 0）但留下背景子行程：群組也收掉，結果照回', async () => {
  const box = sandbox();
  try {
    const tool = sh(`${background(box.pidFile)}\nexit 0`, box.dir);
    assert.deepEqual(await runTool(tool, [], { timeoutMs: 5000 }), { code: 0 });
    const bg = readPid(box.pidFile);
    assert.ok(bg > 0);
    assert.equal(await until(() => !alive(bg)), true, '背景子行程沒被收掉');
  } finally {
    const bg = readPid(box.pidFile);
    if (bg > 0 && alive(bg)) process.kill(bg, 'SIGKILL');
    box.cleanup();
  }
});

test('C-105 中止（abort）：工具群組當場收掉；拒絕碼 TOOL_ABORTED', async () => {
  const box = sandbox();
  try {
    const tool = sh(`${background(box.pidFile)}\nsleep 600`, box.dir);
    const controller = new AbortController();
    const running = runTool(tool, [], { timeoutMs: 60000, signal: controller.signal });
    assert.equal(await until(() => readPid(box.pidFile) > 0), true, '背景子行程有起來');
    const bg = readPid(box.pidFile);
    controller.abort();
    await assert.rejects(running, error => error.code === 'TOOL_ABORTED');
    assert.equal(await until(() => !alive(bg)), true, '中止後背景子行程還活著');
  } finally {
    const bg = readPid(box.pidFile);
    if (bg > 0 && alive(bg)) process.kill(bg, 'SIGKILL');
    box.cleanup();
  }
});

test('C-105 已經中止、或時限已到（沒有剩的時間）：不起工具，直接拒絕', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(runTool('/bin/true', [], { signal: controller.signal }), error => error.code === 'TOOL_ABORTED');
  await assert.rejects(runTool('/bin/true', [], { timeoutMs: 0 }), error => error.code === 'TOOL_TIMEOUT');
});

test('C-105 工具的結束碼照回（不因非 0 而拒絕）；起不來的執行檔回 ENOENT', async () => {
  assert.deepEqual(await runTool('/bin/sh', ['-c', 'exit 3'], { timeoutMs: 5000 }), { code: 3 });
  await assert.rejects(runTool('/nonexistent/redpen-tool', [], { timeoutMs: 5000 }), error => error.code === 'ENOENT');
});

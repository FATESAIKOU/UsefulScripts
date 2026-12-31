import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
// 假的 HOME／狀態資料夾，不碰真的家目錄；CHROME 指向不存在的路徑，指令在開瀏覽器前就失敗。
function sandbox() {
  const root = mkdtempSync(path.join(tmpdir(), 'redpen-cli-'));
  const env = { ...process.env, HOME: root, REDPEN_STATE_DIR: path.join(root, 'state'), CHROME: path.join(root, 'no-such-chrome') };
  delete env.XDG_STATE_HOME;
  delete env.CLAUDE_CONFIG_DIR;
  return { root, env };
}
const run = (args, env) => spawnSync(process.execPath, [redpen, ...args], { env, encoding: 'utf8', timeout: 20000 });

test('C-1 沒有檔案或不認得的選項 → 1、stdout 空、stderr 有用法；--help、--version → 0', () => {
  const { root, env } = sandbox();
  try {
    let result = run([], env);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /用法/);
    result = run(['--bogus', 'a.png'], env);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /用法/);
    result = run(['--help'], env);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /用法/);
    result = run(['--version'], env);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /redpen \d/);
    assert.deepEqual(readdirSync(path.join(root)).filter(n => n.startsWith('redpen-')), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('C-2 檔案不存在、目錄、不支援的副檔名、重複 → 1、指出哪個檔、沒開瀏覽器', () => {
  const { root, env } = sandbox();
  try {
    const file = path.join(root, 'a.png');
    writeFileSync(file, png);
    const folder = path.join(root, 'dir.png');
    mkdirSync(folder);
    // HTML、PDF 都支援了；不支援的副檔名改用 .docx
    const html = path.join(root, 'page.docx');
    writeFileSync(html, 'not a real docx');
    const cases = [
      [path.join(root, 'missing.png'), 'missing.png'],
      [folder, 'dir.png'],
      [html, 'page.docx'],
      [file, 'a.png', file, '重複'],
    ];
    for (const [target, label, second, reason] of cases) {
      const args = second ? [target, second] : [target];
      const result = run(['--no-open', ...args], env);
      assert.equal(result.status, 1, `${label}: ${result.stderr}`);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, new RegExp(label.replace(/[.]/g, '\\.')));
      if (reason) assert.match(result.stderr, new RegExp(reason));
      assert.doesNotMatch(result.stderr, /redpen: http/, '不該開埠');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('C-3 Chrome 指向不存在的路徑 → 1、指出工具名與裝法', () => {
  const { root, env } = sandbox();
  try {
    const file = path.join(root, 'a.png');
    writeFileSync(file, png);
    const result = run(['--no-open', file], env);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Google Chrome/);
    assert.match(result.stderr, /CHROME/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('C-7 C-67 檢查通過後 stderr 第一行是 dir；失敗後 redpen 建的資料夾與檔都刪掉、原有的空資料夾回到空的', () => {
  const { root, env } = sandbox();
  try {
    const file = path.join(root, 'a.png');
    writeFileSync(file, png);
    const existing = path.join(root, 'existing');
    mkdirSync(existing, { mode: 0o700 });
    const made = path.join(root, 'made');
    const cases = [[existing, true], [made, false]];
    for (const [out, keep] of cases) {
      const result = run(['--no-open', '--out', out, file], env);
      assert.equal(result.status, 1, result.stderr);
      const firstLine = result.stderr.split('\n')[0];
      assert.match(firstLine, /^redpen: dir /, result.stderr);
      if (keep) assert.deepEqual(readdirSync(existing), [], '原有的空資料夾要回到空的');
      else assert.equal(existsSync(made), false, '它建的資料夾要刪掉');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('C-5 發布前 SIGINT、SIGTERM → 2、stdout 空、沒有 feedback.json、草稿在', async () => {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const { root, env } = sandbox();
    try {
      const file = path.join(root, 'a.png');
      writeFileSync(file, png);
      const out = path.join(root, 'out');
      mkdirSync(out, { mode: 0o700 });
      const child = spawn(process.execPath, [redpen, '--no-open', '--out', out, file], { env: { ...env, REDPEN_TEST_HOLD: 'after_snapshot' }, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      const exit = once(child, 'exit');
      while (!stderr.includes('redpen: hold after_snapshot')) {
        assert.equal(child.exitCode, null, `行程先結束了：${stderr}`);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      child.kill(signal);
      const [code] = await exit;
      assert.equal(code, 2, stderr);
      assert.equal(stdout, '', `${signal}: stdout 應該是空的`);
      assert.equal(existsSync(path.join(out, 'feedback.json')), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('檔名的控制字元在錯誤訊息裡跳脫（不改寫終端畫面）', () => {
  const { root, env } = sandbox();
  try {
    const result = run(['--no-open', path.join(root, 'x\ny\x1b[2J.png')], env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /x\\ny\\u001b\[2J\.png/);
    assert.equal(result.stderr.split('\n').filter(line => line.startsWith('y')).length, 0, '不該有原始換行');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

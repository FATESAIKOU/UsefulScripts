import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSkill } from '../lib/skill.mjs';
import { planFile, validateMarks, writeResult } from '../lib/result.mjs';
import { reserveOutput, snapshot } from '../lib/store.mjs';

const redpenDir = fileURLToPath(new URL('..', import.meta.url));
const redpen = path.join(redpenDir, 'redpen.mjs');
const usage = path.join(redpenDir, 'AI-USAGE.md');
const isRoot = process.getuid?.() === 0;
const skip = isRoot ? '以 root 執行時權限擋不住' : false;

// 假 HOME 與假狀態資料夾；CHROME 指向不存在的路徑，指令若誤啟動瀏覽器就會失敗。
async function withSandbox(fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'redpen-skill-'));
  const home = path.join(root, 'home');
  mkdirSync(home);
  const env = { ...process.env, HOME: home, REDPEN_STATE_DIR: path.join(root, 'state'), CHROME: path.join(root, 'no-such-chrome') };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.XDG_STATE_HOME;
  try { await fn({ root, home, env }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

const cli = (args, env, { script = redpen, cwd } = {}) => spawnSync(process.execPath, [script, ...args], { env, cwd, encoding: 'utf8', timeout: 20000 });
const direct = (sb, action, version = '0.1.0') => runSkill(action, { redpenPath: realpathSync(redpen), usagePath: usage, version, env: { HOME: sb.home } });
const claudeSkill = home => path.join(home, '.claude', 'skills', 'redpen', 'SKILL.md');
const agentSkill = home => path.join(home, '.agents', 'skills', 'redpen', 'SKILL.md');
const skillCmd = script => `node '${script.replaceAll("'", "'\\''")}'`;
// 某位置那一行的結果文字（路徑：訊息）。
const msgOf = (result, file) => result.stdout.split('\n').find(line => line.startsWith(`${file}: `))?.slice(file.length + 2);
// 目錄樹的快照（型別、權限、inode、大小、時間）：用來證明沒寫、沒改、沒建。
function tree(dir) {
  const out = [];
  const walk = full => {
    for (const name of readdirSync(full).sort()) {
      const p = path.join(full, name);
      const st = lstatSync(p);
      out.push([path.relative(dir, p), st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : 'file', st.mode & 0o777, st.ino, st.size, st.mtimeMs].join(' '));
      if (st.isDirectory()) walk(p);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}
// 檢查標記行：雜湊算它之前的全部位元組，標記後只能是一個換行。回傳版本。
function checkMarker(file) {
  const bytes = readFileSync(file);
  const at = bytes.toString('latin1').lastIndexOf('\n<!-- redpen-skill v=') + 1;
  const mark = bytes.subarray(at).toString('utf8');
  const m = mark.match(/^<!-- redpen-skill v=(\S+) sha256=([0-9a-f]{64}) -->\n$/);
  assert.ok(m, `標記行格式不對：${JSON.stringify(mark)}`);
  assert.equal(createHash('sha256').update(bytes.subarray(0, at)).digest('hex'), m[2]);
  return m[1];
}

test('C-73 真的家目錄沒被碰：測試前後真 HOME 的兩個 skill 位置 lstat 不變', async () => {
  const real = homedir();
  const spots = [path.join(real, '.claude', 'skills', 'redpen'), path.join(real, '.agents', 'skills', 'redpen')];
  const stamp = p => { try { const s = lstatSync(p); return `${s.ino} ${s.mtimeMs}`; } catch (error) { return error.code; } };
  const before = spots.map(stamp);
  await withSandbox(sb => {
    assert.notEqual(sb.home, real);
    for (const action of ['install', 'status', 'remove']) assert.equal(cli(['skill', action], sb.env).status, 0);
  });
  assert.deepEqual(spots.map(stamp), before);
});

test('C-73 假 HOME 上 install → 兩個位置各一個 SKILL.md：標題、欄位、指令路徑、標記都對', () => withSandbox(sb => {
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 0, result.stderr);
  const cmd = skillCmd(realpathSync(redpen));
  for (const file of [claudeSkill(sb.home), agentSkill(sb.home)]) {
    const text = readFileSync(file, 'utf8');
    assert.equal(text.split('\n')[0], '---');
    assert.match(text, /^name: redpen$/m);
    assert.match(text, /^description: .+$/m);
    assert.doesNotMatch(text, /\{\{REDPEN\}\}/);
    assert.ok(text.includes(cmd), `指令應該是 ${cmd}`);
    assert.equal(checkMarker(file), '0.1.0');
  }
}));

test('C-73 路徑含空白、單引號、$ 時，代入的指令照原意解讀', () => withSandbox(sb => {
  const copy = path.join(sb.root, "it's $HOME dir", 'redpen');
  mkdirSync(path.dirname(copy), { recursive: true });
  cpSync(redpenDir, copy, { recursive: true });
  const copied = path.join(copy, 'redpen.mjs');
  const result = cli(['skill', 'install'], sb.env, { script: copied });
  assert.equal(result.status, 0, result.stderr);
  const cmd = skillCmd(realpathSync(copied));
  assert.ok(readFileSync(claudeSkill(sb.home), 'utf8').includes(cmd));
  const run = spawnSync('/bin/sh', ['-c', `${cmd} --version`], { encoding: 'utf8' });
  assert.equal(run.stdout, 'redpen 0.1.0\n');
}));

test('C-73 路徑含反引號或換行 → 1、stderr 有原因、兩個位置都沒寫', () => withSandbox(sb => {
  for (const name of ['bad`dir', 'bad\ndir']) {
    const copy = path.join(sb.root, name, 'redpen');
    mkdirSync(path.dirname(copy), { recursive: true });
    cpSync(redpenDir, copy, { recursive: true });
    const before = tree(sb.home);
    const result = cli(['skill', 'install'], sb.env, { script: path.join(copy, 'redpen.mjs') });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /反引號或換行/);
    assert.deepEqual(tree(sb.home), before);
  }
}));

test('C-73 設了 CLAUDE_CONFIG_DIR → Claude 那份在它底下，~/.claude 不被建立', () => withSandbox(sb => {
  const cfg = path.join(sb.root, 'cfg');
  const result = cli(['skill', 'install'], { ...sb.env, CLAUDE_CONFIG_DIR: cfg });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(checkMarker(path.join(cfg, 'skills', 'redpen', 'SKILL.md')), '0.1.0');
  assert.equal(existsSync(path.join(sb.home, '.claude')), false);
}));

test('C-74 再跑一次 install → 檔案不被改寫（同 inode）、已是最新、0', () => withSandbox(sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const file = claudeSkill(sb.home);
  const before = lstatSync(file);
  const again = cli(['skill', 'install'], sb.env);
  assert.equal(again.status, 0);
  assert.equal(msgOf(again, file), '已是最新');
  assert.equal(msgOf(again, agentSkill(sb.home)), '已是最新');
  const after = lstatSync(file);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
}));

test('C-74 舊版（雜湊相符、內容不同）→ install 更新成目前版本', () => withSandbox(async sb => {
  assert.equal(cli(['skill', 'remove'], sb.env).status, 0);
  await direct(sb, 'install', '0.0.9');
  assert.equal(checkMarker(claudeSkill(sb.home)), '0.0.9');
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(msgOf(result, claudeSkill(sb.home)), '已更新');
  assert.equal(msgOf(result, agentSkill(sb.home)), '已更新');
  assert.equal(checkMarker(claudeSkill(sb.home)), '0.1.0');
}));

test('C-75 被改過（標記後多一行）→ 不動、跳過：被改過、1；另一位置照常處理', () => withSandbox(sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const file = claudeSkill(sb.home);
  writeFileSync(file, `${readFileSync(file, 'utf8')}多的一行\n`);
  const changed = readFileSync(file);
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 1);
  assert.equal(msgOf(result, file), '跳過：被改過');
  assert.equal(msgOf(result, agentSkill(sb.home)), '已是最新');
  assert.deepEqual(readFileSync(file), changed);
}));

test('C-75 沒有標記（別人的 SKILL.md）→ 不動、跳過：不是 redpen 裝的、1；另一位置照常裝', () => withSandbox(sb => {
  const agent = agentSkill(sb.home);
  mkdirSync(path.dirname(agent), { recursive: true });
  writeFileSync(agent, '# 我自己的 skill\n');
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 1);
  assert.equal(msgOf(result, agent), '跳過：不是 redpen 裝的');
  assert.equal(readFileSync(agent, 'utf8'), '# 我自己的 skill\n');
  assert.equal(msgOf(result, claudeSkill(sb.home)), '已安裝');
}));

test('C-75 資料夾或檔是連結 → 不動、跳過：不是 redpen 裝的、1，連結指到的東西不被寫', () => withSandbox(sb => {
  const elsewhere = path.join(sb.root, 'elsewhere');
  mkdirSync(elsewhere);
  mkdirSync(path.join(sb.home, '.claude', 'skills'), { recursive: true });
  symlinkSync(elsewhere, path.join(sb.home, '.claude', 'skills', 'redpen'));
  const linked = path.join(sb.root, 'linked.md');
  writeFileSync(linked, 'x');
  mkdirSync(path.join(sb.home, '.agents', 'skills', 'redpen'), { recursive: true });
  symlinkSync(linked, agentSkill(sb.home));
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 1);
  assert.equal(msgOf(result, claudeSkill(sb.home)), '跳過：不是 redpen 裝的');
  assert.equal(msgOf(result, agentSkill(sb.home)), '跳過：不是 redpen 裝的');
  assert.deepEqual(readdirSync(elsewhere), []);
  assert.equal(readFileSync(linked, 'utf8'), 'x');
}));

test('C-75 排除原因後重跑 install → 已裝好的不改寫（已是最新）、缺的補齊、0', () => withSandbox(sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const file = claudeSkill(sb.home);
  writeFileSync(file, `${readFileSync(file, 'utf8')}多的一行\n`);
  assert.equal(cli(['skill', 'install'], sb.env).status, 1);
  rmSync(file);
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(msgOf(result, file), '已安裝');
  assert.equal(msgOf(result, agentSkill(sb.home)), '已是最新');
}));

test('C-76 remove 只刪自己裝且沒改過的；空的 redpen/ 一併刪，skills/ 不刪', () => withSandbox(sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const result = cli(['skill', 'remove'], sb.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(msgOf(result, claudeSkill(sb.home)), '已移除');
  assert.equal(msgOf(result, agentSkill(sb.home)), '已移除');
  for (const dir of [path.join(sb.home, '.claude', 'skills', 'redpen'), path.join(sb.home, '.agents', 'skills', 'redpen')]) assert.equal(existsSync(dir), false);
  assert.ok(existsSync(path.join(sb.home, '.claude', 'skills')));
  assert.ok(existsSync(path.join(sb.home, '.agents', 'skills')));
  const again = cli(['skill', 'remove'], sb.env);
  assert.equal(again.status, 0);
  assert.equal(msgOf(again, claudeSkill(sb.home)), '沒有安裝');
}));

test('C-76 remove 遇到被改過的 → 不動、跳過、1', () => withSandbox(sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const file = claudeSkill(sb.home);
  writeFileSync(file, `${readFileSync(file, 'utf8')}多的一行\n`);
  const changed = readFileSync(file);
  const result = cli(['skill', 'remove'], sb.env);
  assert.equal(result.status, 1);
  assert.equal(msgOf(result, file), '跳過：被改過');
  assert.deepEqual(readFileSync(file), changed);
}));

test('C-76 status 只讀、印兩個位置的狀態與版本；不寫任何東西', async () => withSandbox(async sb => {
  const before = tree(sb.home);
  const none = cli(['skill', 'status'], sb.env);
  assert.equal(none.status, 0);
  assert.equal(msgOf(none, claudeSkill(sb.home)), '未安裝');
  assert.deepEqual(tree(sb.home), before);

  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const latest = cli(['skill', 'status'], sb.env);
  assert.equal(msgOf(latest, claudeSkill(sb.home)), '最新（v0.1.0）');

  await direct(sb, 'install', '0.0.9');
  const old = cli(['skill', 'status'], sb.env);
  assert.equal(old.status, 0);
  assert.equal(msgOf(old, claudeSkill(sb.home)), '舊版（已裝 v0.0.9，目前 v0.1.0）');

  const file = claudeSkill(sb.home);
  writeFileSync(file, `${readFileSync(file, 'utf8')}多的一行\n`);
  const modified = cli(['skill', 'status'], sb.env);
  assert.equal(modified.status, 0);
  assert.equal(msgOf(modified, file), '被改過（已裝 v0.0.9，目前 v0.1.0）');

  rmSync(path.join(sb.home, '.agents'), { recursive: true, force: true });
  mkdirSync(path.dirname(agentSkill(sb.home)), { recursive: true });
  writeFileSync(agentSkill(sb.home), '別人的\n');
  const foreign = cli(['skill', 'status'], sb.env);
  assert.equal(msgOf(foreign, agentSkill(sb.home)), '不是 redpen 裝的');

  const snapshot = tree(sb.home);
  cli(['skill', 'status'], sb.env);
  assert.deepEqual(tree(sb.home), snapshot);
}));

test('C-77 --help、--version、skill status、圈選指令之後，兩個 skill 位置都不存在也沒被建立', () => withSandbox(sb => {
  const png = path.join(sb.root, 'a.png');
  writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64'));
  for (const args of [['--help'], ['--version'], ['skill', 'status'], ['--no-open', '--out', path.join(sb.root, 'out'), png]]) {
    cli(args, sb.env);
    assert.deepEqual(tree(sb.home), [], args.join(' '));
  }
}));

test('C-77 skill 子指令不讀不寫別的 skill', async () => withSandbox(async sb => {
  const other = [path.join(sb.home, '.claude', 'skills', 'other'), path.join(sb.home, '.agents', 'skills', 'other')];
  for (const dir of other) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'SKILL.md'), '別人的 skill\n');
  }
  const before = other.map(tree);
  for (const action of ['install', 'status', 'remove', 'install']) assert.equal(cli(['skill', action], sb.env).status, 0);
  assert.deepEqual(other.map(tree), before);
  assert.equal(readFileSync(path.join(other[0], 'SKILL.md'), 'utf8'), '別人的 skill\n');
}));

test('C-99 --help 列出四種用法（含 render、skill）→ 0', () => {
  const result = cli(['--help'], process.env);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /redpen render --marks/);
  assert.match(result.stdout, /redpen skill install \| remove \| status/);
  assert.match(result.stdout, /redpen --help \| --version/);
});

test('C-99 redpen skill 缺動作、不認得的動作或多餘參數 → 1、stderr 有用法、stdout 空，兩個位置不讀不寫', () => withSandbox(sb => {
  const before = tree(sb.home);
  for (const args of [['skill'], ['skill', 'uninstall'], ['skill', 'install', '--force'], ['skill', 'status', 'x']]) {
    const result = cli(args, sb.env);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /用法/);
    assert.deepEqual(tree(sb.home), before);
  }
}));

test('C-100 install 印每位置一行、新建資料夾另列；不啟動 Chrome、不開埠、不建輸出資料夾', () => withSandbox(sb => {
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/已建立資料夾$/gm).length, 6);
  assert.equal(result.stdout.match(/: 已安裝$/gm).length, 2);
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout, /http|redpen: dir/);
  assert.equal(cli(['skill', 'install'], sb.env).stdout.match(/: 已是最新$/gm).length, 2);
  assert.equal(msgOf(cli(['skill', 'status'], sb.env), claudeSkill(sb.home)), '最新（v0.1.0）');
  const removed = cli(['skill', 'remove'], sb.env);
  assert.equal(removed.status, 0);
  assert.equal(removed.stdout.match(/: 已移除$/gm).length, 2);
  assert.equal(cli(['skill', 'status'], sb.env).stdout.match(/: 未安裝$/gm).length, 2);
}));

test('C-101 裝出來的 SKILL.md 有 render --marks 的用法，指令前段是代入後的 node …', () => withSandbox(sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const cmd = skillCmd(realpathSync(redpen));
  for (const file of [claudeSkill(sb.home), agentSkill(sb.home)]) {
    const text = readFileSync(file, 'utf8');
    assert.ok(text.includes(`${cmd} render --marks `), '缺 render --marks 的用法');
    for (const line of text.split('\n').filter(l => l.includes('node '))) assert.ok(line.includes(cmd), `指令段不一致：${line}`);
  }
}));

test('C-107 HOME 相對 → skill 三個動作都 1、stderr 有原因、stdout 空，什麼都不建不寫', () => withSandbox(sb => {
  for (const action of ['install', 'remove', 'status']) {
    const result = cli(['skill', action], { ...sb.env, HOME: 'rel-home' }, { cwd: sb.root });
    assert.equal(result.status, 1, action);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /HOME 不是絕對路徑/);
  }
  assert.equal(existsSync(path.join(sb.root, 'rel-home')), false);
}));

test('C-107 CLAUDE_CONFIG_DIR 相對 → skill 三個動作都 1、stderr 有原因、什麼都不建不寫', () => withSandbox(sb => {
  const before = tree(sb.home);
  for (const action of ['install', 'remove', 'status']) {
    const result = cli(['skill', action], { ...sb.env, CLAUDE_CONFIG_DIR: 'cfg' }, { cwd: sb.root });
    assert.equal(result.status, 1, action);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /CLAUDE_CONFIG_DIR 不是絕對路徑/);
  }
  assert.equal(existsSync(path.join(sb.root, 'cfg')), false);
  assert.deepEqual(tree(sb.home), before);
}));

test('C-108 暫存檔建在 redpen/ 外：skills/ 唯讀 → 該位置 失敗：EACCES，redpen/ 裡不多任何東西', { skip }, () => withSandbox(sb => {
  const skills = path.join(sb.home, '.claude', 'skills');
  const dir = path.join(skills, 'redpen');
  mkdirSync(dir, { recursive: true });
  chmodSync(skills, 0o500);
  try {
    const result = cli(['skill', 'install'], sb.env);
    assert.equal(result.status, 1);
    assert.equal(msgOf(result, claudeSkill(sb.home)), '失敗：EACCES');
    assert.deepEqual(readdirSync(dir), []);
  } finally { chmodSync(skills, 0o700); }
}));

test('C-108 skills/ 裡留有 .redpen-tmp-*、redpen/ 是空的 → install 照常成功、0', () => withSandbox(sb => {
  const skills = path.join(sb.home, '.claude', 'skills');
  mkdirSync(path.join(skills, 'redpen'), { recursive: true });
  writeFileSync(path.join(skills, '.redpen-tmp-abc123'), 'stale');
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(msgOf(result, claudeSkill(sb.home)), '已安裝');
}));

test('C-109 建了資料夾之後才失敗 → 這次建的空資料夾刪掉、不列；假 HOME 仍是空的', { skip }, () => withSandbox(sb => {
  const result = spawnSync('/bin/sh', ['-c', 'umask 0200 && exec "$0" "$@"', process.execPath, redpen, 'skill', 'install'], { env: sb.env, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout.match(/失敗：EACCES$/gm).length, 2);
  assert.doesNotMatch(result.stdout, /已建立資料夾/);
  assert.deepEqual(readdirSync(sb.home), []);
}));

test('C-110 空的假 HOME 上 install → 0；新建的 redpen/ 與以上權限 0700，每個一行「已建立資料夾」', () => withSandbox(sb => {
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 0, result.stderr);
  const dirs = ['.claude', '.claude/skills', '.claude/skills/redpen', '.agents', '.agents/skills', '.agents/skills/redpen'].map(rel => path.join(sb.home, rel));
  for (const dir of dirs) {
    assert.equal(lstatSync(dir).mode & 0o777, 0o700, dir);
    assert.ok(result.stdout.includes(`${dir}: 已建立資料夾\n`), dir);
  }
  assert.equal(result.stdout.match(/已建立資料夾$/gm).length, 6);
}));

test('C-110 資料夾已存在 → 權限不變、不列', () => withSandbox(sb => {
  const existing = path.join(sb.home, '.claude');
  mkdirSync(existing);
  chmodSync(existing, 0o755);
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lstatSync(existing).mode & 0o777, 0o755);
  assert.equal(result.stdout.includes(`${existing}: 已建立資料夾`), false);
  assert.equal(result.stdout.match(/已建立資料夾$/gm).length, 5);
}));

// 測試專用的前載：固定暫存檔名（randomBytes）、或讓 link() 前一刻別人的檔冒出來（競態）。只在測試子行程裡生效。
function preload(sb, { fixedRandom = false, raceLink = false } = {}) {
  const file = path.join(sb.root, `preload-${fixedRandom ? 'r' : ''}${raceLink ? 'l' : ''}.mjs`);
  writeFileSync(file, [
    "import crypto from 'node:crypto';",
    "import fsp from 'node:fs/promises';",
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    fixedRandom ? 'crypto.randomBytes = n => Buffer.alloc(n, 0xab);' : '',
    raceLink ? "const realLink = fsp.link; fsp.link = async (from, to) => { fs.writeFileSync(to, 'theirs'); return realLink(from, to); };" : '',
    'syncBuiltinESMExports();',
  ].join('\n'));
  return pathToFileURL(file).href;
}
const cliPre = (args, env, importUrl) => spawnSync(process.execPath, ['--import', importUrl, redpen, ...args], { env, encoding: 'utf8', timeout: 20000 });

test('C-75 redpen/ 有別的東西、沒有 SKILL.md → 跳過：不是 redpen 裝的、1，不裝進別人的資料夾', () => withSandbox(sb => {
  const dir = path.join(sb.home, '.claude', 'skills', 'redpen');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'notes.txt'), '別人的');
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 1);
  assert.equal(msgOf(result, claudeSkill(sb.home)), '跳過：不是 redpen 裝的');
  assert.equal(existsSync(claudeSkill(sb.home)), false);
  assert.equal(readFileSync(path.join(dir, 'notes.txt'), 'utf8'), '別人的');
}));

test('C-75 SKILL.md 是連結，指到一份內容完全有效的 redpen 檔 → 不算 redpen 裝的，連結指到的不動', () => withSandbox(async sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const real = claudeSkill(sb.home);
  const copy = path.join(sb.root, 'copy.md');
  writeFileSync(copy, readFileSync(real));
  rmSync(real);
  symlinkSync(copy, real);
  const before = readFileSync(copy);
  const result = cli(['skill', 'install'], sb.env);
  assert.equal(result.status, 1);
  assert.equal(msgOf(result, real), '跳過：不是 redpen 裝的');
  assert.deepEqual(readFileSync(copy), before);
  assert.equal(msgOf(cli(['skill', 'status'], sb.env), real), '不是 redpen 裝的');
}));

test('C-73 新裝時別人的檔剛好冒出來 → 失敗：EEXIST、不蓋（link 不改成 rename）', () => withSandbox(sb => {
  const result = cliPre(['skill', 'install'], sb.env, preload(sb, { raceLink: true }));
  assert.equal(result.status, 1);
  assert.equal(msgOf(result, claudeSkill(sb.home)), '失敗：EEXIST');
  assert.equal(readFileSync(claudeSkill(sb.home), 'utf8'), 'theirs');
}));

test('C-108 暫存檔獨佔建立（wx）：同名的檔已存在 → 失敗：EEXIST，別人的暫存檔不動', { skip }, () => withSandbox(sb => {
  const skills = path.join(sb.home, '.claude', 'skills');
  mkdirSync(skills, { recursive: true });
  writeFileSync(path.join(skills, '.redpen-tmp-abababababab'), 'mine');
  const result = cliPre(['skill', 'install'], sb.env, preload(sb, { fixedRandom: true }));
  assert.equal(result.status, 1);
  assert.equal(msgOf(result, claudeSkill(sb.home)), '失敗：EEXIST');
  assert.equal(readFileSync(path.join(skills, '.redpen-tmp-abababababab'), 'utf8'), 'mine');
}));

test('C-108 成功後 skills/ 裡不留暫存檔（新裝與更新各一次）', () => withSandbox(async sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const leftovers = () => [claudeSkill(sb.home), agentSkill(sb.home)].map(f => readdirSync(path.dirname(path.dirname(f))).filter(n => n.startsWith('.redpen-tmp-')));
  assert.deepEqual(leftovers(), [[], []]);
  assert.equal(cli(['skill', 'remove'], sb.env).status, 0);
  await direct(sb, 'install', '0.0.9');
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  assert.deepEqual(leftovers(), [[], []]);
}));

test('C-76 remove 只刪 SKILL.md；資料夾裡別的檔不動，回報說留著', () => withSandbox(sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const dir = path.join(sb.home, '.claude', 'skills', 'redpen');
  writeFileSync(path.join(dir, 'notes.txt'), '別人的');
  const result = cli(['skill', 'remove'], sb.env);
  assert.equal(result.status, 0);
  assert.equal(msgOf(result, claudeSkill(sb.home)), '已移除（資料夾留著，裡面還有別的東西）');
  assert.equal(readFileSync(path.join(dir, 'notes.txt'), 'utf8'), '別人的');
  assert.equal(existsSync(claudeSkill(sb.home)), false);
}));

test('C-76 remove 時 SKILL.md 刪了、資料夾刪不掉（skills/ 唯讀）→ 失敗：EACCES 並說明已移除、資料夾留著，1', { skip }, () => withSandbox(sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const skills = path.join(sb.home, '.claude', 'skills');
  chmodSync(skills, 0o500);
  try {
    const result = cli(['skill', 'remove'], sb.env);
    assert.equal(result.status, 1);
    assert.equal(msgOf(result, claudeSkill(sb.home)), '失敗：EACCES（SKILL.md 已移除，資料夾留著）');
    assert.equal(existsSync(claudeSkill(sb.home)), false);
    assert.ok(existsSync(path.join(skills, 'redpen')));
  } finally { chmodSync(skills, 0o700); }
}));

test('C-76 版本字串含控制字元 → 不算 redpen 裝的；status 不把 ESC 印到終端', () => withSandbox(sb => {
  assert.equal(cli(['skill', 'install'], sb.env).status, 0);
  const file = claudeSkill(sb.home);
  const bytes = readFileSync(file).toString('latin1');
  const head = bytes.slice(0, bytes.lastIndexOf('<!-- redpen-skill v='));
  const digest = createHash('sha256').update(Buffer.from(head, 'latin1')).digest('hex');
  writeFileSync(file, Buffer.from(`${head}<!-- redpen-skill v=0.1.0\u001b[31m sha256=${digest} -->\n`, 'latin1'));
  const result = cli(['skill', 'status'], sb.env);
  assert.equal(result.status, 0);
  assert.equal(msgOf(result, file), '不是 redpen 裝的');
  assert.doesNotMatch(result.stdout, /\u001b/);
}));

// C-45：照 DESIGN 第 9 節檢查 feedback.json 的欄位名、型別、值域；dir 給了就另查截圖檔在不在。
const KINDS = ['html', 'pdf', 'pptx', 'image', 'text'];
const INPUTS = ['typed', 'phrase'];
const keys = (obj, want) => assert.deepEqual(Object.keys(obj).sort(), [...want].sort(), `欄位名不對：${Object.keys(obj)}`);
const isInt = v => Number.isInteger(v);
function checkFeedback(fb, dir) {
  keys(fb, ['schema', 'dir', 'files']);
  assert.equal(fb.schema, 1);
  assert.ok(path.isAbsolute(fb.dir));
  assert.ok(Array.isArray(fb.files) && fb.files.length >= 1);
  for (const file of fb.files) {
    keys(file, ['path', 'sha256', 'changed', 'kind', 'pages', 'warnings', 'screenshots', 'comments']);
    assert.ok(path.isAbsolute(file.path));
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
    assert.equal(typeof file.changed, 'boolean');
    assert.ok(KINDS.includes(file.kind), `kind ${file.kind}`);
    assert.ok(isInt(file.pages) && file.pages >= 1);
    assert.ok(Array.isArray(file.warnings) && file.warnings.every(w => typeof w === 'string'));
    const shots = new Map();
    for (const shot of file.screenshots) {
      keys(shot, ['file', 'page', 'width', 'height', 'region']);
      assert.ok(isInt(shot.page) && shot.page >= 1 && shot.page <= file.pages);
      assert.ok(isInt(shot.width) && shot.width >= 1 && isInt(shot.height) && shot.height >= 1);
      assert.ok(shot.file.endsWith('.png'));
      assert.ok(Array.isArray(shot.region) && shot.region.length === 4 && shot.region.every(isInt));
      const [, , rw, rh] = shot.region;
      assert.ok(rw >= 1 && rh >= 1, '區域寬高要 ≥1');
      // 區域比例和截圖比例相符（縮放取整造成的誤差在 2% 內）。
      assert.ok(Math.abs(rw / rh - shot.width / shot.height) / (shot.width / shot.height) < 0.02, `region 與截圖比例不符：${shot.file}`);
      if (dir) assert.ok(existsSync(path.join(dir, shot.file)), `截圖不在：${shot.file}`);
      shots.set(shot.file, shot);
    }
    let expectN = 1;
    for (const c of file.comments) {
      keys(c, ['n', 'page', 'screenshot', 'box_px', 'element', 'line', 'pointed_at', 'element_text', 'comment', 'input']);
      assert.equal(c.n, expectN++, '編號要從 1 連續');
      assert.ok(isInt(c.page) && c.page >= 1 && c.page <= file.pages);
      const shot = shots.get(c.screenshot);
      assert.ok(shot && shot.page === c.page, '截圖要是同頁的那張');
      if (c.box_px !== null) {
        assert.ok(Array.isArray(c.box_px) && c.box_px.length === 4 && c.box_px.every(isInt));
        const [x, y, w, h] = c.box_px;
        assert.ok(x >= 0 && y >= 0 && w >= 1 && h >= 1 && x + w <= shot.width && y + h <= shot.height, 'box_px 超出截圖');
      }
      assert.ok(c.element === null || typeof c.element === 'string');
      assert.ok(c.line === null || isInt(c.line));
      assert.ok(typeof c.pointed_at === 'string' && Array.from(c.pointed_at).length >= 1 && Array.from(c.pointed_at).length <= 40);
      assert.ok(c.element_text === null || typeof c.element_text === 'string');
      assert.ok(typeof c.comment === 'string' && c.comment.trim().length >= 1 && Array.from(c.comment.trim()).length <= 2000);
      assert.ok(INPUTS.includes(c.input));
    }
  }
}

// 假的 PNG 內容（只給寫檔用，不解碼）。
const SLIDE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');

test('C-45 AI-USAGE.md 的 JSON 範例過 checkFeedback；真的 feedback.json（同一個寫檔流程）也過，改壞就紅', () => withSandbox(sb => {
  // 範例：只有一個 json 區塊，解得開、過檢查。
  const blocks = [...readFileSync(usage, 'utf8').matchAll(/```json\n([\s\S]*?)```/g)].map(m => m[1]);
  assert.equal(blocks.length, 1);
  checkFeedback(JSON.parse(blocks[0]), null);

  // 真的輸出：用 result.mjs 的寫檔流程（和圈選送出、render 同一支），只是不開瀏覽器。
  const inputs = ['slide-01.png', 'slide-02.png'].map(name => {
    const file = path.join(sb.root, name);
    writeFileSync(file, SLIDE);
    return snapshot(file);
  });
  const output = reserveOutput(path.join(sb.root, 'out'));
  const pages = [{ width: 200, height: 100, items: [], tiles: [] }];
  const files = inputs.map(snap => ({ snap, kind: 'image', warnings: [], pages }));
  const marks = [[{ page: 1, box: [10, 10, 50, 20], itemId: null, label: '位置', comment: '字太小', input: 'typed' }], []];
  const planned = files.map((file, i) => planFile(file.pages, validateMarks(file.pages, marks[i]), i));
  const images = new Map(planned.flatMap(p => p.shots.map(shot => [shot.name, SLIDE])));
  writeResult(output, files, planned, images);
  const real = JSON.parse(readFileSync(path.join(output.dir, 'feedback.json'), 'utf8'));
  checkFeedback(real, output.dir);
  assert.equal(real.files[0].comments.length, 1);
}));

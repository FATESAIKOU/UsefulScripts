import { createHash, randomBytes } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, readFile, rename, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';

const MARK = /^<!-- redpen-skill v=([0-9A-Za-z.+-]+) sha256=([0-9a-f]{64}) -->$/;

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const lstatOrNull = async file => {
  try { return await lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};
const absolute = (value, name) => {
  if (!value || !path.isAbsolute(value)) throw new Error(`${name} 不是絕對路徑，不能安裝 skill`);
  return value;
};

// 代入 AI-USAGE.md：指令是 node 加單引號的絕對路徑；檔尾標記的雜湊算它之前的全部位元組。
function generate(template, redpenPath, version) {
  const command = `node '${redpenPath.replaceAll("'", "'\\''")}'`;
  const body = template.replaceAll('{{REDPEN}}', () => command);
  const head = body.endsWith('\n') ? body : `${body}\n`;
  return Buffer.from(`${head}<!-- redpen-skill v=${version} sha256=${sha256(Buffer.from(head, 'utf8'))} -->\n`, 'utf8');
}

// 標記行是最後一行符合格式的；之後只能有這一行與檔尾換行，雜湊對得上才算沒被改過。
function classify(bytes, expected) {
  const lines = bytes.toString('latin1').split('\n');
  let at = lines.length - 1;
  while (at >= 0 && !MARK.test(lines[at])) at--;
  if (at < 0) return { kind: 'other' };
  const [, version, digest] = lines[at].match(MARK);
  const head = Buffer.from(lines.slice(0, at).map(line => `${line}\n`).join(''), 'latin1');
  const intact = lines.length === at + 2 && lines[at + 1] === '' && sha256(head) === digest;
  if (!intact) return { kind: 'modified', version };
  return { kind: bytes.equals(expected) ? 'latest' : 'old', version };
}

// 只讀：資料夾與檔的型別都要是一般的（連結、別的檔一律算別人的）。
async function inspect(loc, expected) {
  const dir = await lstatOrNull(loc.dir);
  if (!dir) return { kind: 'none' };
  if (!dir.isDirectory()) return { kind: 'other' };
  const file = await lstatOrNull(loc.file);
  if (!file) return { kind: (await readdir(loc.dir)).length ? 'other' : 'none' };
  if (!file.isFile()) return { kind: 'other' };
  return classify(await readFile(loc.file), expected);
}

async function ensureDirs(dirs, created) {
  for (const dir of dirs) {
    if (await lstatOrNull(dir)) continue;
    await mkdir(dir, { mode: 0o700 });
    created.push(dir);
  }
}

// 寫入失敗時收掉這次建的空資料夾，由內往外刪。
async function removeDirs(dirs) {
  for (const dir of [...dirs].reverse()) await rmdir(dir).catch(() => {});
}

// 暫存檔放在 skills/（不在 redpen/ 裡），獨佔建立；原本沒有檔就 link()，撞到別的檔就 EEXIST。
async function writeSkill(loc, content, replace) {
  const tmp = path.join(loc.skillsDir, `.redpen-tmp-${randomBytes(6).toString('hex')}`);
  let fh;
  let made = false;
  try {
    fh = await open(tmp, 'wx');
    made = true;
    await fh.writeFile(content);
    await fh.close();
    fh = undefined;
    if (replace) await rename(tmp, loc.file);
    else await link(tmp, loc.file);
  } finally {
    await fh?.close().catch(() => {});
    if (made) await unlink(tmp).catch(() => {});
  }
}

const statusText = (state, version) => {
  switch (state.kind) {
    case 'none': return '未安裝';
    case 'latest': return `最新（v${version}）`;
    case 'old': return `舊版（已裝 v${state.version}，目前 v${version}）`;
    case 'modified': return `被改過（已裝 v${state.version}，目前 v${version}）`;
    default: return '不是 redpen 裝的';
  }
};

async function handle(action, loc, expected, version) {
  const created = [];
  try {
    const state = await inspect(loc, expected);
    if (action === 'status') return { results: [{ path: loc.file, message: statusText(state, version) }], code: 0 };
    const skip = message => ({ results: [{ path: loc.file, message }], code: 1 });
    if (action === 'install') {
      if (state.kind === 'latest') return { results: [{ path: loc.file, message: '已是最新' }], code: 0 };
      if (state.kind === 'modified') return skip('跳過：被改過');
      if (state.kind === 'other') return skip('跳過：不是 redpen 裝的');
      const fresh = state.kind === 'none';
      if (fresh) await ensureDirs(loc.dirs, created);
      await writeSkill(loc, expected, !fresh);
      const results = [...created.map(dir => ({ path: dir, message: '已建立資料夾' })), { path: loc.file, message: fresh ? '已安裝' : '已更新' }];
      return { results, code: 0 };
    }
    if (state.kind === 'none') return { results: [{ path: loc.file, message: '沒有安裝' }], code: 0 };
    if (state.kind === 'modified') return skip('跳過：被改過');
    if (state.kind === 'other') return skip('跳過：不是 redpen 裝的');
    await unlink(loc.file);
    // 資料夾裡還有別的東西：留著，照實說；刪不掉（權限）：SKILL.md 已經移除，仍算失敗。
    try { await rmdir(loc.dir); }
    catch (error) {
      if (error.code === 'ENOTEMPTY') return { results: [{ path: loc.file, message: '已移除（資料夾留著，裡面還有別的東西）' }], code: 0 };
      return { results: [{ path: loc.file, message: `失敗：${error.code ?? 'UNKNOWN'}（SKILL.md 已移除，資料夾留著）` }], code: 1 };
    }
    return { results: [{ path: loc.file, message: '已移除' }], code: 0 };
  } catch (error) {
    await removeDirs(created);
    return { results: [{ path: loc.file, message: `失敗：${error.code ?? 'UNKNOWN'}` }], code: 1 };
  }
}

/**
 * action：install | remove | status。整個指令做不下去（HOME 或有設的 CLAUDE_CONFIG_DIR 不是絕對路徑、
 * 路徑含反引號或換行、讀不到 AI-USAGE.md）就拋錯，什麼都不寫；逐位置的結果放在 results。
 */
export async function runSkill(action, { redpenPath, usagePath, version, env }) {
  const home = absolute(env.HOME, 'HOME');
  const configDir = env.CLAUDE_CONFIG_DIR ? absolute(env.CLAUDE_CONFIG_DIR, 'CLAUDE_CONFIG_DIR') : path.join(home, '.claude');
  if (/[`\r\n]/.test(redpenPath)) throw new Error('redpen.mjs 的路徑含反引號或換行，不能裝成 skill');
  const template = await readFile(usagePath, 'utf8').catch(() => { throw new Error(`讀不到 ${usagePath}`); });
  const expected = generate(template, redpenPath, version);
  const locations = [configDir, path.join(home, '.agents')].map(top => {
    const skillsDir = path.join(top, 'skills');
    const dir = path.join(skillsDir, 'redpen');
    return { dirs: [top, skillsDir, dir], skillsDir, dir, file: path.join(dir, 'SKILL.md') };
  });
  const results = [];
  let code = 0;
  for (const loc of locations) {
    const outcome = await handle(action, loc, expected, version);
    results.push(...outcome.results);
    code = Math.max(code, outcome.code);
  }
  return { results, code };
}

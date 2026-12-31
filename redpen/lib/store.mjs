// 同步介面：
// reserveOutput(out?) → {dir, created, dev, ino, published}
// assertOutput(output)；writeOutput(output, name, data)；removeOutput(output, name)；publishOutput(output)；cleanupOutput(output)
// makeWorkDir() → path；cleanupWorkDir(path)
// snapshot(path) → {path, realpath, data, sha256}；snapshotChanged(snapshot) → boolean
// openDraft(stateDir, realpath, sha256) → {dir, rev, marks, ...}
// readDraft(draft) → {rev, marks}；takeoverDraft(draft, afterRead?) → {rev, marks}
// saveDraft(draft, baseRev, marks) → {rev, marks}；markSent(draft, indexes) → boolean
// cleanDrafts(stateDir, keepDirs = [], now = Date.now())；countUnsaved(stateDir, realpath, sha256)
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {createHash, randomBytes} from 'node:crypto';
import { holdSync } from './hold.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const tempName = () => `.tmp-${randomBytes(16).toString('hex')}`;
const fail = (code, message) => Object.assign(new Error(message), {code});
function mkdirPrivate(dir) {
  try {
    fs.mkdirSync(dir, {mode:0o700});
    fs.chmodSync(dir, 0o700);
  } catch (err) {
    if (err.code === 'EEXIST') {
      if (!fs.statSync(dir).isDirectory()) throw err;
    } else if (err.code === 'ENOENT') {
      mkdirPrivate(path.dirname(dir));
      mkdirPrivate(dir);
    } else throw err;
  }
}
const safeName = name => typeof name === 'string' && name !== '.' && name !== '..' && path.basename(name) === name && !name.includes('\\') && !name.includes('\0');

export function reserveOutput(out) {
  let dir;
  let created = false;
  if (out === undefined || out === null) {
    dir = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'redpen-'));
    fs.chmodSync(dir, 0o700);
    created = true;
  } else {
    dir = path.resolve(out);
    const original = out.replace(/[\\/]+$/, '') || path.parse(dir).root;
    try {
      const stat = fs.lstatSync(original);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw fail('invalid_output', '輸出位置不是一般資料夾');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      fs.mkdirSync(dir, {mode:0o700});
      fs.chmodSync(dir, 0o700);
      created = true;
    }
  }
  const initial = fs.lstatSync(dir);
  // 佔住期間持有 fd：資料夾的 inode 不會被別的目錄重用，核對時才分得出「換了一個新夾」。
  const held = fs.openSync(dir, 'r');
  try {
    const st = fs.fstatSync(held);
    if (!st.isDirectory() || (typeof process.getuid === 'function' && st.uid !== process.getuid()) || (st.mode & 0o022)) {
      throw fail('invalid_output', '輸出資料夾的身分或權限不符');
    }
    fs.accessSync(dir, fs.constants.W_OK);
    if (fs.readdirSync(dir).length) throw fail('invalid_output', '輸出資料夾不是空的');
    const current = fs.lstatSync(dir);
    if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== st.dev || current.ino !== st.ino) throw fail('output_changed', '輸出資料夾已被替換');
    const fd = fs.openSync(path.join(dir, '.redpen'), 'wx', 0o600);
    try { fs.fchmodSync(fd, 0o600); } finally { fs.closeSync(fd); }
    return {dir:fs.realpathSync(dir), created, dev:st.dev, ino:st.ino, held, published:false, files:new Set(['.redpen'])};
  } catch (err) {
    fs.closeSync(held);
    if (created) {
      try {
        const current = fs.lstatSync(dir);
        if (current.isDirectory() && !current.isSymbolicLink() && current.dev === initial.dev && current.ino === initial.ino) fs.rmdirSync(dir);
      } catch {}
    }
    throw err;
  }
}
export function assertOutput(output) {
  let st;
  try { st = fs.lstatSync(output.dir); } catch { throw fail('output_changed', '輸出資料夾不見了'); }
  if (!st.isDirectory() || st.isSymbolicLink() || st.dev !== output.dev || st.ino !== output.ino) throw fail('output_changed', '輸出資料夾已被替換');
}
export function writeOutput(output, name, data) {
  if (!safeName(name) || name === '.redpen' || name === 'feedback.json') throw fail('invalid_name', '輸出檔名不合法');
  assertOutput(output);
  const target = path.join(output.dir, name);
  const tempNameValue = tempName();
  const temp = path.join(output.dir, tempNameValue);
  if (!output.files.has(name) && fs.existsSync(target)) throw fail('invalid_name', '輸出檔名已存在');
  const fd = fs.openSync(temp, 'wx', 0o600);
  output.files.add(tempNameValue);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    assertOutput(output);
    fs.renameSync(temp, target);
    output.files.delete(tempNameValue);
    output.files.add(name);
  } catch (err) {
    try { fs.closeSync(fd); } catch {}
    try {
      assertOutput(output);
      fs.unlinkSync(temp);
      output.files.delete(tempNameValue);
    } catch {}
    throw err;
  }
}
export function removeOutput(output, name) {
  if (!output.files.has(name) || name === '.redpen' || name === 'feedback.json') throw fail('invalid_name', '輸出檔名不合法');
  assertOutput(output);
  try { fs.unlinkSync(path.join(output.dir, name)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  output.files.delete(name);
}
export function publishOutput(output) {
  assertOutput(output);
  fs.renameSync(path.join(output.dir, 'feedback.json.tmp'), path.join(output.dir, 'feedback.json'));
  output.files.delete('feedback.json.tmp');
  output.files.add('feedback.json');
  output.published = true;
}
export function cleanupOutput(output) {
  try {
    if (!output.published) discardOutput(output);
  } finally {
    try { fs.closeSync(output.held); } catch {}
  }
}
function discardOutput(output) {
  try { assertOutput(output); } catch { return; }
  for (const name of output.files) {
    try {
      assertOutput(output);
      fs.unlinkSync(path.join(output.dir, name));
    } catch (err) {
      if (err.code === 'output_changed') return;
      if (err.code !== 'ENOENT') throw err;
    }
  }
  if (output.created) {
    try {
      assertOutput(output);
      fs.rmdirSync(output.dir);
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTEMPTY' && err.code !== 'output_changed') throw err;
    }
  }
}
export function makeWorkDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redpen-work-'));
  fs.chmodSync(dir, 0o700);
  return dir;
}
export function cleanupWorkDir(dir) { fs.rmSync(dir, {recursive:true, force:true}); }
export function snapshot(input) {
  const name = path.resolve(input);
  const realpath = fs.realpathSync.native(name);
  const data = fs.readFileSync(name);
  return {path:name, realpath, data, sha256:hash(data)};
}
export function snapshotChanged(snap) {
  try { return hash(fs.readFileSync(snap.path)) !== snap.sha256; } catch { return true; }
}
const draftParent = (stateDir, realpath) => path.join(stateDir, hash(realpath));
const revName = rev => `v${String(rev).padStart(16, '0')}.json`;
function revisions(dir) {
  try {
    return fs.readdirSync(dir).map(n => /^v(\d{16})\.json$/.exec(n)).filter(Boolean).map(m => Number(m[1])).sort((a,b)=>b-a);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}
export function openDraft(stateDir, realpath, sha256) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw fail('invalid_hash', '快照雜湊不合法');
  const dir = path.join(draftParent(stateDir, realpath), sha256);
  mkdirPrivate(dir);
  return {dir, rev:0, marks:[]};
}
export function readDraft(draft) {
  for (;;) {
    const rev = revisions(draft.dir)[0] ?? 0;
    if (!rev) return {rev:0, marks:[]};
    try {
      const data = JSON.parse(fs.readFileSync(path.join(draft.dir, revName(rev)), 'utf8'));
      return {rev, marks:data.marks};
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
}
function writeRevision(draft, baseRev, marks) {
  const temp = path.join(draft.dir, tempName());
  const next = baseRev + 1;
  const target = path.join(draft.dir, revName(next));
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, JSON.stringify({marks}));
    fs.fsyncSync(fd);
  } catch (err) {
    try { fs.unlinkSync(temp); } catch {}
    throw err;
  } finally { fs.closeSync(fd); }
  try {
    try { fs.linkSync(temp, target); } catch (err) { if (err.code === 'EEXIST') return false; throw err; }
    const higher = revisions(draft.dir)[0];
    if (higher !== next) {
      try { fs.unlinkSync(target); } catch (err) { if (err.code !== 'ENOENT') throw err; }
      return false;
    }
    // 寫成之後才清舊版與暫存；清不掉只留著（讀取永遠取最高版），不往外丟。
    for (const rev of revisions(draft.dir)) {
      if (rev < next) try { fs.unlinkSync(path.join(draft.dir, revName(rev))); } catch {}
    }
    return true;
  } finally { try { fs.unlinkSync(temp); } catch {} }
}
export function takeoverDraft(draft, afterRead) {
  for (;;) {
    const current = readDraft(draft);
    if (afterRead) afterRead(current);
    holdSync('takeover_read');
    if (writeRevision(draft, current.rev, current.marks)) {
      draft.rev = current.rev + 1;
      draft.marks = current.marks;
      return {rev:draft.rev, marks:draft.marks};
    }
  }
}
export function saveDraft(draft, baseRev, marks) {
  if (readDraft(draft).rev !== draft.rev) throw fail('taken_over', '草稿已被接手');
  if (baseRev !== draft.rev) throw fail('stale_page', '草稿版號過舊');
  if (!writeRevision(draft, draft.rev, marks)) throw fail('taken_over', '草稿已被接手');
  draft.rev++;
  draft.marks = structuredClone(marks);
  return {rev:draft.rev, marks:draft.marks};
}
export function markSent(draft, indexes) {
  if (readDraft(draft).rev !== draft.rev) return false;
  const sent = new Set(indexes);
  const marks = draft.marks.map((m,i) => sent.has(i) ? {...m, sent:true} : m);
  if (!writeRevision(draft, draft.rev, marks)) return false;
  draft.rev++;
  draft.marks = marks;
  return true;
}
// 清理是順手做的：列不到、刪不掉就略過，不擋啟動。
export function cleanDrafts(stateDir, keepDirs = [], now = Date.now()) {
  const keep = new Set(keepDirs.map(p=>path.resolve(p)));
  let parents;
  try { parents = fs.readdirSync(stateDir, {withFileTypes:true}); } catch { return; }
  for (const parent of parents) {
    if (!parent.isDirectory() || !/^[a-f0-9]{64}$/.test(parent.name)) continue;
    const parentDir = path.join(stateDir, parent.name);
    let entries;
    try { entries = fs.readdirSync(parentDir, {withFileTypes:true}); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
      const dir = path.join(parentDir, entry.name);
      if (keep.has(path.resolve(dir))) continue;
      try {
        if (now - fs.statSync(dir).mtimeMs > 30*24*60*60*1000) fs.rmSync(dir, {recursive:true, force:true});
      } catch {}
    }
    try { fs.rmdirSync(parentDir); } catch {}
  }
}
export function countUnsaved(stateDir, realpath, sha256) {
  const parent = draftParent(stateDir, realpath);
  let entries;
  try { entries = fs.readdirSync(parent, {withFileTypes:true}); } catch (err) { if (err.code === 'ENOENT') return 0; throw err; }
  let count = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === sha256 || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
    count += readDraft({dir:path.join(parent,entry.name)}).marks.filter(m=>!m.sent).length;
  }
  return count;
}

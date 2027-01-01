#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { realpathSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hold } from './lib/hold.mjs';
import { launch } from './lib/chrome.mjs';
import { renderImage, renderShots, MAX_SIDE } from './lib/render/image.mjs';
import { render, check, EXTENSIONS } from './lib/render/index.mjs';
import { createServer } from './lib/server.mjs';
import { createResult, planFile, validateMarks, writeResult } from './lib/result.mjs';
import { reserveOutput, cleanupOutput, snapshot, openDraft, takeoverDraft, cleanDrafts, countUnsaved, makeWorkDir, cleanupWorkDir } from './lib/store.mjs';
import { restore } from './lib/desktop-core.mjs';
import { escapeControls } from './lib/safe.mjs';
import { parseReply, readReply } from './lib/reply.mjs';
import { runSkill } from './lib/skill.mjs';

const VERSION = '0.4.0';
const usage = '用法: redpen [--no-open] [--out <資料夾>] [--] <檔案...>';
const renderUsage = '用法: redpen render --marks <檔|-> [--out <資料夾>] [--] <圖片...>';
const skillUsage = '用法: redpen skill install | remove | status';
const skillActions = ['install', 'remove', 'status'];
const help = [
  '用法:',
  '  redpen [--no-open] [--out <資料夾>] [--] <檔案> [<檔案> …]',
  '  redpen render --marks <檔|-> [--out <資料夾>] [--] <圖片> [<圖片> …]',
  '  redpen skill install | remove | status',
  '  redpen --help | --version',
  '支援：圖片（PNG、JPEG、WebP、GIF）、網頁（.html、.htm）、純文字與 Markdown（.txt、.md、.markdown，只收 UTF-8）、PDF（.pdf，最多 100 頁）、PPTX（.pptx，最多 100 張）。render 只收圖片。',
  'PDF 需要 poppler（pdftotext、pdftoppm）：macOS 用 brew install poppler；Linux 用套件管理員裝 poppler-utils。沒有文字層的頁點不到字（只有圖）。',
  'PPTX 需要 officecli：brew install officecli 或 npm install -g @officecli/officecli；也可以用 REDPEN_OFFICECLI 指定路徑。在 officecli 1.0.169 測過。',
  '版面是 officecli 排的，和 PowerPoint 不同時，匯出成 PDF 再開。',
  '',
  'skill 把使用說明裝成 Claude Code、Codex、Antigravity 的 skill（寫家目錄）。',
  '  install 建立缺的資料夾（權限 0700），每建一個就印一行「已建立資料夾」。',
].join('\n');
// 這台的 redpen.mjs 與旁邊的 AI-USAGE.md；安裝時代入指令路徑。
const redpenPath = realpathSync(fileURLToPath(import.meta.url));
const usagePath = path.join(path.dirname(redpenPath), 'AI-USAGE.md');
const supported = EXTENSIONS;
// render 用自己的清單：圈選之後會加入的檔型不會自動跟著開放。
const renderImages = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

function parse(args) {
  if (args.length === 1 && args[0] === '--help') return { text: help };
  if (args.length === 1 && args[0] === '--version') return { text: `redpen ${VERSION}` };
  if (args[0] === 'skill') {
    if (args.length !== 2 || !skillActions.includes(args[1])) throw new Error(skillUsage);
    return { skill: args[1] };
  }
  if (args[0] === 'render') return parseRender(args.slice(1));
  const inputs = [];
  let noOpen = false;
  let out;
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === '--') { options = false; continue; }
    if (options && arg === '--no-open') { noOpen = true; continue; }
    if (options && arg === '--out') {
      if (out !== undefined || !args[i + 1]) throw new Error(usage);
      out = args[++i];
      continue;
    }
    if (options && arg.startsWith('-')) throw new Error(usage);
    inputs.push(arg);
  }
  if (!inputs.length) throw new Error(usage);
  return { inputs, noOpen, out };
}
function parseRender(args) {
  const inputs = [];
  let marks;
  let out;
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === '--') { options = false; continue; }
    if (options && arg === '--marks') {
      if (marks !== undefined || args[i + 1] === undefined) throw new Error(renderUsage);
      marks = args[++i];
      continue;
    }
    if (options && arg === '--out') {
      if (out !== undefined || !args[i + 1]) throw new Error(renderUsage);
      out = args[++i];
      continue;
    }
    if (options && arg.startsWith('-')) throw new Error(renderUsage);
    inputs.push(arg);
  }
  if (marks === undefined || !inputs.length) throw new Error(renderUsage);
  return { render: true, marks, out, inputs };
}

// 回覆和圖的對應：張數、有意見的圖的 sha256、意見規則（同圈選的 validateMarks）。全部在佔輸出資料夾之前做。
function checkReply(reply, snaps) {
  if (snaps.length > 100) throw new Error('超過 100 張上限');
  if (reply.count !== snaps.length) throw new Error('回覆的張數和命令列的圖數不符');
  for (const page of reply.pages) {
    if (snaps[page.i - 1].snap.sha256 !== page.sha256) throw new Error(`第 ${page.i} 張的 sha256 和原圖不符`);
    if (page.width > MAX_SIDE || page.height > MAX_SIDE) throw new Error(`第 ${page.i} 張的寬或高超過 65535 px`);
    try {
      page.cleaned = validateMarks([{ width: page.width, height: page.height, items: [] }], page.marks.map(mark => ({ ...mark, page: 1 })));
    } catch {
      throw new Error(`第 ${page.i} 張的意見不合規則`);
    }
  }
}

const display = value => JSON.stringify(value);
async function main() {
  let options;
  try { options = parse(process.argv.slice(2)); }
  catch (error) { console.error(`redpen: ${escapeControls(error.message)}`); return 1; }
  if (options.text) { console.log(options.text); return 0; }
  // skill 只讀寫家目錄的 skill 位置：不開埠、不啟動 Chrome、不建輸出資料夾。
  if (options.skill) {
    let outcome;
    try { outcome = await runSkill(options.skill, { redpenPath, usagePath, version: VERSION, env: process.env }); }
    catch (error) { console.error(`redpen: ${escapeControls(error.message)}`); return 1; }
    for (const { path: file, message } of outcome.results) console.log(`${escapeControls(file)}: ${message}`);
    return outcome.code;
  }
  // 回覆要在裝訊號處理之前讀完：讀 stdin 時 Ctrl-C 不能卡住。
  let reply;
  if (options.render) {
    try { reply = parseReply(await readReply(options.marks)); }
    catch (error) { console.error(`redpen: ${escapeControls(error.message)}`); return 1; }
    if (reply.cancelled) return 2;
  }
  let output;
  let browser;
  let server;
  let finished = false;
  let publishedJson;
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  // 收到停止就打斷拍圖：不等轉完（C-92）。
  const ABORTED = Symbol('aborted');
  let interruptNow = () => {};
  const interrupted = new Promise(resolve => { interruptNow = () => resolve(ABORTED); });
  const stop = code => { if (!finished) { finished = true; interruptNow(); resolveDone(publishedJson ? { code: 0, json: publishedJson } : { code }); } };
  // 收尾（關伺服器、Chrome、清輸出）中再收到訊號：不等，直接結束；已寫完 stdout 的算 0。
  let tearingDown = false;
  let teardownCode = 2;
  // 正在寫 stdout（已發布）：讀端不讀就寫不完，不能等它；結果已在 feedback.json，照 DESIGN 以 1 結束。
  let writingStdout = false;
  // 轉檔中的外部工具：abort 同步收掉它的行程群組（C-105）。
  const abortTools = new AbortController();
  let workDir;
  const signal = () => {
    abortTools.abort();
    if (writingStdout) {
      console.error(`redpen: stdout 寫不完，結果在 ${escapeControls(path.join(output.dir, 'feedback.json'))}`);
      process.exit(1);
    }
    if (!tearingDown) return stop(2);
    browser?.proc.kill('SIGKILL');
    // Chrome 可能還沒關完，暫存設定檔盡力刪掉（刪不掉就留著，不吞掉別的錯）
    try { if (browser) rmSync(browser.profile, { recursive: true, force: true }); } catch {}
    // 不清的話 --out 會留下 .redpen，下次同一個資料夾會因為非空被拒。已發布的結果 cleanupOutput 不會動。
    try { if (output) cleanupOutput(output); } catch {}
    try { if (workDir) rmSync(workDir, { recursive: true, force: true }); } catch {}
    // 主流程已經結束（exitCode 已設好）就用它；還在收尾時 teardownCode 才是對的。
    process.exit(process.exitCode ?? teardownCode);
  };
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, signal);
  try {
    const seen = new Set();
    const exts = options.render ? renderImages : supported;
    const snaps = options.inputs.map(input => {
      try {
        const ext = path.extname(input).toLowerCase();
        if (!exts.has(ext)) throw new Error(options.render ? '目前只支援 PNG、JPEG、WebP、GIF 圖片' : '目前只支援 PNG、JPEG、WebP、GIF、HTML（.html、.htm）、純文字與 Markdown（.txt、.md、.markdown）、PDF（.pdf）、PPTX（.pptx）');
        if (!statSync(input, { throwIfNoEntry: false })?.isFile()) throw new Error('不是一般檔案或不存在');
        const snap = snapshot(input);
        if (seen.has(snap.realpath)) throw new Error('重複檔案');
        seen.add(snap.realpath);
        // 純文字在佔輸出資料夾、開 Chrome 之前就要是 UTF-8（C-96）
        check(snap, ext);
        return { snap, ext };
      } catch (error) { throw new Error(`${display(input)}: ${error.message}`); }
    });
    await hold('after_snapshot');
    if (finished) return 2;
    if (reply) checkReply(reply, snaps);
    output = reserveOutput(options.out);
    console.error(`redpen: dir ${escapeControls(output.dir)}`);
    // 工作資料夾只有有 PDF、PPTX 時才建（只開圖片、網頁時不需要 poppler、officecli，也不建）。
    if (snaps.some(({ ext }) => ext === '.pdf' || ext === '.pptx')) workDir = makeWorkDir();
    browser = await launch([], { signal: abortTools.signal });
    if (finished) return 2;
    if (reply) {
      // 手機回覆：有意見的圖用回覆的寬高規劃與畫框；沒意見的只確認解得開。
      const files = [];
      for (const [index, { snap, ext }] of snaps.entries()) {
        const page = reply.pages.find(p => p.i === index + 1);
        if (page) {
          files.push({ kind: 'image', warnings: [], pages: [{ width: page.width, height: page.height, items: [], tiles: [] }], snap, ext, page });
          continue;
        }
        let rendered;
        try { rendered = await Promise.race([renderImage(browser, snap.data, ext), interrupted]); }
        catch (error) { throw new Error(`${display(snap.path)}: ${error.message}`); }
        if (finished) return 2;
        files.push({ ...rendered, snap, ext });
      }
      const planned = [];
      const images = new Map();
      for (const [index, file] of files.entries()) {
        if (!file.page) { planned.push({ marks: [], shots: [] }); continue; }
        const plan = planFile(file.pages, file.page.cleaned, index);
        planned.push(plan);
        let buffers;
        try { buffers = await Promise.race([renderShots(browser, file.snap.data, file.ext, { width: file.page.width, height: file.page.height, shots: plan.shots, marks: plan.marks }), interrupted]); }
        catch (error) { throw new Error(`第 ${index + 1} 張：${error.message}`); }
        if (finished) return 2;
        plan.shots.forEach((shot, k) => images.set(shot.name, buffers[k]));
      }
      await browser.close();
      browser = undefined;
      if (finished) return 2;
      await hold('pre_publish');
      if (finished) return 2;
      publishedJson = writeResult(output, files, planned, images);
      hold('post_publish').then(() => stop(0));
    } else {
      const files = [];
      for (const { snap, ext } of snaps) {
        let rendered;
        const job = render(browser, snap, ext, { workDir, signal: abortTools.signal });
        job.catch(() => {});   // 打斷後的失敗不另外報
        try { rendered = await Promise.race([job, interrupted]); }
        catch (error) { throw new Error(`${display(snap.path)}: ${error.message}`); }
        if (rendered === ABORTED || finished) return 2;
        files.push({ ...rendered, snap });
        // 每轉完一檔就累計：超過 100 塊馬上停，不等全部轉完。
        const total = files.reduce((n, file) => n + file.pages.reduce((m, page) => m + page.tiles.length, 0), 0);
        if (total > 100) throw new Error(`超過 100 塊上限（到 ${display(snap.path)} 為止累計 ${total} 塊）`);
      }
      // 圖都量完、轉好了，之後只給人圈，不再需要無頭 Chrome。
      await browser.close();
      browser = undefined;
      // 全部檔轉完就刪工作資料夾（頁面圖在記憶體）；之後的圈選期間與 kill -9 都不留副本。
      if (workDir) { cleanupWorkDir(workDir); workDir = undefined; }
      if (finished) return 2;
      const stateDir = process.env.REDPEN_STATE_DIR || path.join(process.env.XDG_STATE_HOME || path.join(homedir(), '.local', 'state'), 'redpen', 'drafts');
      // 放草稿的地方一開始就不能用：講清楚是哪個資料夾，不只印系統錯誤。
      try {
        for (const file of files) {
          const old = countUnsaved(stateDir, file.snap.realpath, file.snap.sha256);
          if (old) console.error(`redpen: ${display(file.snap.path)}: ${old} 則未送出意見未帶回`);
          file.draft = openDraft(stateDir, file.snap.realpath, file.snap.sha256);
          takeoverDraft(file.draft);
          file.restored = file.draft.marks.length > 0;
          // 素材變了頁面可能變矮：超出頁面的框調回頁內（只在記憶體，有存檔或送出才寫回）
          const adjusted = restore(file.pages, file.draft.marks);
          file.draft.marks = adjusted.marks;
          if (adjusted.moved) {
            console.error(`redpen: ${display(file.snap.path)}: ${adjusted.moved} 則意見超出現在的頁面，已調整`);
            file.warnings.push('marks_moved');
          }
        }
      } catch (error) {
        if (!/^E[A-Z]+$/.test(error.code ?? '')) throw error;
        throw new Error(`放草稿的地方不能寫：${escapeControls(stateDir)}（${error.code}）`);
      }
      cleanDrafts(stateDir, files.map(file => file.draft.dir));
      const result = createResult(files, output, {
        onPublished: json => {
          publishedJson = json;
          hold('post_publish').then(() => stop(0));
        },
        onCancel: () => stop(2),
      });
      const callbacks = {
        ...result,
        // 發布後同一 planId 的 submit 要照樣 204，所以只有發布前才擋停止中的請求。
        submit: async buf => {
          if (!publishedJson) {
            await hold('pre_publish');
            if (finished) throw Object.assign(new Error('cancelled'), { status: 409, code: 'stale_plan' });
          }
          return result.submit(buf);
        },
        doc: () => ({ files: files.map(file => ({ name: path.basename(file.snap.path), kind: file.kind, warnings: file.warnings, pages: file.pages.map(page => ({ width: page.width, height: page.height, items: page.items, tiles: page.tiles.map(({ y, height }) => ({ y, height })) })), rev: file.draft.rev, marks: file.draft.marks, restored: file.restored })) }),
        page: (f, p, t) => {
          const file = files[f];
          const tile = file?.pages[p]?.tiles[t];
          return tile ? { data: tile.png, type: file.type } : null;
        },
        onDisconnect: () => stop(2),
      };
      server = await createServer(callbacks, { graceMs: Number(process.env.REDPEN_CLOSE_GRACE_MS || 30000), draftDir: stateDir });
      console.error(`redpen: ${server.url}`);
      if (!options.noOpen) {
        const opener = process.platform === 'darwin'
          ? spawn('open', ['-a', 'Google Chrome', server.url], { stdio: 'ignore', detached: true })
          : spawn(process.env.CHROME || 'google-chrome', [server.url], { stdio: 'ignore', detached: true });
        opener.on('error', () => {});
        opener.unref();
      }
    }
    const resultDone = await done;
    teardownCode = resultDone.code;
    if (resultDone.json) {
      writingStdout = true;
      try {
        await new Promise((resolve, reject) => process.stdout.write(resultDone.json, error => error ? reject(error) : resolve()));
      } catch {
        console.error(`redpen: stdout 寫入失敗；結果在 ${escapeControls(path.join(output.dir, 'feedback.json'))}`);
        teardownCode = 1;
        return 1;
      } finally {
        writingStdout = false;
      }
    }
    return resultDone.code;
  } catch (error) {
    // 轉檔中收到訊號時 Chrome 也會被一起殺，錯誤可能比訊號先到；先等一下訊號，再決定。
    if (!finished) await new Promise(resolve => setTimeout(resolve, 100));
    if (finished && !publishedJson) return 2;
    console.error(`redpen: ${escapeControls(error.message)}`);
    return 1;
  } finally {
    tearingDown = true;
    await hold('teardown');
    if (server) await server.close();
    if (browser) await browser.close();
    if (output) cleanupOutput(output);
    if (workDir) cleanupWorkDir(workDir);
  }
}
// 讀端先關掉時寫入會發出 EPIPE：不接的話會以碼 1 結束，取消與送出的結束碼都會錯。
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.exitCode = await main();
// 寫完就直接結束，不讓事件迴圈慢慢排空：排空時收到的訊號進不了處理函式，第二次 Ctrl-C 會以訊號結束（碼不是 2）。
await Promise.all([process.stdout, process.stderr].map(stream => new Promise(resolve => stream.write('', resolve))));
process.exit();

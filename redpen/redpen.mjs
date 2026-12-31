#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { hold } from './lib/hold.mjs';
import { launch } from './lib/chrome.mjs';
import { renderImage } from './lib/render/image.mjs';
import { createServer } from './lib/server.mjs';
import { createResult } from './lib/result.mjs';
import { reserveOutput, cleanupOutput, snapshot, openDraft, takeoverDraft, cleanDrafts, countUnsaved } from './lib/store.mjs';
import { rebind } from './core/core.js';
import { escapeControls } from './lib/safe.mjs';

const usage = '用法: redpen [--no-open] [--out <資料夾>] [--] <圖片...>';
const supported = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.gif', 'image/gif']]);
function parse(args) {
  if (args.length === 1 && args[0] === '--help') return { text: usage };
  if (args.length === 1 && args[0] === '--version') return { text: 'redpen 0.1.0' };
  if (args[0] === 'skill') throw new Error('skill 子指令尚未支援');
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
const display = value => JSON.stringify(value);
async function main() {
  let options;
  try { options = parse(process.argv.slice(2)); }
  catch (error) { console.error(`redpen: ${escapeControls(error.message)}`); return 1; }
  if (options.text) { console.log(options.text); return 0; }
  let output;
  let browser;
  let server;
  let finished = false;
  let publishedJson;
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  const stop = code => { if (!finished) { finished = true; resolveDone(publishedJson ? { code: 0, json: publishedJson } : { code }); } };
  // 收尾（關伺服器、Chrome、清輸出）中再收到訊號：不等，直接結束；已寫完 stdout 的算 0。
  let tearingDown = false;
  let teardownCode = 2;
  // 正在寫 stdout（已發布）：讀端不讀就寫不完，不能等它；結果已在 feedback.json，照 DESIGN 以 1 結束。
  let writingStdout = false;
  const signal = () => {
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
    process.exit(teardownCode);
  };
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, signal);
  try {
    const seen = new Set();
    const snaps = options.inputs.map(input => {
      try {
        const ext = path.extname(input).toLowerCase();
        if (!supported.has(ext)) throw new Error('目前只支援 PNG、JPEG、WebP、GIF 圖片');
        if (!statSync(input, { throwIfNoEntry: false })?.isFile()) throw new Error('不是一般檔案或不存在');
        const snap = snapshot(input);
        if (seen.has(snap.realpath)) throw new Error('重複檔案');
        seen.add(snap.realpath);
        return { snap, ext };
      } catch (error) { throw new Error(`${display(input)}: ${error.message}`); }
    });
    await hold('after_snapshot');
    if (finished) return 2;
    output = reserveOutput(options.out);
    console.error(`redpen: dir ${escapeControls(output.dir)}`);
    browser = await launch();
    if (finished) return 2;
    const files = [];
    for (const { snap, ext } of snaps) {
      let rendered;
      try { rendered = await renderImage(browser, snap.data, ext); }
      catch (error) { throw new Error(`${display(snap.path)}: ${error.message}`); }
      if (finished) return 2;
      files.push({ ...rendered, snap, type: supported.get(ext) });
    }
    // 圖都量完、轉好了，之後只給人圈，不再需要無頭 Chrome。
    await browser.close();
    browser = undefined;
    if (finished) return 2;
    if (files.reduce((n, file) => n + file.pages.reduce((m, page) => m + page.tiles.length, 0), 0) > 100) throw new Error('超過 100 塊上限');
    const stateDir = process.env.REDPEN_STATE_DIR || path.join(process.env.XDG_STATE_HOME || path.join(homedir(), '.local', 'state'), 'redpen', 'drafts');
    for (const file of files) {
      const old = countUnsaved(stateDir, file.snap.realpath, file.snap.sha256);
      if (old) console.error(`redpen: ${display(file.snap.path)}: ${old} 則未送出意見未帶回`);
      file.draft = openDraft(stateDir, file.snap.realpath, file.snap.sha256);
      takeoverDraft(file.draft);
      file.restored = file.draft.marks.length > 0;
      file.draft.marks = file.draft.marks.flatMap(mark => {
        const page = file.pages[mark.page - 1];
        return page ? rebind(page, [mark]) : [mark];
      });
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
    server = await createServer(callbacks, { graceMs: Number(process.env.REDPEN_CLOSE_GRACE_MS || 30000) });
    console.error(`redpen: ${server.url}`);
    if (!options.noOpen) {
      const opener = process.platform === 'darwin'
        ? spawn('open', ['-a', 'Google Chrome', server.url], { stdio: 'ignore', detached: true })
        : spawn(process.env.CHROME || 'google-chrome', [server.url], { stdio: 'ignore', detached: true });
      opener.on('error', () => {});
      opener.unref();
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
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(name, signal);
  }
}
process.stdout.on('error', () => {});
process.exitCode = await main();

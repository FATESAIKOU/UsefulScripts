// 畫面測試共用的設定：開一個無頭 Chrome（整個檔共用一個）、起真的服務、開頁面等它畫好。會開真的瀏覽器，請在 flock 內跑。
import { after } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openBrowser, openPage } from './browser.mjs';

// 可視範圍（用 #stage 的框）裡至少一塊、而且每一塊都畫好（visibleReady 的條件；只等一塊不夠，鄰塊晚畫好就收不到點擊）
export const ALL_VISIBLE_DRAWN = "(() => { const sr = document.getElementById('stage').getBoundingClientRect(); const vis = [...document.querySelectorAll('#sheet canvas')].filter(c => { const r = c.getBoundingClientRect(); return r.bottom > sr.top && r.top < sr.bottom; }); return vis.length > 0 && vis.every(c => c.dataset.drawn !== undefined); })()";

// 等排好的畫格跑完（兩個 requestAnimationFrame）。點清單的跳轉是在下一個畫格才捲（pendingJump），
// 在那之前自己改 scrollTop，遲來的捲動會把位置蓋掉。
export const frames = page => page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');

export const DOC = "fetch('/api/doc', { headers: { 'x-redpen-token': sessionStorage.getItem('redpen-token') } }).then(r => r.json())";

// 版面的數字：畫布的顯示寬、捲動能力、舞台的可視寬高（都是畫面上的 CSS 像素）
export const LAYOUT = `(() => {
  const st = document.getElementById('stage');
  const sr = st.getBoundingClientRect();
  const c = document.querySelector('#sheet canvas');
  const r = c.getBoundingClientRect();
  return { wv: st.clientWidth - 48, cw: r.width, ch: r.height, cTop: r.top, cBottom: r.bottom, stTop: sr.top, stBottom: sr.bottom, scrollable: st.scrollHeight > st.clientHeight };
})()`;

const entry = process.env.REDPEN_ENTRY || fileURLToPath(new URL('../redpen.mjs', import.meta.url));

// 開瀏覽器、回傳 { browser, start, openUi }。prefix 是暫存目錄的前綴。
// start(files)：files 是 [{name, bytes}]，起真的服務，等網址；stop() 收掉服務。
// openUi(url)：開頁面，等檔案清單、已存、第一張畫完。
export async function setupUi(prefix) {
  const browser = await openBrowser();
  after(() => browser.close());
  // 還活著的服務：測試中途失敗（例如開頁面逾時）時在檔案結束前收掉，不讓行程留住測試行程
  // 要先於刪資料夾：服務還活著就刪它的資料夾，會留下殘留或 rm 失敗
  const services = new Map();
  after(async () => {
    for (const child of [...services.keys()]) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await Promise.all([...services.values()]);
  });
  const dirs = [];
  after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

  // reuse 給了就用那個資料夾（重開＝同一份草稿，不另建、不另清）
  async function start(files, reuse) {
    const dir = reuse ?? await mkdtemp(path.join(tmpdir(), prefix));
    if (!reuse) dirs.push(dir);
    const paths = [];
    for (const f of files) { const p = path.join(dir, f.name); await writeFile(p, f.bytes); paths.push(p); }
    const child = spawn(process.execPath, [entry, '--no-open', '--out', path.join(dir, 'out'), ...paths], {
      env: { ...process.env, REDPEN_NO_SANDBOX: '1', REDPEN_STATE_DIR: path.join(dir, 'state') }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', c => { stderr += c; });
    const exited = new Promise(resolve => child.once('close', code => resolve(code)));
    services.set(child, exited);
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`服務啟動逾時（60 秒）：${stderr}`)), 60000);
      const look = () => { const m = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[^\s]+/); if (m) { clearTimeout(timer); resolve(m[0]); } };
      child.stderr.on('data', look);
      child.once('close', () => { clearTimeout(timer); reject(new Error(`服務提前結束：${stderr}`)); });
    });
    return { url, dir, child, exited, stderr: () => stderr, async stop() { if (child.exitCode === null) child.kill('SIGTERM'); await exited; } };
  }

  async function openUi(url) {
    const page = await openPage(browser, url);
    await page.waitFor("document.querySelectorAll('#files button').length > 0 && document.querySelector('#status').textContent === '已存'");
    await page.waitFor("document.querySelector('#canvas').width > 0");
    await page.waitFor(ALL_VISIBLE_DRAWN);
    return page;
  }

  return { browser, start, openUi };
}

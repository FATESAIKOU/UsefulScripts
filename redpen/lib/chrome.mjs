import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { escapeControls } from './safe.mjs';

const CLOSE_GRACE_MS = 3000;
const KILL_WAIT_MS = 1000;
const START_TIMEOUT_MS = 30000;

/**
 * 用 pipe 接 CDP 的隔離 Chrome。
 * 關閉以主行程的 exit 為準：Chrome 留下的孫行程可能還握著 stdio，不能等 close 事件。
 * 啟動（第一個回覆）最多等 START_TIMEOUT_MS；signal 中止或逾時都直接強制結束主行程。
 */
export async function launch(extra = [], { signal } = {}) {
  const ms = Number(process.env.REDPEN_START_TIMEOUT_MS || START_TIMEOUT_MS);
  const profile = await mkdtemp(path.join(tmpdir(), 'redpen-chrome-'));
  const flags = [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-extensions',
    '--hide-scrollbars', '--proxy-server=http://127.0.0.1:1',
    '--proxy-bypass-list=<-loopback>', '--host-resolver-rules=MAP * ~NOTFOUND',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  ];
  if (process.env.REDPEN_NO_SANDBOX === '1') {
    flags.push('--no-sandbox');
    console.error('redpen: warning: Chrome sandbox disabled');
  }
  const binary = process.env.CHROME || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
  const proc = spawn(binary, [...flags, ...extra], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  const listeners = new Set();
  let seq = 0;
  let buffer = '';
  let diagnostic = '';
  let failure;
  let settle;
  const exited = new Promise(resolve => { settle = resolve; });
  proc.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1000); });
  const fail = error => {
    failure ||= error;
    for (const entry of pending.values()) entry.reject(failure);
    pending.clear();
  };
  proc.on('error', error => { fail(new Error(`Chrome 無法啟動；請安裝 Google Chrome 或設定 CHROME: ${error.message}`)); settle(); });
  proc.on('exit', () => { fail(new Error(`Chrome 已結束: ${diagnostic}`)); settle(); });
  proc.stdio[3].on('error', fail);
  proc.stdio[4].on('error', fail);
  proc.stdio[4].setEncoding('utf8');
  proc.stdio[4].on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message;
      try { message = JSON.parse(raw); } catch (error) { fail(error); continue; }
      if (message.id) {
        const entry = pending.get(message.id);
        if (!entry) continue;
        pending.delete(message.id);
        if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`));
        else entry.resolve(message.result);
      } else for (const listener of listeners) listener(message);
    }
  });
  function send(method, params = {}, sessionId) {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject, method });
      proc.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0', error => {
        if (error && pending.delete(id)) reject(error);
      });
    });
  }
  async function close() {
    if (!failure) send('Browser.close').catch(() => {});
    const killer = setTimeout(() => proc.kill('SIGKILL'), CLOSE_GRACE_MS);
    // 計時器要清掉：沒清的話它會讓事件迴圈多撐幾秒，行程退出就延後。
    let giveUp;
    const timeout = new Promise(resolve => { giveUp = setTimeout(resolve, CLOSE_GRACE_MS + KILL_WAIT_MS); });
    await Promise.race([exited, timeout]);
    clearTimeout(killer);
    clearTimeout(giveUp);
    // 孫行程可能還握著管子，不等它；我方這一端收掉。
    for (const stream of proc.stdio) stream?.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(error => {
      // 刪不掉就講出位置，讓使用者自己清；不吞掉。
      console.error(`redpen: 刪不掉 Chrome 暫存設定檔（${escapeControls(profile)}）：${escapeControls(error.code || error.message)}`);
    });
  }
  // limit.aborted 要先判：訊號可能在 mkdtemp 期間就到了，那時 abort 事件不會再觸發。
  const limit = AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);
  const giveUp = () => {
    fail(new Error(limit.reason?.name === 'TimeoutError' ? `Chrome 啟動後 ${ms / 1000} 秒沒有回應；請確認它能正常開啟，或用 CHROME 指定另一個` : '啟動中止'));
    proc.kill('SIGKILL');   // 先 fail，訊息才不會被「Chrome 已結束」蓋掉
  };
  if (limit.aborted) giveUp(); else limit.addEventListener('abort', giveUp, { once: true });
  try { await send('Browser.getVersion'); }
  catch (error) { await close(); throw error; }
  finally { limit.removeEventListener('abort', giveUp); }
  return { proc, send, on: listener => { listeners.add(listener); return () => listeners.delete(listener); }, close, exited, profile };
}

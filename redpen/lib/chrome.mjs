import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Launch an isolated Chrome using CDP over private pipes. */
export async function launch(extra = []) {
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
  proc.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2000); });
  const fail = error => {
    failure ||= error;
    for (const entry of pending.values()) entry.reject(failure);
    pending.clear();
  };
  proc.on('error', error => fail(new Error(`Chrome 無法啟動；請安裝 Google Chrome 或設定 CHROME: ${error.message}`)));
  const exited = new Promise(resolve => proc.on('exit', () => {
    fail(new Error(`Chrome 已結束: ${diagnostic.slice(-1000)}`));
    resolve();
  }));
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
    const timer = setTimeout(() => proc.kill('SIGKILL'), 3000);
    await exited;
    clearTimeout(timer);
    for (const stream of proc.stdio) stream?.destroy();
    proc.unref();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  try { await send('Browser.getVersion'); } catch (error) { await close(); throw error; }
  return { proc, send, on: listener => { listeners.add(listener); return () => listeners.delete(listener); }, close, exited, profile };
}

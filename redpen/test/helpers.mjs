import { spawn } from 'node:child_process';
import http from 'node:http';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REDPEN = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const FAKE = fileURLToPath(new URL('./fake-chrome.mjs', import.meta.url));

/** 假 Chrome：包一層 shell，讓 CHROME 指向它（不開真瀏覽器，不需要 flock）。 */
export async function fakeChrome(dir) {
  const wrapper = path.join(dir, 'chrome');
  await writeFile(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  await chmod(wrapper, 0o755);
  return wrapper;
}

// 1×1 的 PNG；測試用的假內容。
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
// 只改 IHDR 的寬高（驗尺寸只讀 IHDR）。
export function pngSize(width, height) {
  const data = Buffer.from(PNG);
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
}
export const json = value => Buffer.from(JSON.stringify(value));

/** 原樣送 HTTP 請求（不經 fetch，才能自訂 Host、不被正規化路徑）。 */
export function request(port, method, route, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: route, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * 起真的 redpen.mjs（--no-open、--out 指到暫存資料夾、假的草稿資料夾）。
 * files: [[檔名, 內容]]；回傳路徑與 stderr 等待器，close() 收掉行程與暫存。
 */
export async function startRedpen(files, { env = {}, dir: given } = {}) {
  const dir = given ?? await mkdtemp(path.join(tmpdir(), 'redpen-api-'));
  const inputs = [];
  for (const [name, data] of files) {
    const file = path.join(dir, name);
    await writeFile(file, data);
    inputs.push(file);
  }
  const child = spawn(process.execPath, [REDPEN, '--no-open', '--out', path.join(dir, 'out'), ...inputs], {
    env: { ...process.env, REDPEN_NO_SANDBOX: '1', REDPEN_STATE_DIR: path.join(dir, 'state'), ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const exit = new Promise(resolve => child.once('exit', code => resolve(code)));

  // 等 stderr 出現某段文字；行程先結束就失敗。
  const waitFor = pattern => new Promise((resolve, reject) => {
    const check = () => {
      const match = pattern.exec(stderr);
      if (match) { done(); resolve(match); }
    };
    const onExit = code => { done(); reject(new Error(`redpen exited ${code} before ${pattern}: ${stderr}`)); };
    const done = () => { child.stderr.off('data', check); child.off('exit', onExit); };
    child.stderr.on('data', check);
    child.once('exit', onExit);
    check();
  });

  const [, port, code] = await waitFor(/http:\/\/127\.0\.0\.1:(\d+)\/#c=([A-Za-z0-9_-]+)/);
  return {
    child,
    dir,
    inputs,
    port: Number(port),
    base: `http://127.0.0.1:${port}`,
    code,
    exit,
    stdout: () => stdout,
    stderr: () => stderr,
    waitFor,
    async close() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exit;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

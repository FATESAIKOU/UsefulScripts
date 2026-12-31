// 會開瀏覽器：一次只准一個，請用 flock 包起來跑（見 brief-common-redpen.md）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// 起一個服務行程，回傳網址與行程；寬限期用環境變數縮短。
async function start(grace) {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-serve-'));
  const file = path.join(dir, 'a.png');
  writeFileSync(file, png);
  const child = spawn(process.execPath, [redpen, '--no-open', file], {
    env: { ...process.env, REDPEN_STATE_DIR: path.join(dir, 'state'), REDPEN_CLOSE_GRACE_MS: String(grace), REDPEN_NO_SANDBOX: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  let url;
  while (!(url = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[A-Za-z0-9_-]+/)?.[0])) {
    if (child.exitCode !== null) assert.fail(`exited early: ${stderr}`);
    await sleep(30);
  }
  const parsed = new URL(url);
  const session = await fetch(`${parsed.origin}/api/session`, { method: 'POST', headers: { origin: parsed.origin, 'content-type': 'application/json' }, body: JSON.stringify({ code: new URLSearchParams(parsed.hash.slice(1)).get('c') }) });
  const { token } = await session.json();
  return { child, dir, base: parsed.origin, token, stderr: () => stderr };
}
const alive = (base, token) => {
  const controller = new AbortController();
  const promise = fetch(`${base}/api/alive`, { headers: { 'x-redpen-token': token }, signal: controller.signal }).then(async res => {
    assert.equal(res.status, 200);
    return res.body.getReader();
  });
  return { promise, abort: () => controller.abort() };
};

test('C-6 存活連線全斷、寬限期內沒接回 → 2；接回 → 繼續；從未連上 → 繼續', async () => {
  const s = await start(400);
  try {
    // 從未連上：寬限期過了也不結束。
    await sleep(1000);
    assert.equal(s.child.exitCode, null, '從未連上時不該結束');
    // 連上後又斷，寬限期內接回：不結束。
    const first = alive(s.base, s.token);
    await first.promise;
    first.abort();
    await sleep(100);
    const second = alive(s.base, s.token);
    await second.promise;
    await sleep(700);
    assert.equal(s.child.exitCode, null, '寬限期內接回不該結束');
    // 全斷、寬限期內沒接回：結束碼 2。
    second.abort();
    const [code] = await once(s.child, 'exit');
    assert.equal(code, 2, s.stderr());
  } finally {
    if (s.child.exitCode === null) s.child.kill('SIGTERM');
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('C-8 有存活連線時 SIGTERM 仍很快結束，行程不留著', async () => {
  const s = await start(30000);
  try {
    const live = alive(s.base, s.token);
    const reader = await live.promise;
    void reader;
    const started = Date.now();
    s.child.kill('SIGTERM');
    const [code] = await once(s.child, 'exit');
    assert.equal(code, 2, s.stderr());
    assert.ok(Date.now() - started < 3000, `exit took ${Date.now() - started} ms`);
    live.abort();
  } finally {
    if (s.child.exitCode === null) s.child.kill('SIGTERM');
    rmSync(s.dir, { recursive: true, force: true });
  }
});

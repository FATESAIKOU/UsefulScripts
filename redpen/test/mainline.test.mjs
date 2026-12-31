import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=', 'base64');
test('C-4 C-7 C-34 image session draft plan shot submit stdout', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'redpen-test-'));
  const file = path.join(dir, 'a.png');
  await writeFile(file, png);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../redpen.mjs', import.meta.url)), '--no-open', file], { env: { ...process.env, REDPEN_STATE_DIR: path.join(dir, 'state') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8');
  const urlPromise = new Promise((resolve, reject) => {
    child.stderr.on('data', chunk => {
      stderr += chunk;
      const match = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[A-Za-z0-9_-]+/);
      if (match) resolve(new URL(match[0]));
    });
    child.once('exit', code => reject(new Error(`early exit ${code}: ${stderr}`)));
  });
  const exit = once(child, 'exit');
  try {
    const url = await urlPromise;
    const base = url.origin;
    const headers = { origin: base, 'content-type': 'application/json' };
    const request = async (route, method = 'GET', data) => {
      const response = await fetch(base + route, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
      assert.equal(response.status, 200, `${route}: ${await response.clone().text()}`);
      return response.json();
    };
    const session = await request('/api/session', 'POST', { code: new URLSearchParams(url.hash.slice(1)).get('c') });
    headers['x-redpen-token'] = session.token;
    const doc = await request('/api/doc');
    assert.equal(doc.files[0].name, 'a.png');
    assert.equal(doc.files[0].pages[0].width, 1);
    const mark = { page: 1, box: null, itemId: null, label: '整頁', comment: 'test', input: 'typed' };
    const saved = await request('/api/draft/0', 'PUT', { baseRev: doc.files[0].rev, marks: [mark] });
    const plan = await request('/api/plan', 'POST', { revs: [saved.rev] });
    const shot = plan.files[0].shots[0];
    const upload = await fetch(`${base}/api/shot/${plan.planId}/${shot.name}`, { method: 'PUT', headers: { origin: base, 'x-redpen-token': session.token }, body: png });
    assert.equal(upload.status, 204, await upload.text());
    const submit = await fetch(`${base}/api/submit`, { method: 'POST', headers, body: JSON.stringify({ planId: plan.planId }) });
    assert.equal(submit.status, 204, await submit.text());
    const [code] = await exit;
    assert.equal(code, 0, stderr);
    const result = JSON.parse(stdout);
    assert.equal(result.files[0].comments[0].comment, 'test');
    assert.equal(stdout, await readFile(path.join(result.dir, 'feedback.json'), 'utf8'));
    await rm(result.dir, { recursive: true, force: true });
  } finally {
    if (child.exitCode === null) { child.kill('SIGTERM'); await exit; }
    await rm(dir, { recursive: true, force: true });
  }
});

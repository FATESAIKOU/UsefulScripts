// redpen render 的整條指令（C-82～C-90）。會開真的無頭 Chrome 的測試一律在 flock 內跑（見 brief-common-redpen.md）；
// 其餘測試把 CHROME 指向不存在的路徑：若誤啟動 Chrome 就會看到 Chrome 的錯誤，結果不同。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser, openPage } from './browser.mjs';

const redpen = fileURLToPath(new URL('../redpen.mjs', import.meta.url));
const MISSING_CHROME = '/nonexistent/redpen-no-chrome';

// 不靠外部工具的 PNG：單色（gray）或含一條對角線，寬高指定。
function png(width, height, gray = 200) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii');
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height, gray);
  for (let y = 0; y < height; y++) raw[y * stride] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const sha256 = data => createHash('sha256').update(data).digest('hex');

// real: true 用真的 Chrome（會拿瀏覽器鎖）；否則 CHROME 指向不存在的路徑。
function sandbox({ real = false, ...extraEnv } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-render-'));
  const env = { ...process.env, HOME: dir, REDPEN_STATE_DIR: path.join(dir, 'state'), REDPEN_NO_SANDBOX: '1', CHROME: MISSING_CHROME, ...extraEnv };
  if (real) delete env.CHROME;
  return { dir, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
function writeImage(dir, name, data) {
  const file = path.join(dir, name);
  writeFileSync(file, data);
  return file;
}
// 一張圖的回覆：marks 是 [{page:1, box, ..}] 形狀（不含 page）。
function replyFor(pages, count = pages.length) {
  return { v: 1, count, pages };
}
function run(args, { env, stdin } = {}) {
  const child = spawn(process.execPath, [redpen, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  if (stdin !== undefined) child.stdin.end(stdin); else child.stdin.end();
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}
// 等 stderr 出現某段字；行程先結束就失敗（並印出 stderr），不無限等。
async function waitForStderr(child, read, text) {
  while (!read().includes(text)) {
    if (child.exitCode !== null || child.signalCode !== null) assert.fail(`行程先結束了：${read()}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
const mark = (box, comment = '字太小') => ({ box, itemId: null, label: '左上', comment, input: 'typed' });
const withoutDir = json => { const feedback = JSON.parse(json); delete feedback.dir; return feedback; };

// 真的 Chrome 解碼 PNG 再看像素（同 e2e 的做法）。
async function redPixelsAt(browser, pngBytes, box) {
  const page = await openPage(browser, 'data:text/html,<p>');
  try {
    const [x, y, w, h] = box;
    const points = [[x + Math.floor(w / 2), y], [x + Math.floor(w / 2), y + h - 1], [x, y + Math.floor(h / 2)], [x + w - 1, y + Math.floor(h / 2)]];
    return await page.evaluate(`new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
        const ctx = c.getContext('2d'); ctx.drawImage(image, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        const red = (px, py) => { const i = (py * c.width + px) * 4; return d[i] === 217 && d[i + 1] === 53 && d[i + 2] === 31; };
        resolve(${JSON.stringify(points)}.map(([px, py]) => red(px, py)));
      };
      image.onerror = reject;
      image.src = 'data:image/png;base64,${pngBytes.toString('base64')}';
    })`);
  } finally { await page.close(); }
}

// ---- 真的 Chrome（flock 內跑）----

test('C-82 合法回覆 → 0；stdout 恰為 feedback.json 的位元組；stderr 第一行是 redpen: dir；沒意見的圖也列', async () => {
  const s = sandbox({ real: true });
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const b = writeImage(s.dir, 'b.png', png(50, 50));
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 100, height: 100, marks: [mark([10, 10, 30, 30])] }], 2);
    const replyFile = writeImage(s.dir, 'reply.json', JSON.stringify(reply));
    const out = path.join(s.dir, 'out');
    const result = await run(['render', '--marks', replyFile, '--out', out, a, b], { env: s.env });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr.split('\n')[0].startsWith('redpen: dir '), true);
    assert.equal(result.stdout, readFileSync(path.join(out, 'feedback.json'), 'utf8'));
    const feedback = JSON.parse(result.stdout);
    assert.deepEqual(feedback.files.map(f => f.path), [a, b], '順序同參數');
    assert.deepEqual(feedback.files[1].comments, [], '沒意見的圖也列');
    assert.equal(feedback.files[0].comments.length, 1);
    // --out 不存在時建成 0700（同圈選：C-64）
    assert.equal(statSync(out).mode & 0o777, 0o700);
  } finally { s.cleanup(); }
});

test('C-82 --marks - 從標準輸入讀，結果相同', async () => {
  const s = sandbox({ real: true });
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 100, height: 100, marks: [mark([10, 10, 30, 30])] }]);
    const fromFile = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', path.join(s.dir, 'o1'), a], { env: s.env });
    const fromStdin = await run(['render', '--marks', '-', '--out', path.join(s.dir, 'o2'), a], { env: s.env, stdin: JSON.stringify(reply) });
    assert.equal(fromStdin.code, 0, fromStdin.stderr);
    assert.deepEqual(withoutDir(fromStdin.stdout), withoutDir(fromFile.stdout));
  } finally { s.cleanup(); }
});

test('C-83 同一組圖、同一批意見：render 與圈選送出的 feedback.json 除 dir 外相同；changed 同圈選', async () => {
  const s = sandbox({ real: true });
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const b = writeImage(s.dir, 'b.png', png(50, 50));
    const box = [10, 10, 30, 30];
    // 圈選：開服務，用 API 存草稿、送出（截圖由畫面傳，這裡用同尺寸的 PNG）
    const circle = spawn(process.execPath, [redpen, '--no-open', '--out', path.join(s.dir, 'circle'), a, b], { env: s.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let cStderr = '';
    circle.stderr.setEncoding('utf8').on('data', chunk => { cStderr += chunk; });
    let cStdout = '';
    circle.stdout.setEncoding('utf8').on('data', chunk => { cStdout += chunk; });
    while (!/#c=/.test(cStderr)) await new Promise(resolve => setTimeout(resolve, 20));
    const url = new URL(cStderr.match(/http:\/\/127\.0\.0\.1:\d+\/#c=[A-Za-z0-9_-]+/)[0]);
    const api = async (route, { method = 'GET', body, token, raw } = {}) => {
      const headers = { origin: url.origin };
      if (token) headers['x-redpen-token'] = token;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(url.origin + route, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
      return { status: res.status, text: await res.text() };
    };
    const { token } = JSON.parse((await api('/api/session', { method: 'POST', body: { code: new URLSearchParams(url.hash.slice(1)).get('c') } })).text);
    const doc = JSON.parse((await api('/api/doc', { token })).text);
    const saved = JSON.parse((await api('/api/draft/0', { method: 'PUT', token, body: { baseRev: doc.files[0].rev, marks: [{ page: 1, ...mark(box) }] } })).text);
    const plan = JSON.parse((await api('/api/plan', { method: 'POST', token, body: { revs: [saved.rev, doc.files[1].rev] } })).text);
    for (const planned of plan.files) for (const shot of planned.shots) {
      const up = await api(`/api/shot/${plan.planId}/${shot.name}`, { method: 'PUT', token, raw: png(shot.width, shot.height) });
      assert.equal(up.status, 204, up.text);
    }
    const circleExit = once(circle, 'exit');   // 先掛監聽：送件後行程會結束，之後才掛會漏事件
    assert.equal((await api('/api/submit', { method: 'POST', token, body: { planId: plan.planId } })).status, 204);
    const [circleCode] = await circleExit;
    assert.equal(circleCode, 0, cStderr);

    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 100, height: 100, marks: [mark(box)] }], 2);
    const rendered = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', path.join(s.dir, 'render'), a, b], { env: s.env });
    assert.equal(rendered.code, 0, rendered.stderr);
    assert.deepEqual(withoutDir(rendered.stdout), withoutDir(cStdout), '除 dir 外相同');
  } finally { s.cleanup(); }
});

test('C-83 發布前原圖（含沒意見的）被換掉 → 該檔 changed: true', async () => {
  const s = sandbox({ real: true, REDPEN_TEST_HOLD: 'pre_publish' });
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const b = writeImage(s.dir, 'b.png', png(50, 50));
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 100, height: 100, marks: [mark([10, 10, 30, 30])] }], 2);
    const child = spawn(process.execPath, [redpen, 'render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', path.join(s.dir, 'out'), a, b], { env: s.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    let stdout = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    await waitForStderr(child, () => stderr, 'redpen: hold pre_publish');
    writeFileSync(b, png(50, 50, 10));   // 沒意見的圖被換掉
    child.stdin.end('\n');               // 放行發布
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, stderr);
    const feedback = JSON.parse(stdout);
    assert.equal(feedback.files[0].changed, false);
    assert.equal(feedback.files[1].changed, true);
  } finally { s.cleanup(); }
});

test('C-86 有意見的圖寬高與解碼結果不符 → 1、指出第幾張、不留下任何檔（含它建的資料夾）', async () => {
  const s = sandbox({ real: true });
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 99, height: 100, marks: [mark([10, 10, 30, 30])] }]);
    const out = path.join(s.dir, 'made-here');
    const result = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', out, a], { env: s.env });
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /第 1 張/);
    assert.match(result.stderr, /寬高與回覆不符/);
    assert.equal(existsSync(out), false, '它建的資料夾也要刪掉');
  } finally { s.cleanup(); }
});

test('C-87 解碼失敗（含沒意見的圖）→ 1、不留下任何檔', async () => {
  const s = sandbox({ real: true });
  try {
    const good = writeImage(s.dir, 'a.png', png(100, 100));
    const bad = writeImage(s.dir, 'b.png', Buffer.from('not a real png at all'));
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(good)), width: 100, height: 100, marks: [mark([10, 10, 30, 30])] }], 2);
    const out = path.join(s.dir, 'out');
    const result = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', out, good, bad], { env: s.env });
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /b\.png/);
    assert.equal(existsSync(out), false);
  } finally { s.cleanup(); }
});

test('C-89 render 不監聽埠、只以無頭方式開一次 Chrome、不讀寫草稿、不碰 skill 位置', async () => {
  const s = sandbox({ real: true });
  const log = path.join(s.dir, 'chrome-argv.log');
  const wrapper = path.join(s.dir, 'chrome');
  writeFileSync(wrapper, `#!/bin/sh\necho "$@" >> "${log}"\nexec google-chrome "$@"\n`);
  chmodSync(wrapper, 0o755);
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 100, height: 100, marks: [mark([10, 10, 30, 30])] }]);
    const result = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', path.join(s.dir, 'out'), a], { env: { ...s.env, CHROME: wrapper } });
    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /redpen: http/, '不該有網址');
    const launches = readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(launches.length, 1, '只啟動一次');
    assert.match(launches[0], /--headless/);
    // 旗標裡本來就有 proxy 的 http 位址；要擋的是 redpen 的網址（帶碼的 #c=）
    assert.doesNotMatch(launches[0], /#c=/);
    assert.equal(existsSync(s.env.REDPEN_STATE_DIR), false, '不建草稿資料夾');
    assert.equal(existsSync(path.join(s.dir, '.claude')), false, '不碰 skill 位置');
    assert.equal(existsSync(path.join(s.dir, '.agents')), false);
  } finally { s.cleanup(); }
});

test('C-90 截圖的 box_px 四邊是紅色；EXIF 轉向 6 的 JPEG 配轉正後的座標，框落在轉正後的位置', async () => {
  const s = sandbox({ real: true });
  const browser = await openBrowser();
  try {
    // 用 Chrome 產生 200×160 的 JPEG，插入 EXIF 方向 6（轉正後是 160×200）；框要大到編號圓點蓋不到邊
    const jpegData = await (async () => {
      const page = await openPage(browser, 'data:text/html,<p>');
      try {
        const url = await page.evaluate("(() => { const c = document.createElement('canvas'); c.width = 200; c.height = 160; const x = c.getContext('2d'); x.fillStyle = '#c8c8c8'; x.fillRect(0, 0, 200, 160); return c.toDataURL('image/jpeg'); })()");
        return Buffer.from(url.split(',')[1], 'base64');
      } finally { await page.close(); }
    })();
    const tiff = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 6, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]);
    const length = Buffer.alloc(2); length.writeUInt16BE(payload.length + 2, 0);
    const rotated = Buffer.concat([jpegData.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, payload, jpegData.subarray(2)]);
    const file = writeImage(s.dir, 'photo.jpg', rotated);
    const box = [60, 80, 60, 60];   // 轉正後 160×200 上的座標
    const reply = replyFor([{ i: 1, sha256: sha256(rotated), width: 160, height: 200, marks: [mark(box)] }]);
    const result = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', path.join(s.dir, 'out'), file], { env: s.env });
    assert.equal(result.code, 0, result.stderr);
    const feedback = JSON.parse(result.stdout);
    const comment = feedback.files[0].comments[0];
    assert.deepEqual(comment.box_px, box, '框落在轉正後的位置（截圖與原圖同尺寸）');
    const shot = readFileSync(path.join(s.dir, 'out', comment.screenshot));
    assert.deepEqual(await redPixelsAt(browser, shot, comment.box_px), [true, true, true, true]);
  } finally {
    await browser.close();
    s.cleanup();
  }
});

// ---- 不應啟動 Chrome（CHROME 指向不存在的路徑；誤啟動就會看到 Chrome 的錯誤）----

test('C-84 v 是 1 且 cancelled: true → 2、stdout 空、不建輸出資料夾、不啟動 Chrome', async () => {
  const s = sandbox();
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const out = path.join(s.dir, 'never');
    const result = await run(['render', '--marks', '-', '--out', out, a], { env: s.env, stdin: JSON.stringify({ v: 1, cancelled: true, count: 'bad', pages: 42 }) });
    assert.equal(result.code, 2, result.stderr);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /redpen: dir/);
    assert.doesNotMatch(result.stderr, /Chrome/);
    assert.equal(existsSync(out), false);
    // 取消在讀圖之前就返回：圖不存在也照樣 2
    const gone = await run(['render', '--marks', '-', '--out', out, path.join(s.dir, 'missing.png')], { env: s.env, stdin: JSON.stringify({ v: 1, cancelled: true }) });
    assert.equal(gone.code, 2, gone.stderr);
  } finally { s.cleanup(); }
});

test('C-85 回覆拒絕條件（CLI）→ 1、不啟動 Chrome、不建輸出資料夾；問題在某一張時指出第幾張', async () => {
  const s = sandbox();
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const sha = sha256(readFileSync(a));
    const good = { i: 1, sha256: sha, width: 100, height: 100, marks: [mark([10, 10, 30, 30])] };
    const cases = [
      ['不是 JSON', 'not json', /不是 JSON/],
      ['v 不是 1', JSON.stringify({ v: 2, count: 1, pages: [good] }), /v 不是 1/],
      ['count 與圖數不符', JSON.stringify(replyFor([good], 2)), /張數/],
      ['pages 空', JSON.stringify(replyFor([], 1)), /pages 不是非空陣列/],
      ['第 1 張沒有意見', JSON.stringify(replyFor([{ ...good, marks: [] }], 1)), /第 1 張沒有意見/],
      ['itemId 不是 null', JSON.stringify(replyFor([{ ...good, marks: [{ ...mark([10, 10, 30, 30]), itemId: 'x' }] }], 1)), /itemId/],
      ['框超出寬高（C-32）', JSON.stringify(replyFor([{ ...good, marks: [mark([90, 90, 30, 30])] }], 1)), /第 1 張的意見不合規則/],
      ['sha256 格式錯', JSON.stringify(replyFor([{ ...good, sha256: 'XYZ' }], 1)), /sha256 格式錯/],
    ];
    for (const [name, body, pattern] of cases) {
      const out = path.join(s.dir, `out-${name.length}-${Math.random().toString(36).slice(2)}`);
      const result = await run(['render', '--marks', writeImage(s.dir, 'r.json', body), '--out', out, a], { env: s.env });
      assert.equal(result.code, 1, `${name}: ${result.stderr}`);
      assert.match(result.stderr, pattern, name);
      assert.doesNotMatch(result.stderr, /redpen: dir/, `${name}：不該建輸出資料夾`);
      assert.doesNotMatch(result.stderr, /Chrome/, `${name}：不該啟動 Chrome`);
      assert.equal(existsSync(out), false, name);
    }
  } finally { s.cleanup(); }
});

test('C-85 回覆超過 5MB → 1、不啟動 Chrome', async () => {
  const s = sandbox();
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const result = await run(['render', '--marks', '-', '--out', path.join(s.dir, 'x'), a], { env: s.env, stdin: Buffer.alloc(5 * 1024 * 1024 + 1, 0x20) });
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /超過 5MB/);
  } finally { s.cleanup(); }
});

test('C-86 有意見的圖 sha256 不符 → 1、指出第幾張、不啟動 Chrome、不建輸出資料夾', async () => {
  const s = sandbox();
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const b = writeImage(s.dir, 'b.png', png(50, 50));
    const reply = replyFor([{ i: 2, sha256: sha256(readFileSync(a)), width: 50, height: 50, marks: [mark([5, 5, 10, 10])] }], 2);
    const out = path.join(s.dir, 'out');
    const result = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', out, a, b], { env: s.env });
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /第 2 張的 sha256 和原圖不符/);
    assert.doesNotMatch(result.stderr, /Chrome/);
    assert.equal(existsSync(out), false);
  } finally { s.cleanup(); }
});

test('C-87 非圖片（.html）→ 1，說明只支援圖片；張數超過 100 → 1、不留下任何檔', async () => {
  const s = sandbox();
  try {
    const html = writeImage(s.dir, 'page.html', '<p>x</p>');
    const reply = replyFor([{ i: 1, sha256: sha256(Buffer.from('<p>x</p>')), width: 1, height: 1, marks: [mark([0, 0, 1, 1])] }]);
    const rfile = writeImage(s.dir, 'r.json', JSON.stringify(reply));
    const htmlResult = await run(['render', '--marks', rfile, '--out', path.join(s.dir, 'h'), html], { env: s.env });
    assert.equal(htmlResult.code, 1, htmlResult.stderr);
    assert.match(htmlResult.stderr, /只支援 PNG/);

    const many = Array.from({ length: 101 }, (_, i) => writeImage(s.dir, `p-${String(i).padStart(3, '0')}.png`, png(4, 4)));
    const first = readFileSync(many[0]);
    const big = replyFor([{ i: 1, sha256: sha256(first), width: 4, height: 4, marks: [mark([0, 0, 2, 2])] }], 101);
    const out = path.join(s.dir, 'too-many');
    const result = await run(['render', '--marks', writeImage(s.dir, 'big.json', JSON.stringify(big)), '--out', out, ...many], { env: s.env });
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /100/);
    assert.equal(existsSync(out), false);
  } finally { s.cleanup(); }
});

test('C-87 缺 --marks、沒有圖、--no-open、不認得的選項 → 1，stderr 有用法', async () => {
  const s = sandbox();
  try {
    const a = writeImage(s.dir, 'a.png', png(10, 10));
    const cases = [
      ['render', a],
      ['render', '--marks', 'r.json'],
      ['render', '--marks', 'r.json', '--no-open', a],
      ['render', '--marks', 'r.json', '--bogus', a],
    ];
    for (const args of cases) {
      const result = await run(args, { env: s.env });
      assert.equal(result.code, 1, args.join(' '));
      assert.match(result.stderr, /用法/, args.join(' '));
      assert.equal(result.stdout, '');
    }
  } finally { s.cleanup(); }
});

test('C-88 --out 不能用（非空）→ 1、原內容不變、沒有開埠（沒有 redpen: http）', async () => {
  const s = sandbox();
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const out = path.join(s.dir, 'busy');
    mkdirSync(out, { mode: 0o700 });
    writeFileSync(path.join(out, 'keep.txt'), 'x');
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 100, height: 100, marks: [mark([10, 10, 30, 30])] }]);
    const result = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', out, a], { env: s.env });
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /輸出資料夾不是空的/, '要講出是輸出資料夾的問題');
    assert.deepEqual(readdirSync(out), ['keep.txt']);
    assert.doesNotMatch(result.stderr, /redpen: http/);
  } finally { s.cleanup(); }
});

test('C-88 讀完回覆之後、發布前收到訊號 → 2、stdout 空、不留下任何檔', async () => {
  const s = sandbox({ real: true, REDPEN_TEST_HOLD: 'pre_publish' });
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 100, height: 100, marks: [mark([10, 10, 30, 30])] }]);
    const out = path.join(s.dir, 'out');
    mkdirSync(out, { mode: 0o700 });
    const child = spawn(process.execPath, [redpen, 'render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', out, a], { env: s.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    let stdout = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    await waitForStderr(child, () => stderr, 'redpen: hold pre_publish');
    child.kill('SIGINT');
    const [code] = await once(child, 'exit');
    assert.equal(code, 2, stderr);
    assert.equal(stdout, '');
    assert.deepEqual(readdirSync(out), [], '不留下任何檔');
  } finally { s.cleanup(); }
});

test('C-88 stdout 寫不完 → 1、feedback.json 完整', async () => {
  const s = sandbox({ real: true, REDPEN_TEST_HOLD: 'post_publish' });
  try {
    const a = writeImage(s.dir, 'a.png', png(100, 100));
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 100, height: 100, marks: [mark([10, 10, 30, 30])] }]);
    const out = path.join(s.dir, 'out');
    const child = spawn(process.execPath, [redpen, 'render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', out, a], { env: s.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    await waitForStderr(child, () => stderr, 'redpen: hold post_publish');
    child.stdout.destroy();      // 讀端先關掉
    child.stdin.end('\n');       // 放行，讓它去寫 stdout
    const [code] = await once(child, 'exit');
    assert.equal(code, 1, stderr);
    assert.match(stderr, /feedback\.json/);
    assert.equal(JSON.parse(readFileSync(path.join(out, 'feedback.json'), 'utf8')).schema, 1);
  } finally { s.cleanup(); }
});

test('C-87 圖檔檢查同 C-2：不存在、目錄、同一真實路徑給兩次 → 1、指出哪個檔，不建輸出資料夾', async () => {
  const s = sandbox();
  try {
    const a = writeImage(s.dir, 'a.png', png(10, 10));
    const folder = path.join(s.dir, 'dir.png');
    mkdirSync(folder);
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 10, height: 10, marks: [mark([1, 1, 2, 2])] }]);
    const rfile = writeImage(s.dir, 'r.json', JSON.stringify(reply));
    const cases = [
      [path.join(s.dir, 'missing.png'), /missing\.png/],
      [folder, /dir\.png/],
      [a, /a\.png/, a],
    ];
    for (const [target, pattern, second] of cases) {
      const out = path.join(s.dir, `out-${Math.random().toString(36).slice(2)}`);
      const args = ['render', '--marks', rfile, '--out', out, target, ...(second ? [second] : [])];
      const result = await run(args, { env: s.env });
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, pattern);
      assert.doesNotMatch(result.stderr, /redpen: dir/);
      assert.equal(existsSync(out), false);
    }
  } finally { s.cleanup(); }
});

test('C-87 render 的圖片清單不因 HTML 擴充而收 .html：在啟動 Chrome 之前就拒絕（#98 審查）', async () => {
  const s = sandbox();
  try {
    const page = writeImage(s.dir, 'page.html', '<p>x</p>');
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(page)), width: 1, height: 1, marks: [mark([0, 0, 1, 1])] }]);
    const result = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', path.join(s.dir, 'out'), page], { env: s.env });
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /page\.html/);
    assert.doesNotMatch(result.stderr, /Chrome/, '不該啟動 Chrome');
    assert.equal(existsSync(path.join(s.dir, 'out')), false);
  } finally { s.cleanup(); }
});

test('C-85 張數不符的訊息不印回覆的張數（#98 審查）', async () => {
  const s = sandbox();
  try {
    const a = writeImage(s.dir, 'a.png', png(10, 10));
    const reply = replyFor([{ i: 1, sha256: sha256(readFileSync(a)), width: 10, height: 10, marks: [mark([1, 1, 2, 2])] }], 98765);
    const result = await run(['render', '--marks', writeImage(s.dir, 'r.json', JSON.stringify(reply)), '--out', path.join(s.dir, 'out'), a], { env: s.env });
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /張數/);
    assert.doesNotMatch(result.stderr, /98765/, '不該印回覆的張數');
  } finally { s.cleanup(); }
});

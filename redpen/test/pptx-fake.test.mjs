// #99 PPTX 假 officecli 的成功路徑（C-145～C-148、C-154 的 100 張、C-156）。開瀏覽器：請用 flock 包起來跑
//   REDPEN_NO_SANDBOX=1 flock /home/worker/work/UsefulScripts-team/browser.lock node --test test/pptx-fake.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { randomFillSync } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import path from 'node:path';
import { launch } from '../lib/chrome.mjs';
import { renderPptx } from '../lib/render/pptx.mjs';
import { startRedpen } from './helpers.mjs';
import { countPixels, decodePng, hex, near, officecliEnv, rgbAt, runRedpen, sandbox, solidSlides } from './pptx-helpers.mjs';

const snap = { data: Buffer.from('fake pptx bytes') };
const ENV_KEYS = ['REDPEN_OFFICECLI', 'FAKE_OCLI_SPEC', 'FAKE_OCLI_RECORD'];
// 在真的無頭 Chrome 上跑 renderPptx；一定關瀏覽器、刪工作資料夾（失敗也一樣）。
async function render(specSlides, { mode = 'ok', ...rest } = {}) {
  const box = sandbox();
  const work = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-work-'));
  const saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  Object.assign(process.env, officecliEnv(box, { mode, slides: specSlides, ...rest }));
  const browser = await launch([], {});
  try {
    return await renderPptx(browser, snap, { workDir: work });
  } finally {
    await browser.close();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(work, { recursive: true, force: true });
    rmSync(box.dir, { recursive: true, force: true });
  }
}

test('C-145 開 .pptx：officecli 收到 view <dir>/input.pptx html -o <dir>/out.html；輸入 0600、資料夾 0700；OFFICECLI_* 兩個旗標；PATH、HOME 仍在；cwd 是該資料夾；參數沒有原檔名；印出網址時資料夾已刪', async () => {
  const box = sandbox();
  const bytes = Buffer.from('fake pptx bytes (C-145)');
  const child = await startRedpen([['secret-client-name.pptx', bytes]], {
    dir: box.dir,
    env: { ...officecliEnv(box, { mode: 'ok', slides: solidSlides(['#c8102e']) }), TMPDIR: box.tmp },
  });
  try {
    const record = JSON.parse(readFileSync(box.record, 'utf8'));
    const [view, input, html, flag, out] = record.argv;
    assert.equal(record.argv.length, 5);
    assert.equal(view, 'view');
    assert.equal(path.basename(input), 'input.pptx');
    assert.equal(html, 'html');
    assert.equal(flag, '-o');
    assert.equal(out, path.join(path.dirname(input), 'out.html'));
    assert.match(path.basename(path.dirname(input)), /^pptx-[0-9a-f]{12}$/);
    assert.equal(record.argv.join(' ').includes('secret-client-name'), false, '原檔名不進指令列');
    assert.equal(record.input.mode, '600');
    assert.equal(record.input.size, bytes.length);
    assert.equal(record.dirMode, '700');
    assert.equal(record.cwd, path.dirname(input), 'cwd 是該資料夾');
    assert.equal(record.env.OFFICECLI_SKIP_UPDATE, '1');
    assert.equal(record.env.OFFICECLI_NO_AUTO_RESIDENT, '1');
    assert.equal(record.env.hasPath, true, 'PATH 保留');
    assert.equal(record.env.hasHome, true, 'HOME 保留');
    // 走到這裡已經印出網址（startRedpen 等到了）：工作資料夾要已經刪掉
    assert.equal(existsSync(path.dirname(input)), false, '印出網址時 pptx 子資料夾已刪');
    assert.deepEqual(readdirSync(box.tmp).filter(name => name.startsWith('redpen-work-')), [], '工作資料夾已刪');
  } finally {
    await child.close();
  }
});

test('C-146 N 張 → N 頁，第 k 頁是第 k 張、每頁一塊；寬高＝設計尺寸×2（16:9、4:3、直式、比 1280 寬各一）；kind 是 pptx、分塊 image/png、warnings 為 []', async () => {
  const colors = ['#c8102e', '#0b6e4f', '#1d4ed8', '#7c2d12'];
  const sizes = [[1280, 720], [960, 720], [720, 1280], [1600, 900]];
  const slides = colors.map((c, i) => ({ w: sizes[i][0], h: sizes[i][1], bg: c, elements: [] }));
  const result = await render(slides);
  assert.equal(result.kind, 'pptx');
  assert.equal(result.type, 'image/png');
  assert.deepEqual(result.warnings, []);
  assert.equal(result.pages.length, 4);
  result.pages.forEach((page, k) => {
    const [w, h] = sizes[k];
    assert.equal(page.width, w * 2);
    assert.equal(page.height, h * 2);
    assert.equal(page.tiles.length, 1);
    assert.deepEqual([page.tiles[0].y, page.tiles[0].height], [0, h * 2]);
    const img = decodePng(page.tiles[0].png);
    assert.deepEqual([img.w, img.h], [w * 2, h * 2]);
    assert.deepEqual(rgbAt(img, Math.floor(img.w / 2), Math.floor(img.h / 2)), hex(colors[k]), `第 ${k + 1} 頁的中央是第 ${k + 1} 張的顏色`);
  });
});

test('C-147 每頁只有那一張：圖上沒有側欄、頁碼標籤、備忘稿、檔名標題；元素文字不含別張與備忘稿；最外層 parent 是 null；框在頁內（超出夾住、全在外不列）', async () => {
  // 元素與投影片同色，圖應該整張只剩這個顏色；側欄（青）、標籤與頁碼（洋紅）、備忘稿（黃）都不該出現。
  const colors = ['#1d4ed8', '#7c2d12'];
  const slides = colors.map((c, i) => ({
    w: 1280, h: 720, bg: c, notes: `NOTE-${i + 1}`,
    elements: [
      { x: 0, y: 0, w: 40, h: 40, bg: c, color: c, text: `S${i + 1}` },
      { x: 1250, y: 0, w: 100, h: 40, bg: c, color: c, text: `EDGE${i + 1}` },
      { x: 1400, y: 100, w: 50, h: 40, bg: c, color: c, text: `OUT${i + 1}` },
    ],
  }));
  const result = await render(slides);
  const [first, second] = result.pages;
  const img = decodePng(first.tiles[0].png);
  assert.equal(countPixels(img, near(hex('#00ffff'), 8)), 0, '側欄不在圖上');
  assert.equal(countPixels(img, near(hex('#ff00ff'), 8)), 0, '頁碼標籤不在圖上');
  assert.equal(countPixels(img, near(hex('#ffff00'), 8)), 0, '備忘稿不在圖上');
  assert.equal(countPixels(img, near(hex(colors[0]), 8)), img.w * img.h, '圖整張只有投影片的顏色');
  const texts = first.items.map(item => item.text);
  assert.ok(texts.includes('S1') && texts.includes('EDGE1'));
  assert.equal(texts.some(t => t.includes('OUT')), false, '全在頁外的不列');
  assert.equal(texts.some(t => /S2|NOTE|EDGE2/.test(t)), false, '元素文字不含別張與備忘稿的字');
  assert.ok(first.items.every(item => item.parent === null), '最外層 parent 是 null');
  for (const item of first.items) {
    assert.ok(item.box.x >= 0 && item.box.y >= 0 && item.box.x + item.box.w <= first.width && item.box.y + item.box.h <= first.height, `${item.text} 框在頁內`);
  }
  const edge = first.items.find(item => item.text === 'EDGE1');
  assert.deepEqual(edge.box, { x: 2500, y: 0, w: 60, h: 80 }, '超出的夾住（寬只剩 30 CSS px）');
  assert.deepEqual(second.items.map(item => item.text).filter(t => /S1|NOTE|EDGE1/.test(t)), [], '第 2 頁沒有第 1 張的字');
});

test('C-148 縮放 script（inline transform 與 wrapper 寬高）與投影片比視窗寬：圖仍是設計尺寸，元素框內的像素是那個元素的顏色', async () => {
  const slides = [{
    w: 1600, h: 900, bg: '#1e3a8a',
    elements: [{ x: 100, y: 100, w: 200, h: 100, bg: '#7c3aed', text: 'BOX' }],
  }];
  const [page] = (await render(slides)).pages;
  assert.deepEqual([page.width, page.height], [3200, 1800], '設計尺寸×2，不是縮放後的尺寸');
  const img = decodePng(page.tiles[0].png);
  assert.deepEqual([img.w, img.h], [3200, 1800]);
  assert.deepEqual(rgbAt(img, 400, 300), hex('#7c3aed'), '元素的中央是元素的顏色');
  assert.deepEqual(rgbAt(img, 3000, 1500), hex('#1e3a8a'), '投影片的其餘部分是底色');
  const box = page.items.find(item => item.text === 'BOX').box;
  assert.deepEqual(box, { x: 200, y: 200, w: 400, h: 200 });
});

test('C-154 100 張可開（真的拍 100 頁，每頁一塊）', async () => {
  const colors = Array.from({ length: 100 }, (_, i) => `#${(i * 2654435761 >>> 0).toString(16).padStart(8, '0').slice(0, 6)}`);
  const slides = colors.map(c => ({ w: 640, h: 360, bg: c, elements: [] }));
  const result = await render(slides);
  assert.equal(result.pages.length, 100);
  assert.ok(result.pages.every(page => page.tiles.length === 1));
});

test('C-156 有空的 .katex-formula 且頁面向外抓資源 → 元素文字含公式原始碼，warnings 含 external_blocked', async () => {
  const slides = [{ w: 1280, h: 720, bg: '#f8fafc', elements: [], formulas: [{ source: 'E=mc^2', x: 100, y: 100, w: 200, h: 60 }] }];
  const result = await render(slides, { katex: true });
  assert.ok(result.warnings.includes('external_blocked'));
  assert.ok(result.pages[0].items.some(item => item.text === 'E=mc^2'), '元素文字是公式原始碼');
});

test('C-156 沒有公式、沒有外部請求 → 不報 external_blocked', async () => {
  const result = await render(solidSlides(['#f8fafc']));
  assert.deepEqual(result.warnings, []);
});

// 要拍圖（用真的 Chrome 量 .slide）才看得出來的讀不懂：走完整的命令列，結束碼 1、不開埠、工作資料夾與輸出已刪。
async function expectBrowserFailure(html, message) {
  const box = sandbox();
  try {
    writeFileSync(box.pptx, 'fake pptx bytes');
    const env = { ...process.env, TMPDIR: box.tmp, REDPEN_STATE_DIR: path.join(box.dir, 'state'), REDPEN_NO_SANDBOX: '1', ...officecliEnv(box, { mode: 'raw', html }) };
    const result = await runRedpen(['--no-open', '--out', box.out, box.pptx], env, { timeoutMs: 120000 });
    assert.equal(result.code, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
    assert.equal(result.stderr.includes('redpen: http'), false);
    assert.equal(existsSync(box.out), false);
    assert.deepEqual(readdirSync(box.tmp).filter(name => name.startsWith('redpen-work-')), []);
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
}
const oneSlide = style => `<!doctype html><html><head></head><body><div class="main"><div class="slide-container" data-slide="1"><div class="slide-wrapper">${style}</div></div></div></body></html>`;

test('C-153 容器裡沒有 .slide → 1，讀不懂（用真的 Chrome 量，命令列）', async () => {
  await expectBrowserFailure(oneSlide('<div class="not-slide"></div>'), /officecli 的輸出讀不懂/);
});

test('C-153 邊長 0 → 1，讀不懂（用真的 Chrome 量，命令列）', async () => {
  await expectBrowserFailure(oneSlide('<div class="slide" style="width:0px;height:100px"></div>'), /officecli 的輸出讀不懂/);
});

test('C-153 邊長超過 5400 → 1，讀不懂（用真的 Chrome 量，命令列）', async () => {
  await expectBrowserFailure(oneSlide('<div class="slide" style="width:5401px;height:100px"></div>'), /officecli 的輸出讀不懂/);
});

// 金絲雀（C-152 的假版本）：只聽本機，任何一次被連到都算數。C-152 的真 officecli 那組在 pptx-real.test.mjs。
async function canary() {
  let hits = 0;
  const server = http.createServer((req, res) => { hits++; res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(Buffer.alloc(0)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, hits: () => hits, close: () => new Promise(resolve => server.close(resolve)) };
}
test('C-152（假）officecli 的 HTML 含指向金絲雀的圖、樣式、背景 → 金絲雀 0 次，warnings 含 external_blocked；對照：測試程式連得到金絲雀', async () => {
  const watch = await canary();
  try {
    await new Promise((resolve, reject) => http.get(`${watch.url}/control.png`, res => { res.resume(); res.on('end', resolve); }).on('error', reject));
    assert.equal(watch.hits(), 1, '對照組：連得到金絲雀');
    const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${watch.url}/a.css"></head><body><div class="main"><div class="slide-container" data-slide="1"><div class="slide-label">1</div><div class="slide-wrapper"><div class="slide" style="width:640px;height:360px;background:#123456 url(${watch.url}/bg.png)"><img src="${watch.url}/img.png" alt="" style="position:absolute;left:0;top:0;width:10px;height:10px"></div></div></div></div></body></html>`;
    const box = sandbox();
    const work = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-canary-'));
    Object.assign(process.env, officecliEnv(box, { mode: 'raw', html }));
    const browser = await launch([], {});
    try {
      const result = await renderPptx(browser, snap, { workDir: work });
      assert.equal(watch.hits(), 1, '金絲雀沒有被連到（只有對照組那一次）');
      assert.ok(result.warnings.includes('external_blocked'));
    } finally {
      await browser.close();
      for (const key of ENV_KEYS) delete process.env[key];
      rmSync(work, { recursive: true, force: true });
      rmSync(box.dir, { recursive: true, force: true });
    }
  } finally { await watch.close(); }
});

// H1：整份 HTML 用 base64 放進一則 CDP 訊息，單則上限約 75 MiB（實測 74 可、76 不行）。這個測試用真的 Chrome 開一份 69 MiB 的真內容 HTML。
// 內容是真的：一張投影片、中央是隨機像素的 PNG（非壓縮，能解碼），大小撐到目標值。
const MiB = 1024 * 1024;
function noisePng(w, h) {
  const row = 1 + w * 3;
  const raw = Buffer.alloc(row * h);
  randomFillSync(raw);
  for (let y = 0; y < h; y++) raw[y * row] = 0;   // 每行的濾波方式：none
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
// 撐到目標位元組數的 HTML（一張投影片，中央是 base64 的 PNG）。
function bigDeck(target) {
  const head = '<!doctype html><html><head><meta charset="utf-8"></head><body><div class="main"><div class="slide-container" data-slide="1"><div class="slide-wrapper"><div class="slide" style="width:1280px;height:720px;background:#1d4ed8"><img alt="" style="position:absolute;left:0;top:0;width:1280px;height:720px" src="data:image/png;base64,';
  const tail = '"></div></div></div></div></body></html>';
  const budget = target - Buffer.byteLength(head) - Buffer.byteLength(tail);
  const bytes = Math.floor(budget * 3 / 4);
  const w = 2048, rowBytes = 1 + w * 3;
  const h = Math.floor((bytes - 8 * Math.ceil(bytes / 16384) - 512) / rowBytes);
  return head + noisePng(w, h).toString('base64') + tail;
}

test('C-153 69 MiB 的真內容 HTML（一張投影片、真的圖）→ 真的 Chrome 開得了，拍得出一頁', async t => {
  const html = bigDeck(69 * MiB);
  const size = Buffer.byteLength(html);
  assert.ok(size >= 68.5 * MiB && size <= 69 * MiB, `HTML 大小 ${size} 位元組`);
  const box = sandbox();
  const work = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-big-'));
  Object.assign(process.env, officecliEnv(box, { mode: 'raw', html }));
  const browser = await launch([], {});
  const started = Date.now();
  try {
    const result = await renderPptx(browser, snap, { workDir: work });
    const elapsed = Date.now() - started;
    t.diagnostic(`69 MiB HTML 轉完拍完：${elapsed} ms`);
    assert.equal(result.pages.length, 1);
    assert.deepEqual([result.pages[0].width, result.pages[0].height], [2560, 1440]);
    assert.ok(elapsed < 20000, `拍一頁花了 ${elapsed} ms（超過 20 秒就要回報）`);
  } finally {
    await browser.close();
    for (const key of ENV_KEYS) delete process.env[key];
    rmSync(work, { recursive: true, force: true });
    rmSync(box.dir, { recursive: true, force: true });
  }
});

// M1：字型別名真的注入頁面。在真的 Chrome 裡，注入後 document.fonts 要有別名表的 family（抽樣：游明朝、Yu Gothic，400 與 700）。
// 不為了測試在產品加出口：用包一層 browser.send 偷看 INJECT 之後的頁面。
test('C-157 字型別名真的注入頁面：注入後 document.fonts 有游明朝、Yu Gothic 的 400 與 700', async () => {
  const box = sandbox();
  const work = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-font-'));
  Object.assign(process.env, officecliEnv(box, { mode: 'ok', slides: solidSlides(['#123456']) }));
  const real = await launch([], {});
  let probe;
  const watched = {
    send: async (method, params, sessionId) => {
      const result = await real.send(method, params, sessionId);
      if (method === 'Runtime.evaluate' && String(params.expression).includes('document.head.appendChild(style)') && probe === undefined) {
        probe = await real.send('Runtime.evaluate', { expression: 'JSON.stringify([...document.fonts].map(f => [f.family.replace(/"/g, \'\'), String(f.weight)]))', returnByValue: true }, sessionId);
      }
      return result;
    },
    on: real.on,
    close: real.close,
  };
  try {
    await renderPptx(watched, snap, { workDir: work });
    assert.ok(probe, '注入之後沒有探到頁面');
    const faces = JSON.parse(probe.result.value);
    for (const family of ['游明朝', 'Yu Gothic']) {
      for (const weight of ['400', '700']) {
        assert.ok(faces.some(([f, w]) => f === family && w === weight), `缺 ${family} ${weight}：注入的別名沒有進頁面`);
      }
    }
  } finally {
    await real.close();
    for (const key of ENV_KEYS) delete process.env[key];
    rmSync(work, { recursive: true, force: true });
    rmSync(box.dir, { recursive: true, force: true });
  }
});

// #99 真的 soffice 與 poppler：C-24（隱藏投影片）、C-139 後半（真 soffice 匯出的檔、中文媒體名）、C-57（轉檔器本身的封網，兩個 host）。
// 這台沒有就印「略過」；CI（REDPEN_REQUIRE_ALL=1）缺了就紅。不准用假工具代替這份測試。
// 金絲雀：每個外部網址各有一個只聽 host 的埠，數 TCP 連線。對照組（a）每一種連結都要 >0，否則判準不成立。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkPptx, convertPptx, renderPptx } from '../lib/render/pptx.mjs';
import { tool } from '../lib/render/pdf.mjs';
import { readZip } from '../lib/render/zip.mjs';
import {
  png, decodePng, countPixels, isMagenta, isBlue, isGreen, isYellow, storeZip, fodp, odpZip, kParts, aParts, cleanSvgPart, g3Parts, G3_CELLS,
  K_LABELS, A_LABELS, mergeParts, deckBytes, entriesOf,
} from './pptx-real-fixtures.mjs';

const REQUIRE = process.env.REDPEN_REQUIRE_ALL === '1';
const SOFFICE = process.env.REDPEN_SOFFICE || 'soffice';
const run = promisify(execFile);
const have = name => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0;
const LABELS = [...K_LABELS, 'K6', ...A_LABELS];
// 基底的圖用黃色：藍色只能來自 K2、K4 的內嵌預覽圖（判定藍色的基線是 0）。
const BASE_PNG_B64 = png(16, 16, [255, 255, 0]).toString('base64');
const CHINESE_MEDIA = '圖片 一.png';
const CHINESE_MEDIA_PCT = '%E5%9C%96%E7%89%87%20%E4%B8%80.png';
const CHECKED = {};   // (c) 的結果，(d) 讀
const dirs = [];      // 建過的暫存資料夾，after 一起刪
let BASE = null;      // 基底 deck（兩張投影片、各一張黃色圖）的內容（Map：名稱 → 內容）

after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// 缺工具：CI 紅，本機略過。
function ready(t) {
  const missing = [];
  if (!(SOFFICE.includes('/') ? existsSync(SOFFICE) : have(SOFFICE))) missing.push('soffice');
  for (const name of ['pdftotext', 'pdftoppm', 'pdfinfo']) if (!have(name)) missing.push(name);
  if (missing.length === 0) return true;
  if (REQUIRE) assert.fail(`CI 缺 ${missing.join('、')}（REDPEN_REQUIRE_ALL=1 不准略過）`);
  t.skip(`略過：這台沒有 ${missing.join('、')}`);
  return false;
}
function work(tag) {
  const dir = mkdtempSync(path.join(tmpdir(), `redpen-real-${tag}-`));
  dirs.push(dir);
  return dir;
}
// 測試的 host：loopback 一定有；runner 的非 loopback IPv4 有就加。REQUIRE 時沒有就紅（C-57 要兩個 host）。
function hostsOf(t) {
  const list = [{ name: 'loop', ip: '127.0.0.1' }];
  let runner = null;
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal && runner === null) runner = a.address;
  }
  if (runner) list.push({ name: 'run', ip: runner });
  else if (REQUIRE) assert.fail('CI 沒有非 loopback 的 IPv4，C-57 要兩個 host（REDPEN_REQUIRE_ALL=1 不准略過）');
  else t.diagnostic('沒有非 loopback 的 IPv4，只跑 loopback');
  return list;
}

// 金絲雀：每個標籤一個埠，只聽 ip；數 TCP 連線（收到就斷）。
async function canaries(ip) {
  const map = {};
  for (const label of LABELS) {
    const counter = { n: 0 };
    const server = createServer(sock => { counter.n++; sock.on('error', () => {}); sock.destroy(); });
    await new Promise((res, rej) => { server.once('error', rej); server.listen(0, ip, res); });
    map[label] = { server, port: server.address().port, counter };
  }
  return {
    url: label => `http://${ip}:${map[label].port}/${label}`,
    // 連線要等事件處理完才計得到，讀之前先讓事件迴圈跑一段時間。
    counts: async () => { await new Promise(r => setTimeout(r, 500)); return Object.fromEntries(LABELS.map(l => [l, map[l].counter.n])); },
    close: () => Promise.all(LABELS.map(l => new Promise(r => map[l].server.close(() => r())))),
  };
}

// 全新設定檔的 soffice 參數（基底與對照組共用）。
const freshArgs = profile => [`-env:UserInstallation=${pathToFileURL(profile).href}`, '--headless', '--norestore', '--nolockcheck', '--nodefault', '--nofirststartwizard'];

// 用真的 soffice 把 fodp 匯出成 pptx（基底）。
async function convertFodp(dir, xml) {
  mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'deck.fodp');
  writeFileSync(src, xml);
  await tool('soffice', [...freshArgs(path.join(dir, 'base-profile')), '--convert-to', 'pptx', '--outdir', dir, src], { timeoutMs: 120000, totalMs: 120000 });
  const out = path.join(dir, 'deck.pptx');
  if (!existsSync(out)) throw new Error('基底檔做不出來');
  return entriesOf(readFileSync(out));
}
async function baseEntries() {
  if (!BASE) BASE = await convertFodp(work('base'), fodp({ pages: 2, img: BASE_PNG_B64 }));
  return BASE;
}

// 不經檢查、不帶防護的轉檔（對照組）。回傳 pdf 路徑或 null。
async function unprotectedPdf(bytes, dir) {
  mkdirSync(dir, { recursive: true });
  const input = path.join(dir, 'control.pptx');
  writeFileSync(input, bytes);
  await tool('soffice', [...freshArgs(path.join(dir, 'control-profile')), '--infilter=Impress MS PowerPoint 2007 XML', '--convert-to', 'pdf', '--outdir', dir, input], { timeoutMs: 120000, totalMs: 120000 });
  const pdf = path.join(dir, 'control.pdf');
  return existsSync(pdf) ? pdf : null;
}

// PDF 的頁數；每頁的像素（36 dpi）。
async function pdfPages(pdf) {
  const { stdout } = await run('pdfinfo', [pdf]);
  return Number(stdout.match(/^Pages:\s+(\d+)/m)?.[1]) || 0;
}
async function pagePixels(pdf, dir) {
  const stem = `${path.basename(pdf, '.pdf')}-pg`;
  await run('pdftoppm', ['-png', '-r', '36', pdf, path.join(dir, stem)]);
  return readdirSync(dir).filter(f => f.startsWith(`${stem}-`) && f.endsWith('.png')).sort()
    .map(f => decodePng(readFileSync(path.join(dir, f))));
}

// ---------- C-24：隱藏投影片 ----------

test('C-24 三張投影片、中間隱藏（show="0"）→ 3 頁，第 k 頁是第 k 張', async t => {
  if (!ready(t)) return;
  const dir = work('c24');
  const entries = await convertFodp(path.join(dir, 'src'), fodp({ pages: 3 }));
  const slide2 = entries.get('ppt/slides/slide2.xml').toString('utf8').replace(/<p:sld(\s|>)/, '<p:sld show="0"$1');
  const bytes = storeZip([...entries].map(([n, d]) => [n, n === 'ppt/slides/slide2.xml' ? Buffer.from(slide2) : d]));
  const out = await renderPptx({ data: bytes }, { workDir: dir });
  assert.equal(out.kind, 'pptx');
  assert.equal(out.pages.length, 3);
  for (const k of [1, 2, 3]) assert.ok(out.pages[k - 1].items.some(i => i.text === `SLIDE${k}TOKEN`), `第 ${k} 頁應有 SLIDE${k}TOKEN`);
});

test('C-24 兩張投影片 → 2 頁', async t => {
  if (!ready(t)) return;
  const base = await baseEntries();
  const out = await renderPptx({ data: storeZip([...base]) }, { workDir: work('c24two') });
  assert.equal(out.pages.length, 2);
});

// ---------- C-139 後半：真的 soffice 匯出的檔（含中文媒體名）通過檢查並轉出 ----------

test('C-139 真 soffice 匯出的 pptx：媒體項目名用中文，rels 用 %XX 與原字各一，通過檢查、轉得出來、圖看得到', async t => {
  if (!ready(t)) return;
  const base = await baseEntries();
  const media = [...base.keys()].find(n => n.startsWith('ppt/media/') && n.endsWith('.png'));
  assert.ok(media, '基底檔應該有一張 PNG 媒體');
  const oldName = media.slice('ppt/media/'.length);
  const renamed = [];
  for (const [name, data] of base) {
    if (name === media) renamed.push([`ppt/media/${CHINESE_MEDIA}`, data]);
    else if (name === 'ppt/slides/_rels/slide1.xml.rels') renamed.push([name, Buffer.from(data.toString('utf8').split(`media/${oldName}`).join(`media/${CHINESE_MEDIA_PCT}`))]);
    else if (name === 'ppt/slides/_rels/slide2.xml.rels') renamed.push([name, Buffer.from(data.toString('utf8').split(`media/${oldName}`).join(`media/${CHINESE_MEDIA}`))]);
    else renamed.push([name, data]);
  }
  const checked = checkPptx(storeZip(renamed));
  assert.equal(checked.blocked, false);
  assert.ok(readZip(checked.zip).some(e => e.name === `ppt/media/${CHINESE_MEDIA}`), '項目名要保留中文');
  const dir = work('c139');
  const pdf = path.join(dir, 'roundtrip.pdf');
  writeFileSync(pdf, await convertPptx(checked.zip, { workDir: dir }));
  assert.equal(await pdfPages(pdf), 2);
  const yellow = (await pagePixels(pdf, dir)).reduce((n, d) => n + countPixels(d, isYellow), 0);
  assert.ok(yellow > 0, '中文媒體名的圖應該畫得出來');
});

// ---------- C-57：轉檔器本身（真的 soffice、兩層防護、金絲雀，兩個 host） ----------

// 基線：基底（沒有 K 組、只有黃色圖）轉出來的頁上，藍、綠、洋紅都是 0。之後的判定才有意義（藍只能來自預覽圖）。
test('C-57 基線：基底轉出的頁上沒有藍、綠、洋紅', async t => {
  if (!ready(t)) return;
  const base = await baseEntries();
  const dir = work('baseline');
  const pdf = path.join(dir, 'base.pdf');
  writeFileSync(pdf, await convertPptx(checkPptx(storeZip([...base])).zip, { workDir: dir }));
  const pixels = await pagePixels(pdf, dir);
  assert.equal(pixels.reduce((n, d) => n + countPixels(d, isBlue), 0), 0, '基底不該有藍色');
  assert.equal(pixels.reduce((n, d) => n + countPixels(d, isGreen), 0), 0, '基底不該有綠色');
  assert.equal(pixels.reduce((n, d) => n + countPixels(d, isMagenta), 0), 0, '基底不該有洋紅');
});

test('C-57 (a) 對照組：連結組不經檢查、不帶防護 → 每一種連結都 >0；0 次就是金絲雀或連結組壞了，不合併', async t => {
  if (!ready(t)) return;
  const base = await baseEntries();
  for (const h of hostsOf(t)) {
    const can = await canaries(h.ip);
    try {
      const pdf = await unprotectedPdf(deckBytes(base, kParts(can.url)), work(`a-${h.name}`));
      const c = await can.counts();
      // 要每一種連得出去的各自 >0（K1、K3、K5、K7）；K2、K4 只報數字。
      for (const label of ['K1', 'K3', 'K5', 'K7']) assert.ok(c[label] > 0, `${h.name} ${label} 對照組應 >0，實際 ${c[label]}（產出 PDF：${pdf ? '有' : '沒有'}）`);
      t.diagnostic(`${h.name} 對照組 K2=${c.K2} K4v=${c.K4v} K4a=${c.K4a}`);
    } finally { await can.close(); }
  }
});

test('C-57 (b) 第二道單獨：連結組不經檢查、帶防護（convertPptx）→ 金絲雀 0 次', async t => {
  if (!ready(t)) return;
  const base = await baseEntries();
  for (const h of hostsOf(t)) {
    const can = await canaries(h.ip);
    try {
      await convertPptx(deckBytes(base, kParts(can.url)), { workDir: work(`b-${h.name}`) });
      const c = await can.counts();
      for (const label of K_LABELS) assert.equal(c[label], 0, `${h.name} ${label} 應為 0`);
    } finally { await can.close(); }
  }
});

test('C-57 (c) 正式流程（先 checkPptx）：所有外部種類、SVG／VML／內嵌物件、改名的 ODP → 金絲雀 0 次、本機圖不出現', async t => {
  if (!ready(t)) return;
  const base = await baseEntries();
  const g3dir = work('g3');
  const pathOf = cell => path.join(g3dir, `${cell}.png`);
  for (const [cell] of G3_CELLS) writeFileSync(pathOf(cell), png(64, 64, [255, 0, 255]));
  // 正向：假檔指到的本機圖真的在、讀得到、是洋紅的（路徑壞了就不能靠「沒洋紅」綠掉）。
  for (const [cell] of G3_CELLS) {
    const px = decodePng(readFileSync(pathOf(cell)));
    assert.equal(countPixels(px, isMagenta), 64 * 64, `${cell} 的本機圖讀不到或不是洋紅`);
  }
  for (const h of hostsOf(t)) {
    const can = await canaries(h.ip);
    try {
      const built = mergeParts([kParts(can.url), aParts(can.url), cleanSvgPart(), g3Parts('file', pathOf, ['svg', 'vml', 'docx', 'svgpng']), g3Parts('bare', pathOf)]);
      const checked = checkPptx(deckBytes(base, built));
      assert.equal(checked.blocked, true, '有超連結以外的外部關聯，應該 blocked');
      const dir = work(`c-${h.name}`);
      const pdf = path.join(dir, 'full.pdf');
      writeFileSync(pdf, await convertPptx(checked.zip, { workDir: dir }));
      // ODP 改名成 .pptx：能不能過檢查都算；轉出來也不准連外。
      let odp = { rejected: false };
      try {
        await convertPptx(checkPptx(odpZip([can.url('K6')])).zip, { workDir: work(`odp-${h.name}`) });
      } catch (error) { odp = { rejected: true, message: error.message }; }
      const c = await can.counts();
      for (const label of LABELS) assert.equal(c[label], 0, `${h.name} ${label} 應為 0，實際 ${c[label]}`);
      const pixels = await pagePixels(pdf, dir);
      CHECKED[h.name] = {
        pages: await pdfPages(pdf),
        magenta: pixels.reduce((n, d) => n + countPixels(d, isMagenta), 0),
        blue: pixels.reduce((n, d) => n + countPixels(d, isBlue), 0),
        green: pixels.reduce((n, d) => n + countPixels(d, isGreen), 0),
        odp,
      };
      assert.equal(CHECKED[h.name].magenta, 0, `${h.name} 本機圖不應出現在頁上`);
    } finally { await can.close(); }
  }
});

test('C-57 (d) 轉得出來：(c) 的 PPTX 有 PDF 頁；about:blank 化後的內嵌預覽圖（藍）、沒有外部參照的 SVG 圖示（綠）在頁上看得到', async t => {
  if (!ready(t)) return;
  for (const h of hostsOf(t)) {
    const r = CHECKED[h.name];
    assert.ok(r, `${h.name} 沒有 (c) 的結果，(c) 要先過`);
    assert.ok(r.pages >= 1, `${h.name} 應有 PDF 頁`);
    assert.ok(r.blue > 0, `${h.name} 藍色的預覽圖沒出現在頁上`);
    assert.ok(r.green > 0, `${h.name} 綠色的 SVG 圖示沒出現在頁上`);
  }
});

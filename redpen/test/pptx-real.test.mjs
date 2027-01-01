// #99 PPTX 真的 officecli 1.0.169 那組（C-24、C-149～C-152）。fixture 全部是測試程式產生的假內容。
// 沒有 officecli 時略過（印「略過」）；REDPEN_REQUIRE_ALL=1 時缺就紅。開瀏覽器：請用 flock 包起來跑
//   REDPEN_NO_SANDBOX=1 flock /home/worker/work/UsefulScripts-team/browser.lock node --test test/pptx-real.test.mjs
// 這組在 #99 實作時這台沒有 officecli，沒有跑過；CI 第一次跑才會真的驗到（見報告）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch } from '../lib/chrome.mjs';
import { renderPptx } from '../lib/render/pptx.mjs';
import { countPixels, decodePng, hex, near, onPath, rgbAt } from './pptx-helpers.mjs';
import { bgBlip, bgBlipSvg, bgSolid, deck, ole, pic, png, RELTYPE, text } from './pptx-real-fixtures.mjs';

const BIN = process.env.REDPEN_OFFICECLI || 'officecli';
const REQUIRE = process.env.REDPEN_REQUIRE_ALL === '1';
const present = await onPath(BIN);
const skip = present || REQUIRE ? false : 'officecli 不在 PATH（略過；REDPEN_REQUIRE_ALL=1 時會紅）';
// 缺工具而要求全部跑：這個測試會紅，而不是默默略過。
const need = () => { if (!present) throw new Error(`缺 officecli（${BIN}）：REDPEN_REQUIRE_ALL=1 時不准略過`); };

// 用真的 officecli 與 Chrome 跑 renderPptx：一定關瀏覽器、刪工作資料夾。
async function renderDeck(bytes) {
  need();
  const work = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-real-'));
  const browser = await launch([], {});
  try {
    return await renderPptx(browser, { data: bytes }, { workDir: work });
  } finally {
    await browser.close();
    rmSync(work, { recursive: true, force: true });
  }
}
// 一張圖的某個範圍裡有幾個「墨色」像素（任一通道 < 200）。
function inkIn(img, { x, y, w, h }) {
  let n = 0;
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
    const [r, g, b] = rgbAt(img, i, j);
    if (r < 200 || g < 200 || b < 200) n++;
  }
  return n;
}
// 圖的某個範圍的位元組（比兩張圖同一塊是否不同）。
const regionBytes = (img, { x, y, w, h }) => {
  const out = [];
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) out.push(...rgbAt(img, i, j));
  return Buffer.from(out);
};
const WHITE = [255, 255, 255];
const SLIDE = { w: 1280, h: 720 };

test('C-24 兩張投影片的 PPTX → 2 頁；兩頁各自的底色正確', { skip }, async () => {
  const colors = ['c8102e', '1d4ed8'];
  const result = await renderDeck(deck({ slides: colors.map(c => ({ bg: bgSolid(c) })) }));
  assert.equal(result.pages.length, 2);
  result.pages.forEach((page, k) => {
    const img = decodePng(page.tiles[0].png);
    assert.deepEqual(rgbAt(img, Math.floor(img.w / 2), Math.floor(img.h / 2)), hex(`#${colors[k]}`), `第 ${k + 1} 頁的底色`);
  });
});

test('C-149 5 張（含 1 張隱藏）各一個底色 → 5 頁，第 k 頁中央是第 k 色；隱藏的也拍；warnings 為 []', { skip }, async () => {
  const colors = ['#c8102e', '#0b6e4f', '#1d4ed8', '#7c2d12', '#4c1d95'];
  // 寫進檔的是不帶 # 的；檢查時用帶 # 的 hex()

  const bytes = deck({ slides: colors.map((c, i) => ({ bg: bgSolid(c.slice(1)), hidden: i === 2 })) });
  const result = await renderDeck(bytes);
  assert.equal(result.pages.length, 5);
  assert.deepEqual(result.warnings, []);
  result.pages.forEach((page, k) => {
    const img = decodePng(page.tiles[0].png);
    assert.deepEqual(rgbAt(img, Math.floor(img.w / 2), Math.floor(img.h / 2)), hex(colors[k]), `第 ${k + 1} 頁`);
  });
});

test('C-150 字有畫出來：英文與日文框裡有墨色像素；同位置、同字數、不同日文字的框，像素不同（擋豆腐框）', { skip }, async () => {
  const box = { x: 100, y: 100, w: 1000, h: 200 };
  const japanese = value => ({ shapes: [text({ id: 2, ...box, value, lang: 'ja-JP', font: 'Noto Sans CJK JP', sz: 4800 })] });
  const bytes = deck({
    slides: [
      { bg: bgSolid('ffffff'), shapes: [text({ id: 2, ...box, value: 'Hello World 123', sz: 4800 })] },
      japanese('こんにちは世界元'),
      japanese('さようなら未来図'),
    ],
  });
  const [english, first, second] = (await renderDeck(bytes)).pages.map(page => decodePng(page.tiles[0].png));
  const scaled = { x: box.x * 2, y: box.y * 2, w: box.w * 2, h: box.h * 2 };
  const englishInk = inkIn(english, scaled), japaneseInk = inkIn(first, scaled);
  assert.ok(englishInk > 0, `英文框的墨色像素 ${englishInk}（要 > 0）`);
  assert.ok(japaneseInk > 0, `日文框的墨色像素 ${japaneseInk}（要 > 0）`);
  assert.notDeepEqual(regionBytes(first, scaled), regionBytes(second, scaled), '不同日文字的框像素不同（不是豆腐框）');
  assert.ok(inkIn(second, scaled) > 0, `第三張日文框的墨色像素 ${inkIn(second, scaled)}（要 > 0）`);
});

test('C-151 第 1 張的背景圖與第 2 張的內嵌圖片都畫在對應頁上', { skip }, async () => {
  const green = png(64, 64, [0, 160, 0]);
  const red = png(64, 64, [220, 0, 0]);
  const bytes = deck({
    slides: [
      { bg: bgBlip('rId2'), rels: [['rId2', RELTYPE.image, '../media/bg.png']] },
      { bg: bgSolid('ffffff'), shapes: [pic({ id: 2, x: 200, y: 200, w: 400, h: 300, rid: 'rId2' })], rels: [['rId2', RELTYPE.image, '../media/inline.png']] },
    ],
    media: { 'media/bg.png': green, 'media/inline.png': red },
  });
  const [background, inline] = (await renderDeck(bytes)).pages.map(page => decodePng(page.tiles[0].png));
  assert.deepEqual(rgbAt(background, 10, 10), [0, 160, 0], '背景圖畫在第 1 頁');
  assert.deepEqual(rgbAt(inline, 500, 500), [220, 0, 0], '內嵌圖片畫在第 2 頁');
  assert.deepEqual(rgbAt(inline, 20, 20), WHITE, '第 2 頁其餘是白的');
});

// 金絲雀：只聽本機的伺服器，任何一次被連到都算數。
async function canary() {
  let hits = 0;
  const server = http.createServer((req, res) => { hits++; res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(png(8, 8, [255, 0, 255])); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, hits: () => hits, close: () => new Promise(resolve => server.close(resolve)) };
}
// 對照組：測試程式自己連金絲雀，證明它真的連得到（否則 0 次不算數）。
async function reachable(url) {
  await new Promise((resolve, reject) => http.get(`${url}/control.png`, res => { res.resume(); res.on('end', resolve); }).on('error', reject));
}

test('C-152 外部與本機參照（連結圖片、連結背景、連結媒體、OLE 連結、超連結、指向本機的連結圖片、內嵌 SVG 的 http 與 file 參照）→ 金絲雀 0 次、本機圖不出現、SVG 的色塊有畫出來', { skip }, async () => {
  const watch = await canary();
  const work = mkdtempSync(path.join(tmpdir(), 'redpen-pptx-canary-'));
  const localFile = path.join(work, 'local-only.png');
  writeFileSync(localFile, png(64, 64, [255, 0, 170]));
  const localUrl = `file://${localFile}`;
  const LOCAL = [255, 0, 170];
  const svgBody = url => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><image href="${url}/svg-ref.png" width="200" height="200"/><image href="${localUrl}" width="60" height="60"/><rect x="0" y="0" width="100" height="100" fill="#00aa00"/></svg>`;
  const ext = (rid, url) => [rid, RELTYPE.image, url, true];
  const cases = {
    'linked image': { slides: [{ shapes: [pic({ id: 2, x: 100, y: 100, w: 300, h: 200, rid: 'rId2', linked: true })], rels: [ext('rId2', `${watch.url}/linked.png`)] }] },
    'linked background': { slides: [{ bg: bgBlip('rId2', true), rels: [ext('rId2', `${watch.url}/bg.png`)] }] },
    'linked media': { slides: [{ shapes: [`<p:pic><p:nvPicPr><p:cNvPr id="2" name="m"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId2"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`], rels: [['rId2', RELTYPE.video, `${watch.url}/movie.mp4`, true], ['rId3', RELTYPE.image, '../media/poster.png']], media: { 'media/poster.png': png(8, 8, [10, 10, 10]) } }] },
    'OLE link': { slides: [{ shapes: [ole({ id: 2, x: 100, y: 100, w: 200, h: 120, rid: 'rId2' })], rels: [['rId2', RELTYPE.oleObject, `${watch.url}/book.xlsx`, true]] }] },
    hyperlink: { slides: [{ shapes: [text({ id: 2, x: 100, y: 100, w: 600, h: 80, value: 'link', link: 'rId2' })], rels: [['rId2', RELTYPE.hyperlink, `${watch.url}/page`, true]] }] },
    'linked image to local file': { slides: [{ shapes: [pic({ id: 2, x: 100, y: 100, w: 200, h: 200, rid: 'rId2', linked: true })], rels: [['rId2', RELTYPE.image, localUrl, true]] }] },
    'embedded SVG (picture)': { slides: [{ shapes: [pic({ id: 2, x: 100, y: 100, w: 200, h: 200, rid: 'rId2', svg: 'rId3' })], rels: [['rId2', RELTYPE.image, '../media/fallback.png'], ['rId3', RELTYPE.svg, '../media/pic.svg']] }], media: { 'media/fallback.png': png(8, 8, [0, 0, 255]), 'media/pic.svg': Buffer.from(svgBody(watch.url)) } },
    'embedded SVG (background)': { slides: [{ bg: bgBlipSvg('rId2', 'rId3'), rels: [['rId2', RELTYPE.image, '../media/fallback.png'], ['rId3', RELTYPE.svg, '../media/bg.svg']] }], media: { 'media/fallback.png': png(8, 8, [0, 0, 255]), 'media/bg.svg': Buffer.from(svgBody(watch.url)) } },
  };
  try {
    // 正對照：本機色（LOCAL）畫得出來時，偵測能數到它（否則下面「本機圖不出現」是空轉）。
    const control = (await renderDeck(deck({
      slides: [{ bg: bgSolid('ffffff'), shapes: [pic({ id: 2, x: 100, y: 100, w: 200, h: 200, rid: 'rId2' })], rels: [['rId2', RELTYPE.image, '../media/local-colour.png']] }],
      media: { 'media/local-colour.png': png(64, 64, LOCAL) },
    }))).pages[0];
    assert.ok(countPixels(decodePng(control.tiles[0].png), near(LOCAL, 6)) > 0, '正對照：嵌入的本機色有畫出來（偵測數得到）');
    await reachable(watch.url);
    assert.equal(watch.hits(), 1, '對照組：測試程式連得到金絲雀');
    for (const [name, spec] of Object.entries(cases)) {
      const before = watch.hits();
      let pages;
      try {
        pages = (await renderDeck(deck(spec))).pages;
      } catch (error) {
        // 內嵌 SVG 不准拒收：拒收就是失敗（DESIGN 第 8 節「PPTX」：C-152 紅就不收 PPTX，不是放寬）。其他種若被拒，照設計：不收，金絲雀仍然 0 次。
        if (name.startsWith('embedded SVG')) throw error;
        assert.match(error.message, /officecli 讀不了這個 PPTX/, `${name}：拒收只能是讀不了`);
        assert.equal(watch.hits() - before, 0, `${name}：金絲雀 0 次`);
        continue;
      }
      assert.equal(watch.hits() - before, 0, `${name}：金絲雀 0 次`);
      for (const page of pages) {
        const img = decodePng(page.tiles[0].png);
        assert.equal(countPixels(img, near(LOCAL, 6)), 0, `${name}：本機檔的圖不出現在頁上`);
      }
      if (name.startsWith('embedded SVG')) {
        const img = decodePng(pages[0].tiles[0].png);
        const svgBlock = countPixels(img, near(hex('#00aa00'), 12));
        assert.ok(svgBlock > 0, `${name}：SVG 的色塊像素 ${svgBlock}（要 > 0；SVG 真的被載入）`);
      }
    }
    assert.equal(watch.hits(), 1, '只有對照組那一次');
  } finally {
    await watch.close();
    rmSync(work, { recursive: true, force: true });
  }
});

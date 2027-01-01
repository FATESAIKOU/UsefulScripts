// #87 C-22：真的 poppler（pdftotext、pdftoppm）。這台沒有就印「略過」；CI（REDPEN_REQUIRE_ALL=1）缺了就紅。
// 假內容 PDF 由 test/pdf-fixtures.mjs 產生（搬自探針；probe 測試已刪）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renderPdf } from '../lib/render/pdf.mjs';
import { makeTextPdf, makeImagePdf } from './pdf-fixtures.mjs';

const REQUIRE = process.env.REDPEN_REQUIRE_ALL === '1';
const have = name => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0;
// 缺工具：CI 紅，本機略過。
function ready(t) {
  const missing = ['pdftotext', 'pdftoppm'].filter(name => !have(name));
  if (missing.length === 0) return true;
  if (REQUIRE) assert.fail(`CI 缺 ${missing.join('、')}（REDPEN_REQUIRE_ALL=1 不准略過）`);
  t.skip(`略過：這台沒有 ${missing.join('、')}`);
  return false;
}

// 讀 PGM（pdftoppm -gray 的輸出），回傳寬、高與像素。
function readPgm(file) {
  const bytes = readFileSync(file);
  const header = bytes.subarray(0, 64).toString('latin1').match(/^P5\s+(\d+)\s+(\d+)\s+255\s/);
  const width = Number(header[1]), height = Number(header[2]);
  return { width, height, pixels: bytes.subarray(header[0].length) };
}
// 框裡有沒有墨（灰階 < 128 的像素）。
const inkIn = (pgm, { x, y, w, h }) => {
  for (let yy = Math.max(0, y); yy < Math.min(pgm.height, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(pgm.width, x + w); xx++) if (pgm.pixels[yy * pgm.width + xx] < 128) return true;
  }
  return false;
};

test('C-22 PDF 三頁：直的一頁、轉 90° 與轉 270° 的非正方形頁各一（其中一個字含 & 與 <）→ 3 頁，每頁都有元素、框蓋到墨、text 是原字', async t => {
  if (!ready(t)) return;
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-c22-'));
  try {
    const data = makeTextPdf([
      { w: 300, h: 400, text: [{ x: 20, y: 350, str: 'Hello' }] },
      { w: 300, h: 200, rotate: 90, text: [{ x: 20, y: 100, str: 'Turn&A<B>' }] },
      { w: 300, h: 200, rotate: 270, text: [{ x: 200, y: 20, str: 'Left' }] },
    ]);
    const result = await renderPdf({ data }, { workDir: dir });
    assert.equal(result.kind, 'pdf');
    assert.equal(result.pages.length, 3);
    assert.deepEqual(result.warnings, []);
    const expected = ['Hello', 'Turn&A<B>', 'Left'];
    result.pages.forEach((page, k) => {
      const line = page.items.find(i => i.parent !== null);
      assert.ok(line, `第 ${k + 1} 頁有元素`);
      assert.equal(line.text, expected[k]);
      assert.ok(line.box.x >= 0 && line.box.y >= 0 && line.box.x + line.box.w <= page.width && line.box.y + line.box.h <= page.height, '框在頁內');
    });
    // 旋轉頁的寬高比對得上旋轉後的頁（200×300 → 2:3）
    assert.ok(Math.abs(result.pages[1].width / result.pages[1].height - 200 / 300) < 0.02);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-22 框蓋到字的像素（真 poppler 的灰階輸出，與產品同樣的縮放）', async t => {
  if (!ready(t)) return;
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-c22-ink-'));
  try {
    const data = makeTextPdf([
      { w: 300, h: 400, text: [{ x: 20, y: 350, str: 'Hello' }] },
      { w: 300, h: 200, rotate: 90, text: [{ x: 20, y: 100, str: 'Turn&A<B>' }] },
      { w: 300, h: 200, rotate: 270, text: [{ x: 200, y: 20, str: 'Left' }] },
    ]);
    const result = await renderPdf({ data }, { workDir: dir });
    const pdfFile = path.join(dir, 'ink.pdf');
    writeFileSync(pdfFile, data);
    const prefix = path.join(dir, 'gray');
    const run = spawnSync('pdftoppm', ['-gray', '-scale-to', '2000', '-cropbox', pdfFile, prefix], { encoding: 'utf8' });
    assert.equal(run.status, 0);
    const grays = readdirSync(dir).filter(name => /^gray-\d+\.pgm$/.test(name)).sort();
    assert.equal(grays.length, 3);
    result.pages.forEach((page, k) => {
      const pgm = readPgm(path.join(dir, grays[k]));
      assert.equal(pgm.width, page.width, `第 ${k + 1} 頁寬`);
      assert.equal(pgm.height, page.height, `第 ${k + 1} 頁高`);
      for (const item of page.items.filter(i => i.parent !== null)) assert.ok(inkIn(pgm, item.box), `第 ${k + 1} 頁的 ${item.id} 框裡沒有墨`);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-22 純圖 PDF → no_text_layer、無元素（頁仍有圖）', async t => {
  if (!ready(t)) return;
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-c22-img-'));
  try {
    const result = await renderPdf({ data: makeImagePdf(200, 200) }, { workDir: dir });
    assert.deepEqual(result.warnings, ['no_text_layer']);
    assert.equal(result.pages.length, 1);
    assert.deepEqual(result.pages[0].items, []);
    assert.equal(result.pages[0].tiles[0].png.readUInt32BE(16) > 0, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-22 CropBox 不從原點起：框蓋到字的墨（真 poppler；守 -cropbox）', async t => {
  if (!ready(t)) return;
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-c22-crop-'));
  try {
    const data = makeTextPdf([{ w: 300, h: 200, crop: [40, 30, 260, 170], text: [{ x: 60, y: 60, str: 'Crop' }] }]);
    const result = await renderPdf({ data }, { workDir: dir });
    assert.equal(result.pages.length, 1);
    const line = result.pages[0].items.find(i => i.parent !== null);
    assert.ok(line, '有元素');
    assert.equal(line.text, 'Crop');
    const pdfFile = path.join(dir, 'crop.pdf');
    writeFileSync(pdfFile, data);
    const prefix = path.join(dir, 'gray');
    assert.equal(spawnSync('pdftoppm', ['-gray', '-scale-to', '2000', '-cropbox', pdfFile, prefix]).status, 0);
    const [gray] = readdirSync(dir).filter(name => /^gray-\d+\.pgm$/.test(name));
    const pgm = readPgm(path.join(dir, gray));
    assert.equal(pgm.width, result.pages[0].width, '寬與產品的 CropBox 圖一致');
    assert.equal(pgm.height, result.pages[0].height, '高與產品的 CropBox 圖一致');
    assert.ok(inkIn(pgm, line.box), '框裡有墨（沒用 -cropbox 時座標會偏）');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

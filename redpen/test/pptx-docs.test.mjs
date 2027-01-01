// #99 日文字型別名（C-157）與說明文字（C-158）。不開瀏覽器。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fontAliasCss } from '../lib/render/pptx.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const redpen = path.join(root, 'redpen.mjs');

// DESIGN 第 8 節「PPTX」的字型別名表：別名（family）→ 400 與 700 的 local() 來源，依序。
const FAMILIES = [
  { names: ['游明朝', 'Yu Mincho', 'ＭＳ 明朝', 'ＭＳ Ｐ明朝', 'MS Mincho', 'MS PMincho'], regular: ['YuMin-Medium', 'HiraMinProN-W3'], bold: ['YuMin-Demibold', 'HiraMinProN-W6'] },
  { names: ['游ゴシック', '游ゴシック Light', '游ゴシック Medium', 'Yu Gothic', 'Yu Gothic Light', 'Yu Gothic Medium', 'Yu Gothic UI', 'ＭＳ ゴシック', 'ＭＳ Ｐゴシック', 'MS Gothic', 'MS PGothic', 'メイリオ', 'Meiryo'], regular: ['YuGo-Medium', 'HiraKakuProN-W3'], bold: ['YuGo-Bold', 'HiraKakuProN-W6'] },
];
// 解出每條 @font-face：family、weight、src 的 local() 名稱（依序）。
function faces(css) {
  return [...css.matchAll(/@font-face\{font-family:"([^"]*)";font-weight:(\d+);src:([^}]*)\}/g)].map(([, family, weight, src]) => ({
    family, weight: Number(weight), sources: [...src.matchAll(/local\("([^"]*)"\)/g)].map(m => m[1]),
  }));
}

test('C-157 fontAliasCss()：表裡每個名字各有 400、700 兩條 @font-face，local() 順序如表（自己的名字放第一個，700 是自己的名字加 Bold）', () => {
  const css = fontAliasCss();
  const all = faces(css);
  const expected = FAMILIES.flatMap(({ names, regular, bold }) => names.flatMap(name => [
    { family: name, weight: 400, sources: [name, ...regular] },
    { family: name, weight: 700, sources: [`${name} Bold`, ...bold] },
  ]));
  assert.equal(all.length, expected.length, '每個名字各兩條');
  assert.deepEqual(all, expected);
});

test('C-157 fontAliasCss() 是純函式：每次呼叫內容相同', () => {
  assert.equal(fontAliasCss(), fontAliasCss());
});

test('C-158 --help 列出 .pptx（最多 100 張）、officecli 的裝法、1.0.169 與「匯出成 PDF 再開」；--version 是 0.4.0', () => {
  const help = spawnSync(process.execPath, [redpen, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /PPTX（\.pptx，最多 100 張）/);
  assert.match(help.stdout, /brew install officecli/);
  assert.match(help.stdout, /npm install -g @officecli\/officecli/);
  assert.match(help.stdout, /REDPEN_OFFICECLI/);
  assert.match(help.stdout, /officecli 1\.0\.169 測過/);
  assert.match(help.stdout, /匯出成 PDF 再開/);
  const version = spawnSync(process.execPath, [redpen, '--version'], { encoding: 'utf8' });
  assert.equal(version.stdout.trim(), 'redpen 0.4.0');
});

test('C-158 README 與 AI-USAGE 列出 .pptx、officecli、1.0.169、匯出成 PDF 那一句', () => {
  for (const file of ['README.md', 'AI-USAGE.md']) {
    const text = readFileSync(path.join(root, file), 'utf8');
    assert.match(text, /\.pptx/, `${file} 列出 .pptx`);
    assert.match(text, /officecli/, `${file} 提到 officecli`);
    assert.match(text, /1\.0\.169/, `${file} 寫明在 1.0.169 測過`);
    assert.match(text, /匯出成 PDF 再開/, `${file} 有匯出成 PDF 那一句`);
  }
});

test('C-158 README 與 AI-USAGE 不再說 PPTX 不收、要用 LibreOffice 或 soffice', () => {
  for (const file of ['README.md', 'AI-USAGE.md']) {
    const text = readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(text, /不收 `\.pptx`/, `${file} 沒有「不收 .pptx」`);
    assert.doesNotMatch(text, /soffice|LibreOffice/i, `${file} 沒有 soffice、LibreOffice 的說法`);
  }
});

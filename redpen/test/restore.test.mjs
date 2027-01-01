// restore（接回時把超出頁面的框調回頁內，C-91；換版後元素 id 重新對應，C-202）。純函式，不開瀏覽器。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { restore } from '../lib/desktop-core.mjs';
import { validateMarks } from '../lib/result.mjs';

const page = { width: 100, height: 80, items: [] };
const base = { page: 1, box: null, itemId: null, label: '整頁', comment: '意見', input: 'typed' };
const withBox = (box, extra = {}) => ({ ...base, box, ...extra });

test('C-91 頁內的框原樣，moved 為 0', () => {
  const marks = [withBox([10, 10, 20, 20]), withBox([0, 0, 100, 80])];
  const result = restore([page], marks);
  assert.deepEqual(result.marks, marks);
  assert.equal(result.moved, 0);
});

test('C-91 部分超出 → 取交集，四個整數，寬高 ≥1', () => {
  const [mark] = restore([page], [withBox([90.5, 70.2, 20.3, 20.6])]).marks;
  assert.deepEqual(mark.box, [90, 70, 10, 10]);
  for (const value of mark.box) assert.ok(Number.isInteger(value));
  const [left] = restore([page], [withBox([-5.5, 5, 10, 10])]).marks;
  assert.deepEqual(left.box, [0, 5, 5, 10]);
});

test('C-91 整個在頁外 → box: null、itemId: null', () => {
  const result = restore([page], [withBox([120, 0, 5, 5], { itemId: null })]);
  assert.equal(result.marks[0].box, null);
  assert.equal(result.marks[0].itemId, null);
  assert.equal(result.moved, 1);
});

test('C-91 comment、label、input、sent 一字不動', () => {
  const mark = withBox([90, 70, 30, 30], { comment: '  保留  ', label: '名稱', input: 'phrase', sent: true });
  const [out] = restore([page], [mark]).marks;
  assert.equal(out.comment, '  保留  ');
  assert.equal(out.label, '名稱');
  assert.equal(out.input, 'phrase');
  assert.equal(out.sent, true);
  // 整頁意見（box 為 null）也一樣
  const [whole] = restore([page], [withBox(null, { comment: '整頁的字', label: '整頁' })]).marks;
  assert.equal(whole.comment, '整頁的字');
});

test('C-91 moved 等於 box 被改的則數（頁內與整頁意見不算）', () => {
  const marks = [withBox([10, 10, 5, 5]), withBox([95, 75, 20, 20]), withBox(null), withBox([-30, 0, 10, 10])];
  assert.equal(restore([page], marks).moved, 2);
});

test('C-91 不改傳入的東西', () => {
  const marks = [withBox([95, 75, 20, 20]), withBox([120, 0, 5, 5])];
  const before = JSON.stringify(marks);
  const pagesBefore = JSON.stringify([page]);
  restore([page], marks);
  assert.equal(JSON.stringify(marks), before);
  assert.equal(JSON.stringify([page]), pagesBefore);
});

test('C-91 結果都通過 C-32 的意見規則', () => {
  const marks = [withBox([95, 75, 20, 20]), withBox([120, 0, 5, 5]), withBox([-3, -3, 10, 10])];
  const { marks: fixed } = restore([page], marks);
  assert.doesNotThrow(() => validateMarks([page], fixed.map(m => ({ ...m, page: 1 }))));
});

test('C-91 page 不在範圍的原樣不動', () => {
  const mark = withBox([500, 500, 10, 10], { page: 3 });
  const result = restore([page], [mark]);
  assert.deepEqual(result.marks, [mark]);
  assert.equal(result.moved, 0);
});

test('C-202 restore 換版後元素 id 不在了 → itemId 清成 null，框與其餘欄位不動', () => {
  const name = 'C-202 接回：換版後元素 id 不在了 → itemId 清成 null，框與其餘欄位不動';
  const vectors = JSON.parse(readFileSync(new URL('../lib/desktop-vectors.json', import.meta.url)));
  const v = vectors.find(x => x.name === name);
  assert.ok(v, `向量要存在：${name}`);
  assert.deepEqual(restore(...v.args), v.out, name);
});

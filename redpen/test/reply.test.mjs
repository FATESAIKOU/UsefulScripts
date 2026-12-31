// 手機回覆的讀取與外形檢查（純函式，不開瀏覽器）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseReply, readReply, REPLY_LIMIT } from '../lib/reply.mjs';

const sha = '0'.repeat(63) + '1';
const mark = { box: [10, 10, 30, 30], itemId: null, label: '左上', comment: '字太小', input: 'typed' };
const good = (extra = {}) => ({ v: 1, count: 2, pages: [{ i: 2, sha256: sha, width: 100, height: 80, marks: [mark] }], ...extra });
const text = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));

test('C-82 合法回覆：回傳 count 與逐張的 i、sha256、寬高、意見', () => {
  const reply = parseReply(text(good()));
  assert.equal(reply.count, 2);
  assert.deepEqual(reply.pages.map(p => p.i), [2]);
  assert.equal(reply.pages[0].sha256, sha);
  assert.deepEqual([reply.pages[0].width, reply.pages[0].height], [100, 80]);
  assert.equal(reply.pages[0].marks[0].comment, '字太小');
});

test('C-82 reply_to 與不認得的欄位忽略', () => {
  const reply = parseReply(text(good({ reply_to: 'x', extra: { a: 1 } })));
  assert.equal(reply.count, 2);
});

test('C-84 v 是 1 且 cancelled: true → 取消，不看其他欄位', () => {
  assert.deepEqual(parseReply(text({ v: 1, cancelled: true })), { cancelled: true });
  assert.deepEqual(parseReply(text({ v: 1, cancelled: true, count: 'bad', pages: 42 })), { cancelled: true });
});

test('C-85 cancelled 省略或 false 是沒取消', () => {
  assert.equal(parseReply(text(good())).cancelled, undefined);
  assert.equal(parseReply(text(good({ cancelled: false }))).count, 2);
});

test('C-85 回覆不是 JSON → 拒絕', () => {
  assert.throws(() => parseReply(text('{not json')), /不是 JSON/);
});

test('C-85 v 不是 1 → 拒絕', () => {
  assert.throws(() => parseReply(text(good({ v: 2 }))), /v 不是 1/);
  assert.throws(() => parseReply(text({ count: 1, pages: [] })), /v 不是 1/);
});

test('C-85 cancelled 不是布林 → 拒絕', () => {
  assert.throws(() => parseReply(text(good({ cancelled: 'yes' }))), /cancelled 不是布林/);
  assert.throws(() => parseReply(text(good({ cancelled: 0 }))), /cancelled 不是布林/);
});

test('C-85 count 不是正整數 → 拒絕', () => {
  for (const count of [0, -1, 1.5, '2', null]) assert.throws(() => parseReply(text(good({ count }))), /count 不是正整數/, `count=${count}`);
});

test('C-85 pages 不是非空陣列 → 拒絕', () => {
  assert.throws(() => parseReply(text(good({ pages: [] }))), /pages 不是非空陣列/);
  assert.throws(() => parseReply(text(good({ pages: {} }))), /pages 不是非空陣列/);
});

test('C-85 i 超出 1…count → 拒絕', () => {
  assert.throws(() => parseReply(text(good({ pages: [{ ...good().pages[0], i: 3 }] }))), /i 超出 1…count/);
  assert.throws(() => parseReply(text(good({ pages: [{ ...good().pages[0], i: 0 }] }))), /i 超出 1…count/);
});

test('C-85 i 重複 → 拒絕，訊息指出第幾張', () => {
  const page = good().pages[0];
  assert.throws(() => parseReply(text(good({ pages: [page, page] }))), /第 2 張重複/);
});

test('C-85 sha256 格式錯 → 拒絕，指出第幾張', () => {
  assert.throws(() => parseReply(text(good({ pages: [{ ...good().pages[0], sha256: 'ABC' }] }))), /第 2 張的 sha256 格式錯/);
  assert.throws(() => parseReply(text(good({ pages: [{ ...good().pages[0], sha256: 'A'.repeat(64) }] }))), /第 2 張的 sha256 格式錯/);
});

test('C-85 width 或 height 不是正整數 → 拒絕，指出第幾張', () => {
  for (const patch of [{ width: 0 }, { height: -3 }, { width: 1.5 }, { height: '80' }]) {
    assert.throws(() => parseReply(text(good({ pages: [{ ...good().pages[0], ...patch }] }))), /第 2 張的寬或高不是正整數/, JSON.stringify(patch));
  }
});

test('C-85 某筆沒有意見 → 拒絕，指出第幾張', () => {
  assert.throws(() => parseReply(text(good({ pages: [{ ...good().pages[0], marks: [] }] }))), /第 2 張沒有意見/);
  const { marks, ...noMarks } = good().pages[0];
  assert.throws(() => parseReply(text(good({ pages: [noMarks] }))), /第 2 張沒有意見/);
});

test('C-85 itemId 有給而不是 null → 拒絕，省略或 null 可以', () => {
  assert.throws(() => parseReply(text(good({ pages: [{ ...good().pages[0], marks: [{ ...mark, itemId: 'a' }] }] }))), /第 2 張的 itemId 必須是 null 或省略/);
  assert.equal(parseReply(text(good({ pages: [{ ...good().pages[0], marks: [{ ...mark, itemId: null }] }] }))).pages[0].marks[0].itemId, null);
  const { itemId, ...omitted } = mark;
  assert.equal(parseReply(text(good({ pages: [{ ...good().pages[0], marks: [omitted] }] }))).pages[0].marks[0].itemId, null);
});

test('C-85 意見只留 box、itemId、label、comment、input', () => {
  const [kept] = parseReply(text(good({ pages: [{ ...good().pages[0], marks: [{ ...mark, extra: 'x', n: 9 }] }] }))).pages[0].marks;
  assert.deepEqual(Object.keys(kept).sort(), ['box', 'comment', 'input', 'itemId', 'label']);
});

test('C-85 讀不到回覆檔 → 拒絕', async () => {
  await assert.rejects(readReply('/nonexistent/redpen-reply.json'), /讀不到回覆檔/);
});

test('C-85 回覆超過 5MB 就停（邊讀邊算）', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redpen-reply-'));
  try {
    const file = path.join(dir, 'big.json');
    writeFileSync(file, Buffer.alloc(REPLY_LIMIT + 1, 0x20));
    await assert.rejects(readReply(file), /回覆超過 5MB/);
    writeFileSync(file, Buffer.alloc(REPLY_LIMIT, 0x20));
    assert.equal((await readReply(file)).length, REPLY_LIMIT, '剛好 5MB 可以讀');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C-85 錯誤訊息不引用回覆的內容', () => {
  const secret = '祕密內容ABC';
  try { parseReply(text(good({ count: secret }))); } catch (error) {
    assert.doesNotMatch(error.message, /祕密內容/);
  }
  try { parseReply(text(good({ pages: [{ ...good().pages[0], sha256: secret }] }))); } catch (error) {
    assert.doesNotMatch(error.message, /祕密內容/);
  }
});

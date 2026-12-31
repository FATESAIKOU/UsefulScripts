// 手機回覆（redpen.json）：讀取與外形檢查。錯誤訊息不引用回覆的內容，只說第幾張。
import { createReadStream } from 'node:fs';

export const REPLY_LIMIT = 5 * 1024 * 1024;
const fail = message => { throw new Error(message); };
const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isPositiveInt = x => Number.isSafeInteger(x) && x > 0;

// 邊讀邊算：超過上限就停，不整份讀完才檢查。spec 是檔案路徑或 '-'（標準輸入）。
export async function readReply(spec) {
  const stream = spec === '-' ? process.stdin : createReadStream(spec);
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > REPLY_LIMIT) { stream.destroy(); fail('回覆超過 5MB'); }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error.message === '回覆超過 5MB') throw error;
    fail(spec === '-' ? '讀不到標準輸入的回覆' : '讀不到回覆檔');
  }
  return Buffer.concat(chunks);
}

// 回 {cancelled:true}（不看其他欄位），或 {count, pages:[{i, sha256, width, height, marks}]}。
// marks 只留 box、itemId（省略補 null）、label、comment、input；意見的細節規則交給呼叫端的 validateMarks。
export function parseReply(buffer) {
  let reply;
  try { reply = JSON.parse(buffer.toString('utf8')); } catch { fail('回覆不是 JSON'); }
  if (!isObject(reply)) fail('回覆外形不對：最外層要是物件');
  if (reply.v !== 1) fail('回覆的 v 不是 1');
  if ('cancelled' in reply && typeof reply.cancelled !== 'boolean') fail('回覆的 cancelled 不是布林');
  if (reply.cancelled === true) return { cancelled: true };
  if (!isPositiveInt(reply.count)) fail('回覆的 count 不是正整數');
  if (!Array.isArray(reply.pages) || reply.pages.length === 0) fail('回覆的 pages 不是非空陣列');
  const seen = new Set();
  const pages = reply.pages.map((page, index) => {
    if (!isObject(page)) fail(`回覆 pages 第 ${index + 1} 筆不是物件`);
    const { i } = page;
    if (!isPositiveInt(i) || i > reply.count) fail(`回覆 pages 第 ${index + 1} 筆的 i 超出 1…count`);
    if (seen.has(i)) fail(`第 ${i} 張重複`);
    seen.add(i);
    if (typeof page.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(page.sha256)) fail(`第 ${i} 張的 sha256 格式錯`);
    if (!isPositiveInt(page.width) || !isPositiveInt(page.height)) fail(`第 ${i} 張的寬或高不是正整數`);
    if (!Array.isArray(page.marks) || page.marks.length === 0) fail(`第 ${i} 張沒有意見`);
    const marks = page.marks.map(mark => {
      if (!isObject(mark)) fail(`第 ${i} 張的意見不是物件`);
      if (mark.itemId !== undefined && mark.itemId !== null) fail(`第 ${i} 張的 itemId 必須是 null 或省略`);
      return { box: mark.box, itemId: null, label: mark.label, comment: mark.comment, input: mark.input };
    });
    return { i, sha256: page.sha256, width: page.width, height: page.height, marks };
  });
  return { count: reply.count, pages };
}

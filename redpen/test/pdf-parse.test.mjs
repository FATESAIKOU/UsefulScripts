// #87 PDF 解析與頁面組裝（C-104）：純函式，不需要 poppler。fixture 是 pdftotext -bbox-layout 形狀的 XML。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBbox, placePage, decodeEntities, pngNames, pngSize } from '../lib/render/pdf.mjs';

// 一頁、一個區塊、一行、若干字。words：[{x0,y0,x1,y1,text}]，座標是 pdftotext 的（旋轉後的框）。
function bbox(page, words) {
  const box = (a, b, c, d) => `xMin="${a}" yMin="${b}" xMax="${c}" yMax="${d}"`;
  const x0 = Math.min(...words.map(w => w.x0)), y0 = Math.min(...words.map(w => w.y0));
  const x1 = Math.max(...words.map(w => w.x1)), y1 = Math.max(...words.map(w => w.y1));
  const body = words.map(w => `<word ${box(w.x0, w.y0, w.x1, w.y1)}>${w.text}</word>`).join('\n');
  return `<doc>\n<page width="${page.w}.000000" height="${page.h}.000000">\n<flow>\n<block ${box(x0, y0, x1, y1)}>\n<line ${box(x0, y0, x1, y1)}>\n${body}\n</line>\n</block>\n</flow>\n</page>\n</doc>`;
}
const png = (w, h) => ({ width: w, height: h });

test('C-104 旋轉頁：頁 300×200、PNG 400×600，字框 y 超過 200 → 座標是字框的 2 倍（不被丟掉）', () => {
  const [page] = parseBbox(bbox({ w: 300, h: 200 }, [{ x0: 10, y0: 210, x1: 60, y1: 230, text: 'Rot' }]));
  const items = placePage(page, png(400, 600));
  assert.equal(items.length, 2);
  assert.deepEqual(items[1].box, { x: 20, y: 420, w: 100, h: 40 });
  assert.equal(items[1].text, 'Rot');
});

test('C-104 近正方形旋轉頁：頁 200×201、PNG 402×400，字框靠右下 → 座標是字框的 2 倍（±0.5 px）', () => {
  const [page] = parseBbox(bbox({ w: 200, h: 201 }, [{ x0: 150, y0: 170, x1: 190, y1: 195, text: 'Sq' }]));
  const [, line] = placePage(page, png(402, 400));
  assert.ok(Math.abs(line.box.x - 300) <= 0.5 && Math.abs(line.box.y - 340) <= 0.5);
  assert.ok(Math.abs(line.box.w - 80) <= 0.5 && Math.abs(line.box.h - 50) <= 0.5);
});

test('C-104 不旋轉頁：寬高比一致時原方向，座標乘上像素比', () => {
  const [page] = parseBbox(bbox({ w: 300, h: 200 }, [{ x0: 20, y0: 100, x1: 60, y1: 120, text: 'Up' }]));
  const [, line] = placePage(page, png(600, 400));
  assert.deepEqual(line.box, { x: 40, y: 200, w: 80, h: 40 });
});

test('C-104 元素照第 8 節：區塊 b1、行 b1-l1、行的 parent 是區塊、區塊的 parent 是 null、line 是 null', () => {
  const [page] = parseBbox(bbox({ w: 300, h: 200 }, [{ x0: 10, y0: 10, x1: 50, y1: 20, text: 'A' }, { x0: 60, y0: 10, x1: 90, y1: 20, text: 'B' }]));
  const items = placePage(page, png(600, 400));
  assert.deepEqual(items.map(i => i.id), ['b1', 'b1-l1']);
  assert.equal(items[0].parent, null);
  assert.equal(items[1].parent, 'b1');
  assert.equal(items.every(i => i.line === null), true);
  assert.equal(items[1].text, 'A B');
  assert.equal(items[0].text, 'A B');
});

test('C-104 字的內文只解一次：&amp;amp; 得 &amp;（不是 &）；&amp; 與 &lt; &gt; 解成 A&B <x>', () => {
  const [page] = parseBbox(bbox({ w: 300, h: 200 }, [{ x0: 10, y0: 10, x1: 50, y1: 20, text: 'A&amp;B' }, { x0: 60, y0: 10, x1: 90, y1: 20, text: '&amp;lt;' }, { x0: 100, y0: 10, x1: 140, y1: 20, text: '&lt;x&gt;' }]));
  const [, line] = placePage(page, png(600, 400));
  assert.equal(line.text, 'A&B &lt; <x>');
  assert.equal(decodeEntities('&amp;lt;'), '&lt;');
  assert.equal(decodeEntities('&#65;&#x42;&#x1F600;'), 'AB😀');
  assert.equal(decodeEntities('&#xD800;'), '&#xD800;');
});

test('C-104 沒字的頁沒有元素；兩個方向比例都差超過 1% 的頁沒有元素', () => {
  const [blank] = parseBbox('<doc><page width="300.000000" height="200.000000"><flow></flow></page></doc>');
  assert.deepEqual(placePage(blank, png(600, 400)), []);
  // 頁 300×200（比 1.5），PNG 300×300（比 1）：直的與轉的都差超過 1%
  const [off] = parseBbox(bbox({ w: 300, h: 200 }, [{ x0: 10, y0: 10, x1: 50, y1: 20, text: 'X' }]));
  assert.deepEqual(placePage(off, png(300, 300)), []);
});

test('C-104 文字最多 501 碼點；框超出頁的夾進頁內；寬或高小於 1 的整塊丟掉', () => {
  const [long] = parseBbox(bbox({ w: 300, h: 200 }, [{ x0: 10, y0: 10, x1: 50, y1: 20, text: 'x'.repeat(600) }]));
  const [block, line] = placePage(long, png(600, 400));
  assert.equal(block.text.length, 501);
  assert.equal(line.text.length, 501);
  const [edgePage] = parseBbox(bbox({ w: 300, h: 200 }, [{ x0: 280, y0: 190, x1: 400, y1: 300, text: 'edge' }]));
  const [, edge] = placePage(edgePage, png(600, 400));
  assert.deepEqual(edge.box, { x: 560, y: 380, w: 40, h: 20 });
  const [zeroPage] = parseBbox(bbox({ w: 300, h: 200 }, [{ x0: 10, y0: 40, x1: 10, y1: 40, text: 'zero' }]));
  assert.deepEqual(placePage(zeroPage, png(600, 400)), []);
});

test('C-104 頁數與 PNG 檔頭：pngNames 要 1～N 各一個；pngSize 讀寬高，不是 PNG 就拋錯', () => {
  const names = Array.from({ length: 10 }, (_, i) => `page-${String(i + 1).padStart(2, '0')}.png`);
  assert.equal(pngNames(names, 10).get(10), 'page-10.png');
  assert.throws(() => pngNames(['page-1.png', 'page-3.png'], 2), /頁數/);
  assert.throws(() => pngNames(['page-1.png', 'page-1.png'], 2), /重複/);
  assert.throws(() => pngNames(['page-1.png', 'other.png'], 2), /檔名/);
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(400, 16);
  header.writeUInt32BE(600, 20);
  assert.deepEqual(pngSize(header), { width: 400, height: 600 });
  assert.throws(() => pngSize(Buffer.alloc(24)), /PNG/);
});

test('C-104 行的序號整頁連續：一頁兩個區塊（第一塊兩行、第二塊一行）→ b1-l1、b1-l2、b2-l3，不隨區塊重來', () => {
  const box = (a, b, c, d) => `xMin="${a}" yMin="${b}" xMax="${c}" yMax="${d}"`;
  const word = (x, y, text) => `<word ${box(x, y, x + 20, y + 10)}>${text}</word>`;
  const html = `<doc><page width="300.000000" height="200.000000"><flow>` +
    `<block ${box(10, 10, 100, 40)}><line ${box(10, 10, 100, 20)}>${word(10, 10, 'A')}</line><line ${box(10, 25, 100, 35)}>${word(10, 25, 'B')}</line></block>` +
    `<block ${box(10, 100, 100, 120)}><line ${box(10, 100, 100, 120)}>${word(10, 100, 'C')}</line></block>` +
    `</flow></page></doc>`;
  const [page] = parseBbox(html);
  const items = placePage(page, png(600, 400));
  assert.deepEqual(items.map(i => i.id), ['b1', 'b1-l1', 'b1-l2', 'b2', 'b2-l3']);
  assert.equal(items.find(i => i.id === 'b2-l3').parent, 'b2');
});

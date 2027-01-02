// 假 io 的入口（只由 fake-server 的 /fake-io.html 載入）：畫面照常啟動，傳輸是這裡的假物件，不碰網路。
// 呼叫紀錄放在 window.__calls，測試從頁面讀。
import { mount } from '/app.js';
import { numberMarks } from '/core/core.js';
import { planShots } from '/lib/desktop-core.mjs';

// 任何 fetch 都是錯的：畫面只該經 io 拿圖、存、送
globalThis.fetch = () => { throw new Error('假 io 的頁不該呼叫 fetch'); };

const calls = [];
window.__calls = calls;
// 每次存草稿的則數與最後一則的字數（測試用）
const drafts = [];
window.__drafts = drafts;
// host 從網址來：?hidden 轉背景存一則；?typing 停打暫存（測試用，預設全關）
const query = new URLSearchParams(location.search);
const imageWidth = query.has('wide') ? 1600 : 100;
const imageHeight = query.has('long') ? (query.has('wide') ? 4800 : 400) : (query.has('wide') ? 900 : 100);
const host = { touch: query.has('touch'), commitOnHidden: query.has('hidden'), saveWhileTyping: query.has('typing') };
// ?sent：初始的意見都帶「已送出」（測試用）

const tilePngs = new Map();
async function makeTilePng(w, h) {
  const key = `${w}x${h}`;
  if (!tilePngs.has(key)) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#c8c8c8';
    ctx.fillRect(0, 0, c.width, c.height);
    if (query.has('long')) {
      ctx.fillStyle = '#555';
      ctx.font = '12px sans-serif';
      for (let y = 30; y < 400; y += 40) { ctx.fillText(`Page ${y}`, 8, y); ctx.fillRect(8, y + 5, 80, 1); }
    }
    // toBlob 會等瀏覽器空閒，機器忙時可能讓開頁逾時。
    const bytes = Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), ch => ch.charCodeAt(0));
    tilePngs.set(key, new Blob([bytes], { type: 'image/png' }));
  }
  return tilePngs.get(key);
}
const tilePng = await makeTilePng(imageWidth, imageHeight);

const doc = {
  files: [{
    name: 'a.png', kind: 'image', warnings: query.has('warn') ? ['external_blocked', 'clipped_width', 'layout_moved', 'no_text_layer', 'marks_moved'] : [], rev: 1, marks: [...Array.from({ length: Number(new URLSearchParams(location.search).get('marks') ?? 0) }, (_, i) => ({ page: 1, box: null, itemId: null, label: '整頁', comment: `既有${i + 1}`, input: 'typed', ...(query.has('sent') ? { sent: true } : {}) })), ...(query.has('tall') ? [{ id: 'p2', page: 2, box: [100, 100, 200, 80], itemId: null, label: '第二頁', comment: '第二頁的意見', input: 'typed' }] : []), ...(query.has('farmark') ? [{ id: 'far', page: 1, box: [100, 3000, 200, 100], itemId: null, label: '遠處', comment: '遠處的意見', input: 'typed' }] : [])], restored: false,
    pages: Array.from({ length: query.has('multi') ? 2 : 1 }, (_, i) => { const h = i === 1 && query.has('tall') ? imageHeight * 2 : imageHeight; return { width: imageWidth, height: h, items: [], tiles: [{ y: 0, height: h }] }; }),
  }],
};
let saved = [];

const screen = mount({
  async load() {
    return doc;
  },
  async tile(f, p, t) {
    const pg = doc.files[f]?.pages[p];
    const h = pg?.tiles?.[t]?.height ?? imageHeight;
    return pg && (pg.width !== imageWidth || h !== imageHeight) ? makeTilePng(pg.width, h) : tilePng;
  },
  async saveDraft(f, marks, baseRev) {
    saved = marks;
    calls.push({ op: 'saveDraft', f, marks: marks.length, baseRev });
    drafts.push({ marks: marks.length, len: [...(marks.at(-1)?.comment ?? '')].length, sent: Boolean(marks.at(-1)?.sent) });
    window.__ids = marks.map(m => m.id ?? null);
    if (window.__hold) await window.__hold;   // 測試用：可以按住草稿的存檔
    return { rev: baseRev + 1 };
  },
  async submit(revs, renderShot) {
    calls.push({ op: 'submit', revs });
    const page = doc.files[0].pages[0];
    const marks = numberMarks(saved.filter(m => !m.sent));
    const shots = planShots(page, marks.filter(m => m.page === 1)).map((shot, k) => ({ ...shot, page: 1, name: `f1-p1-${k + 1}.png` }));
    for (const shot of shots) {
      const blob = await renderShot(0, shot, marks);
      calls.push({ op: 'shot', name: shot.name, type: blob.type, bytes: blob.size });
    }
    return { state: 'sent' };
  },
  async cancel() {
    calls.push({ op: 'cancel' });
  },
  close() {},
  resume() {},
}, host);
// 測試用：從頁面呼叫 back、flush、dirty
window.__screen = screen;

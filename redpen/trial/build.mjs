// 組單檔試用頁：main 的圈選畫面原封不動（import map 內嵌），只有資料與傳輸是假的，不連外。
// 用法：node build.mjs <redpen 目錄> <slide.png> <輸出.html>
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [root, slide, out] = process.argv.slice(2);
const list = JSON.parse(readFileSync(path.join(root, 'ui/shared-files.json'), 'utf8')).filter(f => f.endsWith('.js'));
const names = [...list, 'lib/desktop-core.mjs'];
const b64 = s => Buffer.from(s).toString('base64');
const imports = {};
for (const f of names) {
  const src = readFileSync(path.join(root, f), 'utf8')
    .replace(/(from\s+')(\.[^']+)(')/g, (_, a, spec, c) => `${a}rp/${path.posix.join(path.posix.dirname(f), spec)}${c}`);
  imports[`rp/${f}`] = `data:text/javascript;base64,${b64(src)}`;
}
const png = readFileSync(slide);
const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
const entry = `
import { mount } from 'rp/ui/app.js';
import { numberMarks } from 'rp/core/core.js';
import { planShots } from 'rp/lib/desktop-core.mjs';
const slide = await (async () => { const b = atob('${png.toString('base64')}'); return new Blob([Uint8Array.from(b, c => c.charCodeAt(0))], { type: 'image/png' }); })();
// 第 2 頁：長文章（高是寬的 4 倍），試上下捲
const long = await new Promise(done => {
  const c = document.createElement('canvas'); c.width = 900; c.height = 3600;
  const x = c.getContext('2d'); x.fillStyle = '#fbf8f0'; x.fillRect(0, 0, 900, 3600); x.fillStyle = '#222';
  x.font = 'bold 44px sans-serif'; x.fillText('試用頁：長文章', 60, 90); x.font = '30px sans-serif';
  for (let i = 1, y = 170; y < 3560; y += 60, i++) x.fillText('第 ' + i + ' 行：這是拿來圈的假文字，沒有真的內容。', 60, y);
  c.toBlob(done, 'image/png');
});
const page = (width, height) => ({ width, height, items: [], tiles: [{ y: 0, height }] });
const doc = { files: [{ name: '試用簡報', kind: 'image', warnings: [], rev: 1, marks: [], restored: false, pages: [page(${w}, ${h}), page(900, 3600)] }] };
let saved = [];
const screen = mount({
  load: async () => doc,
  tile: async (f, p) => (p === 0 ? slide : long),
  saveDraft: async (f, marks, rev) => { saved = marks; window.__saved = marks; return { rev: rev + 1 }; },
  submit: async (revs, renderShot) => {
    const marks = numberMarks(saved.filter(m => !m.sent));
    for (const [p, pg] of doc.files[0].pages.entries()) {
      for (const shot of planShots(pg, marks.filter(m => m.page === p + 1))) await renderShot(0, { ...shot, page: p + 1 }, marks);
    }
    return { state: 'sent' };
  },
  cancel: async () => {}, close() {}, resume() {},
}, { touch: true, commitOnHidden: true, saveWhileTyping: true });
window.__screen = screen;
// 返回鍵：只在這個試用頁用 history 接；正式版由 App 外殼通知
history.pushState({ redpen: 1 }, '');
addEventListener('popstate', () => { if (screen.back()) history.pushState({ redpen: 1 }, ''); else history.back(); });
`;
let html = readFileSync(path.join(root, 'ui/index.html'), 'utf8');
const css = readFileSync(path.join(root, 'ui/style.css'), 'utf8');
const swap = (from, to) => { if (!html.includes(from)) throw new Error('index.html 找不到 ' + from); html = html.replace(from, () => to); };
swap('<title>圈選意見</title>', '<title>圈選意見（試用）</title>');
swap('  <link rel="stylesheet" href="/style.css">', `  <style>\n${css}\n  </style>\n  <script type="importmap">${JSON.stringify({ imports })}</script>`);
swap('  <script type="module" src="/desktop.js"></script>', `  <script type="module">${entry}</script>`);
writeFileSync(out, html);
console.log(out, html.length, 'bytes', `${w}x${h}`);

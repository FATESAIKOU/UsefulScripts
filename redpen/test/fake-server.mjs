import http from 'node:http';
import { deflateSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { numberMarks } from '../core/core.js';
import { planShots } from '../lib/desktop-core.mjs';

// 假圖：整張淺灰的 PNG（測試用，內容固定）
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])), 0);
  return Buffer.concat([head, data, crc]);
}
export function grayPng(width, height, gray) {
  const row = Buffer.alloc(1 + width * 3, gray);
  row[0] = 0;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2;
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const pngCache = new Map([['100x100', grayPng(100, 100, 200)]]);
function pngOf(w, h) {
  const key = `${w}x${h}`;
  if (!pngCache.has(key)) pngCache.set(key, grayPng(w, h, 200));
  return pngCache.get(key);
}
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// 測試用的停點最多等這麼久；超過就放行，讓測試自己用錯誤結束，不掛住整組
const HOLD_LIMIT = 20000;
const held = promise => Promise.race([promise, new Promise(resolve => setTimeout(resolve, HOLD_LIMIT))]);
const statusOf = { bad_request: 400, unauthorized: 401, forbidden: 403, not_found: 404, too_large: 413, internal: 500 };
const assets = {
  '/': ['../ui/index.html', 'text/html'],
  '/app.js': ['../ui/app.js', 'text/javascript'],
  '/desktop.js': ['../ui/desktop.js', 'text/javascript'],
  '/io-http.js': ['../ui/io-http.js', 'text/javascript'],
  '/style.css': ['../ui/style.css', 'text/css'],
  // 電腦版專用的模組由假 io 的頁載入；它 import '../core/core.js'，瀏覽器裡解析成 /core/core.js
  '/lib/desktop-core.mjs': ['../lib/desktop-core.mjs', 'text/javascript'],
  '/logic/state.js': ['../ui/logic/state.js', 'text/javascript'],
  '/logic/gesture.js': ['../ui/logic/gesture.js', 'text/javascript'],
  '/logic/sync.js': ['../ui/logic/sync.js', 'text/javascript'],
  '/view/deps.js': ['../ui/view/deps.js', 'text/javascript'],
  '/view/dom.js': ['../ui/view/dom.js', 'text/javascript'],
  '/view/canvas.js': ['../ui/view/canvas.js', 'text/javascript'],
  '/view/tiles.js': ['../ui/view/tiles.js', 'text/javascript'],
  '/view/editor.js': ['../ui/view/editor.js', 'text/javascript'],
  '/view/screen.js': ['../ui/view/screen.js', 'text/javascript'],
  '/view/input.js': ['../ui/view/input.js', 'text/javascript'],
  '/view/touch.js': ['../ui/view/touch.js', 'text/javascript'],
  '/view/submit.js': ['../ui/view/submit.js', 'text/javascript'],
  '/view/layout.js': ['../ui/view/layout.js', 'text/javascript'],
  '/view/drawer.js': ['../ui/view/drawer.js', 'text/javascript'],
  '/core/core.js': ['../core/core.js', 'text/javascript'],
  '/fake-io.js': ['./fake-io.js', 'text/javascript'],
};

// 假服務照 DESIGN.md 第 6 節回應；資料寫死，測試可以改 state。
export async function fakeServer({ count = 23, kind = 'image', pages = 1 } = {}) {
  const files = Array.from({ length: count }, (_, i) => ({
    name: `slide-${String(i + 1).padStart(2, '0')}.png`, kind, warnings: [], rev: 1, marks: [], restored: false,
    pages: Array.from({ length: pages }, () => ({ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] })),
  }));
  // hold：PUT 草稿停在這個 promise 上；failures：接下來幾次草稿 PUT 回 500；fail：所有寫入回這個代碼
  const state = {
    files, hold: null, failures: 0, fail: null, plan: null, shots: [], submitted: null, published: false, cancelled: false, sessionUsed: false,
    aliveConnections: 0,
    draftPuts: 0,
    failCancel: false,
    docFail: false,   // 只有 /api/doc 回 500（載入失敗的測試用）
    failSubmit: null,   // 只有 /api/submit 回這個代碼（送出時的衝突測試用）
    aliveOpen: 0,       // 目前連著的存活連線數（斷線時扣回）
    pageHold: null,
    pageFail: false,
    failOnce: null,   // 一個頁面路徑：這次請求回 500，之後照常（縮圖抓失敗的測試用）
    // 把存活連線全部斷掉（像瀏覽器回收了連線）
    dropAlive: () => { for (const s of streams) s.destroy(); },
  };
  const streams = new Set();

  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Referrer-Policy', 'no-referrer');
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    const fail = code => {
      res.statusCode = statusOf[code] ?? 409;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: code, message: code }));
    };
    const json = (code, value) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
    // 假 io 的頁：同一份畫面，只把入口換成 fake-io.js（不接電腦版的傳輸）
    if (path === '/fake-io.html') {
      const html = (await readFile(new URL('../ui/index.html', import.meta.url), 'utf8')).replace('/desktop.js', '/fake-io.js');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(html);
    }
    if (assets[path]) {
      const [file, type] = assets[path];
      res.setHeader('Content-Type', `${type}; charset=utf-8`);
      return res.end(await readFile(new URL(file, import.meta.url)));
    }
    if (path !== '/api/session' && req.headers['x-redpen-token'] !== 'test-token') return fail('unauthorized');
    if (path === '/api/alive') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.flushHeaders();
      streams.add(res);
      state.aliveConnections++;
      state.aliveOpen++;
      state.onAlive?.();
      res.on('close', () => { streams.delete(res); state.aliveOpen--; state.onAlive?.(); });
      return;
    }
    if (path === '/api/doc') return state.docFail ? fail('internal') : json(200, { files: state.files });
    if (path.startsWith('/api/page/')) {
      if (state.pageFail) { res.statusCode = 500; return res.end(); }
      if (state.failOnce === path) { state.failOnce = null; res.statusCode = 500; return res.end(); }
      if (state.pageHold) await held(state.pageHold);
      const [, , , f, p, t] = path.split('/');
      const pg = state.files[Number(f)]?.pages[Number(p)];
      const tile = pg?.tiles?.[Number(t)];
      res.setHeader('Content-Type', 'image/png');
      return res.end(pngOf(pg?.width || 100, tile?.height || 100));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    if (path.startsWith('/api/shot/')) {
      if (state.published) return fail('published');
      if (state.fail) return fail(state.fail);
      const [, , , planId, encoded] = path.split('/');
      const name = decodeURIComponent(encoded);
      if (!state.plan || state.plan.planId !== planId) return fail('stale_plan');
      if (!state.plan.shots.includes(name)) return fail('bad_request');
      state.shots.push({ name, png: raw });
      state.plan.uploaded.add(name);
      return res.writeHead(204).end();
    }
    let body;
    try { body = raw.length ? JSON.parse(raw.toString()) : {}; } catch { return fail('bad_request'); }
    if (path === '/api/session') {
      if (body.code !== 'test-code' || state.sessionUsed) return fail('forbidden');
      state.sessionUsed = true;
      return json(200, { token: 'test-token' });
    }
    const writes = ['/api/draft/', '/api/plan', '/api/submit', '/api/cancel'];
    if (writes.some(prefix => path.startsWith(prefix)) && state.published && path !== '/api/submit') return fail('published');
    if (path.startsWith('/api/draft/')) {
      if (state.hold) await held(state.hold);
      if (state.published) return fail('published');
      state.draftPuts++;
      if (state.fail) return fail(state.fail);
      if (state.failures > 0) { state.failures--; return fail('internal'); }
      const f = state.files[Number(path.split('/').pop())];
      if (!f) return fail('not_found');
      if (!Number.isInteger(body.baseRev)) return fail('bad_request');
      if (f.rev !== body.baseRev) return fail('stale_page');
      f.marks = body.marks;
      f.rev++;
      return json(200, { rev: f.rev });
    }
    if (path === '/api/plan') {
      if (state.fail) return fail(state.fail);
      if (!Array.isArray(body.revs) || body.revs.length !== state.files.length) return fail('bad_request');
      if (body.revs.some((rev, i) => rev !== state.files[i].rev)) return fail('stale_page');
      const planned = state.files.map((f, index) => {
        const marks = numberMarks(f.marks.filter(m => !m.sent));
        const shots = f.pages.flatMap((p, i) => planShots(p, marks.filter(m => m.page === i + 1))
          .map((shot, k) => ({ ...shot, page: i + 1, name: `f${index + 1}-p${i + 1}-${k + 1}.png` })));
        return { marks, shots };
      });
      state.plan = { planId: 'test', files: planned, shots: planned.flatMap(f => f.shots.map(s => s.name)), uploaded: new Set() };
      return json(200, { planId: 'test', files: planned });
    }
    if (path === '/api/submit') {
      if (state.failSubmit) return fail(state.failSubmit);
      if (state.published && body.planId === 'test') return res.writeHead(204).end();
      if (state.fail) return fail(state.fail);
      if (!state.plan || body.planId !== state.plan.planId) return fail('stale_plan');
      if (state.plan.shots.some(name => !state.plan.uploaded.has(name))) return fail('missing_shot');
      state.submitted = state.plan.files;
      state.published = true;
      return res.writeHead(204).end();
    }
    if (path === '/api/cancel') {
      if (state.failCancel) return fail('internal');
      if (state.published) return fail('published');
      state.cancelled = true;
      return res.writeHead(204).end();
    }
    fail('not_found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}/#c=test-code`,
    close: () => new Promise(resolve => {
      for (const s of streams) s.destroy();
      server.closeAllConnections();
      server.close(() => resolve());
      setTimeout(resolve, 5000).unref();
    }),
  };
}

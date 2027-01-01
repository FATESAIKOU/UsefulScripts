import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { escapeControls } from './safe.mjs';

const assets = {
  '/': ['../ui/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['../ui/app.js', 'text/javascript; charset=utf-8'],
  '/desktop.js': ['../ui/desktop.js', 'text/javascript; charset=utf-8'],
  '/io-http.js': ['../ui/io-http.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['../ui/style.css', 'text/css; charset=utf-8'],
  '/logic/state.js': ['../ui/logic/state.js', 'text/javascript; charset=utf-8'],
  '/logic/gesture.js': ['../ui/logic/gesture.js', 'text/javascript; charset=utf-8'],
  '/logic/sync.js': ['../ui/logic/sync.js', 'text/javascript; charset=utf-8'],
  '/view/deps.js': ['../ui/view/deps.js', 'text/javascript; charset=utf-8'],
  '/view/dom.js': ['../ui/view/dom.js', 'text/javascript; charset=utf-8'],
  '/view/canvas.js': ['../ui/view/canvas.js', 'text/javascript; charset=utf-8'],
  '/view/tiles.js': ['../ui/view/tiles.js', 'text/javascript; charset=utf-8'],
  '/view/editor.js': ['../ui/view/editor.js', 'text/javascript; charset=utf-8'],
  '/view/screen.js': ['../ui/view/screen.js', 'text/javascript; charset=utf-8'],
  '/view/input.js': ['../ui/view/input.js', 'text/javascript; charset=utf-8'],
  '/view/touch.js': ['../ui/view/touch.js', 'text/javascript; charset=utf-8'],
  '/view/submit.js': ['../ui/view/submit.js', 'text/javascript; charset=utf-8'],
  '/view/layout.js': ['../ui/view/layout.js', 'text/javascript; charset=utf-8'],
  '/view/drawer.js': ['../ui/view/drawer.js', 'text/javascript; charset=utf-8'],
  '/core/core.js': ['../core/core.js', 'text/javascript; charset=utf-8'],
};
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const statusCodes = { 400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 413: 'too_large', 500: 'internal' };
const actions = [['/api/draft', '存草稿'], ['/api/plan', '準備送出'], ['/api/shot', '上傳截圖'], ['/api/submit', '送出'], ['/api/cancel', '取消'], ['/api/doc', '讀取']];
const actionOf = url => actions.find(([prefix]) => (url || '').startsWith(prefix))?.[1] ?? '處理';
const reasons = {
  output_changed: '輸出資料夾不見了或已被換掉，結果沒有寫入；請重跑一次',
  ENOSPC: '磁碟已滿，寫不進去；清出空間後再送出',
  EACCES: '沒有寫入輸出資料夾的權限',
  EPERM: '沒有寫入輸出資料夾的權限',
};
// 草稿在狀態資料夾，不是輸出資料夾；寫草稿失敗不能說成輸出資料夾。where 是實際的狀態資料夾路徑。
const draftReasons = where => ({
  ENOSPC: '磁碟已滿，草稿存不進去；清出空間後再存',
  EACCES: `沒有寫入草稿的權限（草稿放在 ${where}）`,
  EPERM: `沒有寫入草稿的權限（草稿放在 ${where}）`,
});
const reasonOf = (error, action, where) => (action === '存草稿' ? draftReasons(where) : reasons)[error.code] ?? '內部錯誤，請重跑一次';
const JSON_LIMIT = 5 * 1024 * 1024;
const SHOT_LIMIT = 20 * 1024 * 1024;
const secret = () => randomBytes(32).toString('base64url');
function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
async function body(req, limit = Infinity) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw Object.assign(new Error('本體太大'), { status: 413, code: 'too_large' });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** 只聽本機；路由與身分在這裡，業務邏輯在傳進來的回呼。 */
export async function createServer(callbacks, { graceMs = 30000, draftDir } = {}) {
  const where = draftDir ? escapeControls(draftDir) : '狀態資料夾';
  // 存草稿失敗的原因：同一個原因只印一次，存成功後再印（否則每次重試都洗一行）。
  let draftFailure = null;
  let code = secret();
  let token;
  let everAlive = false;
  let alive = 0;
  let timer;
  let closing = false;
  const streams = new Set();
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const host = `127.0.0.1:${server.address().port}`;
    const respond = (status, value) => {
      res.statusCode = status;
      if (status === 413) res.setHeader('Connection', 'close');
      if (value === undefined && status >= 400) {
        value = { error: statusCodes[status] || 'internal', message: status === 500 ? 'Internal error' : statusCodes[status] };
      }
      if (value === undefined) return res.end();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(value));
    };
    try {
      if (req.headers.host !== host) return respond(403);
      const url = new URL(req.url, `http://${host}`);
      if (req.method !== 'GET' && req.headers.origin !== `http://${host}`) return respond(403);
      if (req.method === 'GET' && assets[url.pathname]) {
        const [file, type] = assets[url.pathname];
        try {
          const data = await readFile(new URL(file, import.meta.url));
          res.setHeader('Content-Type', type);
          return res.end(data);
        } catch (error) {
          if (error.code === 'ENOENT') return respond(404);
          throw error;
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/session') {
        const input = parseJsonObject(await body(req, JSON_LIMIT));
        if (!input || typeof input.code !== 'string') return respond(400);
        if (!code || !equal(input.code, code)) return respond(403);
        code = null;
        token = secret();
        return respond(200, { token });
      }
      if (!url.pathname.startsWith('/api/')) return respond(404);
      if (!equal(req.headers['x-redpen-token'], token)) return respond(401);
      if (req.method === 'GET' && url.pathname === '/api/alive') {
        everAlive = true;
        alive++;
        clearTimeout(timer);
        streams.add(res);
        res.writeHead(200, { 'Content-Type': 'text/plain', Connection: 'keep-alive' });
        res.flushHeaders();
        res.on('close', () => {
          streams.delete(res);
          alive--;
          if (!closing && everAlive && alive === 0) timer = setTimeout(() => callbacks.onDisconnect?.(), graceMs);
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/doc') return respond(200, callbacks.doc());
      const page = /^\/api\/page\/(\d+)\/(\d+)\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && page) {
        const result = callbacks.page(...page.slice(1).map(Number));
        if (!result) return respond(404);
        res.setHeader('Content-Type', result.type);
        return res.end(result.data);
      }
      const draft = /^\/api\/draft\/(\d+)$/.exec(url.pathname);
      if (req.method === 'PUT' && draft) {
        const saved = callbacks.draft(Number(draft[1]), await body(req));
        draftFailure = null;
        return respond(200, saved);
      }
      if (req.method === 'POST' && url.pathname === '/api/plan') return respond(200, callbacks.plan(await body(req, JSON_LIMIT)));
      const shot = /^\/api\/shot\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'PUT' && shot) {
        callbacks.shot(shot[1], shot[2], await body(req, SHOT_LIMIT));
        return respond(204);
      }
      if (req.method === 'POST' && url.pathname === '/api/submit') {
        await callbacks.submit(await body(req, JSON_LIMIT));
        return respond(204);
      }
      if (req.method === 'POST' && url.pathname === '/api/cancel') {
        callbacks.cancel(await body(req, JSON_LIMIT));
        return respond(204);
      }
      return respond(404);
    } catch (error) {
      const status = error.status || 500;
      if (status === 500) {
        // 印動作與原因（不印堆疊）；畫面只看到看得懂的一句。
        const action = actionOf(req.url);
        const reason = reasonOf(error, action, where);
        if (action !== '存草稿' || draftFailure !== reason) {
          console.error(`redpen: ${action}失敗：${reason}（${escapeControls(error.message)}）`);
          if (action === '存草稿') draftFailure = reason;
        }
        return respond(500, { error: 'internal', message: reason });
      }
      return respond(status, { error: error.code || statusCodes[status] || 'bad_request', message: error.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}/#c=${code}`;
  return {
    url,
    close: async () => {
      closing = true;
      clearTimeout(timer);
      for (const stream of streams) stream.destroy();
      const closed = new Promise(resolve => server.close(() => resolve()));
      // 送出的 204 要先到畫面；預先開好沒送請求的連線等不到 server.close，這裡強制收掉。
      const force = setTimeout(() => server.closeAllConnections(), 500);
      await closed;
      clearTimeout(force);
    },
  };
}

// 只有 session 要在這裡解析；其他 JSON 路由由回呼解析，好讓「發布後不驗本體」。
function parseJsonObject(buffer) {
  try {
    const value = JSON.parse(buffer.toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

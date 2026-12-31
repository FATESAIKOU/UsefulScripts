import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const assets = {
  '/': ['../ui/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['../ui/app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['../ui/style.css', 'text/css; charset=utf-8'],
  '/core.js': ['../core/core.js', 'text/javascript; charset=utf-8'],
};
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const secret = () => randomBytes(32).toString('base64url');
function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
async function body(req, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Serve the UI and delegate API operations to callbacks. */
export async function createServer(callbacks, { graceMs = 30000 } = {}) {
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
      if (value === undefined && status >= 400) value = { error: ({ 400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 413: 'too_large', 500: 'internal' })[status] || 'internal', message: http.STATUS_CODES[status] || 'Error' };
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
        const input = JSON.parse((await body(req, 5 * 1024 * 1024)).toString());
        if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.code !== 'string') return respond(400);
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
      if (req.method === 'GET' && url.pathname === '/api/doc') return respond(200, await callbacks.doc());
      const page = /^\/api\/page\/(\d+)\/(\d+)\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && page) {
        const result = await callbacks.page(...page.slice(1).map(Number));
        if (!result) return respond(404);
        res.setHeader('Content-Type', result.type || 'image/png');
        return res.end(result.data);
      }
      const draft = /^\/api\/draft\/(\d+)$/.exec(url.pathname);
      const shot = /^\/api\/shot\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'PUT' && shot) {
        await callbacks.shot(shot[1], shot[2], await body(req, 20 * 1024 * 1024));
        return respond(204);
      }
      if ((req.method === 'PUT' && draft) || (req.method === 'POST' && ['/api/plan', '/api/submit', '/api/cancel'].includes(url.pathname))) {
        const input = JSON.parse((await body(req, 5 * 1024 * 1024)).toString());
        if (draft) return respond(200, await callbacks.draft(Number(draft[1]), input));
        if (url.pathname === '/api/plan') return respond(200, await callbacks.plan(input));
        if (url.pathname === '/api/submit') { await callbacks.submit(input); return respond(204); }
        await callbacks.cancel(input);
        return respond(204);
      }
      return respond(404);
    } catch (error) {
      if (error instanceof SyntaxError) return respond(400, { error: 'bad_request', message: 'Invalid JSON' });
      const status = error.status || 500;
      const code = status === 500 ? 'internal' : status === 413 ? 'too_large' : error.code || 'bad_request';
      return respond(status, { error: code, message: status === 500 ? 'Internal error' : error.message });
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
      everAlive = false;
      closing = true;
      clearTimeout(timer);
      for (const stream of streams) stream.destroy();
      const force = setTimeout(() => server.closeAllConnections(), 500);
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      clearTimeout(force);
    },
  };
}

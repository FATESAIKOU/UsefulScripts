import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

// 網頁與文字檔的拍圖（DESIGN 第 8、11 節）。隔離靠三層：啟動旗標（chrome.mjs）、請求攔截（這裡）、
// 對話框與彈窗一律拒。主文件與素材都從假來源供應；其他一律擋下並記 external_blocked。
export const ORIGIN = 'http://redpen.invalid';
export const WIDTH = 1280;
export const SCALE = 2;
// 整份 HTML 以 base64 放進一則 CDP 訊息，單則超過約 75 MiB 會斷線（實測 74 可、76 不行），所以上限 70 MiB。
// 主檔、文字檔產生的網頁、PPTX 轉出的網頁、網頁用到的素材共用這一個（C-159～C-161）。
export const MAX_HTML = 70 * 1024 * 1024;
const TILE_PX = 8000;             // 每塊 4000 CSS px（頁面圖像素）
const MAX_TILES = 100;
const MOVED_CSS = 2;              // 拍圖前後元素框移動超過這個數就警告
const NAME_MAX = 501;             // 元素文字最多 501 碼點（C-93）
const ASSET_TYPES = {
  '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};
// 逾時分段計（C-113）：拍第一塊之前、每一塊拍圖、拍完重量位置，各自都是這個上限；不設整檔總時限。
export const segmentMs = () => Number(process.env.REDPEN_RENDER_TIMEOUT_MS || 30000);
const TIMEOUT_MESSAGE = '拍圖逾時（超過 30 秒）';

// stop（素材超限）先到也照樣清計時器；不然超限後計時器還掛著，行程會多等 30 秒。
export const withTimeout = (promise, ms, stop = new Promise(() => {})) => {
  let timer;
  promise.catch(() => {});   // 逾時後才失敗的操作，不另外報未處理的錯誤
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(TIMEOUT_MESSAGE)), ms); });
  return Promise.race([promise, deadline, stop]).finally(() => clearTimeout(timer));
};

// 路徑逐段解碼一次（壞的 % 回 null）。主文件的名字不受隱藏檔規則限制，所以解碼與素材規則分開。
export function decodeParts(pathname) {
  try {
    return pathname.split('/').slice(1).map(part => decodeURIComponent(part));
  } catch {
    return null;
  }
}
// 素材的規則（C-28）：含 / \ NUL、空段、以 . 開頭的都拒。
export function assetParts(parts) {
  if (!parts) return null;
  for (const part of parts) {
    if (part === '' || part.includes('/') || part.includes('\\') || part.includes('\0') || part.startsWith('.')) return null;
  }
  return parts;
}

// 素材：同資料夾（含子資料夾）、realpath 仍在主檔資料夾底下、是一般檔、副檔名在白名單。
// 超過上限：先看大小再讀，不進記憶體，回 { tooLarge: 相對路徑 }（C-161：整個檔失敗）。
export async function readAsset(folder, parts) {
  const root = await realpath(folder);
  const target = await realpath(path.join(root, ...parts)).catch(() => null);
  if (!target || !target.startsWith(root + path.sep)) return null;
  const info = await stat(target);
  if (!info.isFile()) return null;
  const type = ASSET_TYPES[path.extname(target).toLowerCase()];
  if (!type) return null;
  if (info.size > MAX_HTML) return { tooLarge: parts.join('/') };
  return { bytes: await readFile(target), type };
}

// 文件裡的元素（只列最上層文件、看得到且有大小的）。id 用 CSS 選擇器（標籤名也要跳脫）；text 最多 501 碼點。
// rootSelector 只收它的後代（PPTX 拍一張投影片用）；預設 body，行為與原本相同。選擇器以 JSON 字串傳入。
export const COLLECT = `((mode, rootSelector = 'body') => {
  // 讀 DOM 一律走原型上的 getter 或方法：表單（HTMLFormElement）的具名控制項會蓋掉 children、tagName 這類屬性（審查 warning 4）
  const getter = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
  const kidsOf = getter(Element.prototype, 'children');
  const tagOf = getter(Element.prototype, 'tagName');
  const idOf = getter(Element.prototype, 'id');
  const parentOf = getter(Node.prototype, 'parentElement');
  const textOf = getter(Node.prototype, 'textContent');
  const rectOf = Element.prototype.getBoundingClientRect;
  const qsa = Document.prototype.querySelectorAll;   // 只給 document 用
  const qsaEl = Element.prototype.querySelectorAll;
  const one = Element.prototype.querySelector;
  const cap = s => { const t = (s ?? '').trim(); return t === '' ? null : [...t].slice(0, ${NAME_MAX}).join(''); };
  const box = el => { const r = rectOf.call(el); const x = r.left + scrollX, y = r.top + scrollY;
    return { x: Math.floor(x * 2), y: Math.floor(y * 2), w: Math.ceil((x + r.width) * 2) - Math.floor(x * 2), h: Math.ceil((y + r.height) * 2) - Math.floor(y * 2) }; };
  if (mode === 'text') {
    const els = [...qsa.call(document, '.line')];
    globalThis.__redpenEls = els;
    return els.map(el => ({ id: 'L' + el.dataset.line, box: box(el), parent: null, text: cap(textOf.call(one.call(el, '.t'))), line: Number(el.dataset.line) }));
  }
  // 同一個父節點的兄弟序號只算一次（每個子元素都重算就是兄弟數的平方，審查 warning 3）
  const nth = new Map();
  const counted = new Set();
  const nthOf = el => {
    const p = parentOf.call(el);
    if (!counted.has(p)) {
      counted.add(p);
      const seen = new Map();
      for (const c of kidsOf.call(p)) {
        const t = tagOf.call(c);
        const k = (seen.get(t) ?? 0) + 1;
        seen.set(t, k);
        nth.set(c, k);
      }
    }
    return nth.get(el);
  };
  const selector = el => {
    const id = idOf.call(el);
    if (id && qsa.call(document, '#' + CSS.escape(id)).length === 1) return '#' + CSS.escape(id);
    const parts = []; let node = el;
    while (node && node !== document.body) {
      parts.unshift(CSS.escape(tagOf.call(node).toLowerCase()) + ':nth-of-type(' + nthOf(node) + ')');
      node = parentOf.call(node);
    }
    return 'body > ' + parts.join(' > ');
  };
  const visible = el => { const r = rectOf.call(el); const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const root = Document.prototype.querySelector.call(document, rootSelector);
  const els = [...qsaEl.call(root, '*')].filter(visible);
  const ids = new Map(els.map(el => [el, selector(el)]));
  globalThis.__redpenEls = els;
  return els.map(el => {
    let parent = parentOf.call(el), up = null;
    while (parent && parent !== document.documentElement) { if (ids.has(parent)) { up = ids.get(parent); break; } parent = parentOf.call(parent); }
    return { id: ids.get(el), box: box(el), parent: up, text: cap(textOf.call(el)), line: null };
  });
})`;

// 量測的結果要合理，不合就報錯（不默默輸出空結果）
function checkSize(size) {
  if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.height <= 0) {
    throw new Error('拍圖時量不到頁面的高度');
  }
  return size;
}
// 框是 {x,y,w,h}（DESIGN 第 7 節 Box），不多不少，數字要有限
const BOX_KEYS = ['h', 'w', 'x', 'y'];
function isBox(b) {
  return b !== null && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).sort().join() === BOX_KEYS.join()
    && BOX_KEYS.every(k => Number.isFinite(b[k]));
}
export function checkItems(items) {
  if (!Array.isArray(items)) throw new Error('拍圖時量不到元素');
  for (const item of items) {
    const ok = typeof item.id === 'string' && isBox(item.box)
      && (item.text === null || (typeof item.text === 'string' && [...item.text].length <= NAME_MAX));
    if (!ok) throw new Error('拍圖時元素的資料不合規則');
  }
  return items;
}

// 開一個隔離分頁（DESIGN 第 8、11 節）：建分頁、請求攔截、對話框與彈窗一律拒、量測用獨立 JS 世界。
// main = {name, bytes, type}：主文件只供應一次（C-115）；folder 是素材資料夾（沒有就給 null）。
// 呼叫端要 close()；load() 之前不能 evaluate()。
export async function openPage(browser, { main, folder }) {
  const warnings = new Set();
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => browser.send(method, params, sessionId);
  let worldId;   // 量測用的獨立 JS 世界（頁面的腳本碰不到，審查5）
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, contextId: worldId });
    if (result.exceptionDetails) throw new Error('拍圖時頁面出錯');
    return result.result.value;
  };
  const waitFor = (method, sid = sessionId) => new Promise(resolve => {
    const off = browser.on(event => { if (event.sessionId === sid && event.method === method) { off(); resolve(event.params); } });
  });
  // 對外（不同來源）的請求擋下並警告；同來源但沒有的（例如 favicon）回 404，不算對外。
  const block = requestId => { warnings.add('external_blocked'); return browser.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId); };
  const missing = requestId => browser.send('Fetch.fulfillRequest', { requestId, responseCode: 404, responseHeaders: [{ name: 'Content-Type', value: 'text/plain' }], body: '' }, sessionId);
  // 導向與 iframe 的文件（不是主文件）：回 204，瀏覽器不換頁，目前的文件保留。
  const keep = requestId => browser.send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: [], body: '' }, sessionId);
  const fulfill = (requestId, bytes, type) => browser.send('Fetch.fulfillRequest', {
    requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Cache-Control', value: 'no-store' }],
    body: bytes.toString('base64'),
  }, sessionId);
  // 主文件只供應一次（C-115）：之後任何文件請求（含指向自己的重新整理、location.reload()）都回 204，目前的文件保留。
  let mainServed = false;
  // 素材超過上限：整個檔失敗（C-161）。拍圖的每一段都和它競速，不等 30 秒逾時。
  let rejectTooLarge;
  const tooLarge = new Promise((_, reject) => { rejectTooLarge = reject; });
  tooLarge.catch(() => {});
  const off = browser.on(async event => {
    if (event.sessionId === sessionId && event.method === 'Fetch.requestPaused') {
      const { requestId, request, resourceType } = event.params;
      try {
        const url = new URL(request.url);
        if (url.protocol === 'data:' || url.protocol === 'blob:') return await browser.send('Fetch.continueRequest', { requestId }, sessionId);
        const parts = url.origin === ORIGIN ? decodeParts(url.pathname) : null;
        const isMain = parts?.length === 1 && parts[0] === main.name;
        if (resourceType === 'Document' && (!isMain || mainServed)) {
          if (url.origin !== ORIGIN) warnings.add('external_blocked');
          return await keep(requestId);
        }
        if (request.method !== 'GET') return await block(requestId);
        if (url.origin !== ORIGIN) return await block(requestId);
        if (!parts) return await missing(requestId);
        if (isMain) { mainServed = true; return await fulfill(requestId, main.bytes, main.type); }
        const safe = assetParts(parts);
        const asset = folder && safe ? await readAsset(folder, safe) : null;
        if (asset?.tooLarge) {
          rejectTooLarge(new Error(`素材太大（${asset.tooLarge}，超過 70 MiB），請改小或從網頁拿掉`));
          return await browser.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }, sessionId);
        }
        if (!asset) return await missing(requestId);
        return await fulfill(requestId, asset.bytes, asset.type);
      } catch {
        // 每個攔到的請求都要有回應：任何錯誤都不能讓它懸著（否則整頁等到逾時）
        await browser.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }, sessionId).catch(() => {});
      }
    }
    if (event.sessionId === sessionId && event.method === 'Page.javascriptDialogOpening') {
      await send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
    }
    // 彈窗（新分頁）一律關掉
    if (!event.sessionId && event.method === 'Target.targetCreated' && event.params.targetInfo.openerId === targetId) {
      await browser.send('Target.closeTarget', { targetId: event.params.targetInfo.targetId }).catch(() => {});
    }
  });
  await browser.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  await browser.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
  return {
    warnings,
    send,
    evaluate,
    tooLarge,
    // 啟用網域、視窗 1280×800×2、導向主文件、等 load、建獨立世界。
    async load() {
      await send('Page.enable');
      await send('Runtime.enable');
      await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
      await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 800, deviceScaleFactor: SCALE, mobile: false });
      const loaded = waitFor('Page.loadEventFired');
      await send('Page.navigate', { url: `${ORIGIN}/${encodeURIComponent(main.name)}` });
      await loaded;
      const { frameTree } = await send('Page.getFrameTree');
      ({ executionContextId: worldId } = await send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'redpen' }));
    },
    async close() {
      off();
      await browser.send('Target.setDiscoverTargets', { discover: false }).catch(() => {});
      await browser.send('Target.closeTarget', { targetId }).catch(() => {});
    },
  };
}

// 主文件與（文字檔）產生的版型都由這裡供應。main = {name, bytes, type}；folder 是素材資料夾（文字檔沒有）。
export async function renderPage(browser, { main, folder, mode = 'html' }) {
  const limit = segmentMs();
  const page = await openPage(browser, { main, folder });
  const { warnings, send, evaluate, tooLarge } = page;
  try {
    // 第 (1) 段：開始載入到拍第一塊之前（載入、捲一遍、字型、量高、收元素與位置）
    const first = (async () => {
      await page.load();
      await evaluate(`(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight) {
          scrollTo(0, y); await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        }
        scrollTo(0, 0);
        document.getAnimations().forEach(a => { try { a.finish(); } catch { /* 無限循環的動畫沒有結尾，照原樣拍 */ } });
        await document.fonts.ready;
      })()`);
      const size = checkSize(await evaluate('({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })'));
      if (size.width > WIDTH) warnings.add('clipped_width');
      const pageHeight = size.height * SCALE;
      const tileCount = Math.ceil(pageHeight / TILE_PX);
      if (tileCount > MAX_TILES) throw new Error(`超過 100 塊上限（這個檔有 ${tileCount} 塊）`);
      const items = checkItems(await evaluate(`${COLLECT}(${JSON.stringify(mode)})`));
      const locate = `(() => { const rectOf = Element.prototype.getBoundingClientRect; return globalThis.__redpenEls.map(el => { const r = rectOf.call(el); return [r.left + scrollX, r.top + scrollY]; }); })()`;
      const before = await evaluate(locate);
      return { pageHeight, items, before, locate };
    })();
    const { pageHeight, items, before, locate } = await withTimeout(first, limit, tooLarge);
    // 第 (2) 段：每一塊各自的拍圖都有上限
    const tiles = [];
    for (let y = 0; y < pageHeight; y += TILE_PX) {
      const h = Math.min(TILE_PX, pageHeight - y);
      // 文字檔：視窗高度設成這一塊的高、捲到這一塊、等兩個畫格再拍（比帶 captureBeyondViewport 快很多；C-114）。HTML 照舊。
      const shot = await withTimeout((async () => {
        if (mode === 'text') {
          await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: h / SCALE, deviceScaleFactor: SCALE, mobile: false });
          await evaluate(`scrollTo(0, ${y / SCALE}); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
          return send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: y / SCALE, width: WIDTH, height: h / SCALE, scale: 1 } });
        }
        return send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: y / SCALE, width: WIDTH, height: h / SCALE, scale: 1 } });
      })(), limit, tooLarge);
      tiles.push({ png: Buffer.from(shot.data, 'base64'), y, height: h });
    }
    // 第 (3) 段：拍完重量位置
    const after = await withTimeout(evaluate(locate), limit, tooLarge);
    if (before.some(([x, y], i) => Math.abs(x - after[i][0]) > MOVED_CSS || Math.abs(y - after[i][1]) > MOVED_CSS)) warnings.add('layout_moved');
    return { pages: [{ width: WIDTH * SCALE, height: pageHeight, tiles, items }], warnings: [...warnings].sort() };
  } finally {
    await page.close();
  }
}

// 純文字與 Markdown：UTF-8（BOM 去掉）；原文逐行跳脫後套固定版型，走同一條拍圖（不排版）。
export function textPage(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw Object.assign(new Error('不是 UTF-8 文字檔（請存成 UTF-8 再開）'), { code: 'not_utf8' });
  }
  // BOM 由 TextDecoder 去掉（ignoreBOM 預設為 false），這裡不用再處理
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const lines = text.split(/\r?\n/);
  const body = lines.map((line, i) => `<div class="line" data-line="${i + 1}"><span class="n">${i + 1}</span><span class="t">${esc(line)}</span></div>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font:14px/1.5 monospace}.line{display:flex}.n{flex:none;width:4em;padding-right:1em;text-align:right;color:#888}.t{flex:1;white-space:pre-wrap;word-break:break-all}</style></head><body>${body}</body></html>`;
  return { html, lines: lines.length };
}

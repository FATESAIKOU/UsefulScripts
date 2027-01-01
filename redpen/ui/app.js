import { PHRASES, hitTest, parentOf, markFromItem, markFromArea, boundsOf, numberMarks, drawShot } from '/core.js';

const $ = id => document.getElementById(id);
const canvas = $('canvas');
let ctx = canvas.getContext('2d');
const sheet = $('sheet');
canvas.width = 0;
canvas.height = 0;
const tileCanvases = [canvas];
const stage = $('stage');
const RED = '#d9351f';
const GRAY = '#888888';
const CONFLICT = {
  taken_over: '已被另一個視窗接手，請複製剛輸入的文字',
  stale_page: '另一個視窗改過這個檔，請重新整理',
  published: '已送出，這個畫面不能再改',
  stale_plan: '內容有改動，請再送一次',
};

let token = sessionStorage.getItem('redpen-token');
let files = [];
let fileIndex = 0;
let pageIndex = 0;
let editor = null;      // {target:{box,itemId,label}, index}；index 為 null 是新的一則
let drag = null;        // {start, end, x, y, previous}
let flash = null;       // 清單跳過去時閃一下的框（頁座標）
let notice = '';
let added = [];          // 這次新加的意見（⌘Z 只撤這些）
let confirming = false;  // 送出確認框開著
let sentDone = false;    // 已送出成功，畫面顯示接著圈的說明
let wholePending = '';   // 整頁意見的 Enter 按在圖還沒畫完時記下的頁（file/page）；換頁、開小框、開確認框就作廢
const COMMENT_LIMIT = 2000;
const pageKey = () => `${fileIndex}/${pageIndex}`;
const overLimit = () => [...$('comment').value.trim()].length > COMMENT_LIMIT;
let finishedText = '';
let busy = false;
let finished = false;
let alive = null;

const current = () => files[fileIndex];
const page = () => current().pages[pageIndex];
const copy = value => JSON.parse(JSON.stringify(value));
const typed = () => Boolean(editor && $('comment').value.trim());
const unsentAny = () => files.some(f => f.marks.some(m => !m.sent));
const authHeaders = (extra = {}) => (token ? { 'X-Redpen-Token': token, ...extra } : { ...extra });

function button(text, action, className) {
  const el = document.createElement('button');
  el.textContent = text;
  el.onclick = action;
  if (className) el.className = className;
  return el;
}

async function request(path, { method = 'GET', json, body, type } = {}) {
  const headers = authHeaders();
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  if (type) headers['Content-Type'] = type;
  const response = await fetch(path, { method, headers, body });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw Object.assign(new Error(detail.message || `HTTP ${response.status}`), { code: detail.error || 'internal' });
  }
  return response.status === 204 ? null : response.json();
}

// ---- 存檔 ----

function statusText() {
  if (finished) return finishedText;
  if (busy) return '送出中';
  const blocked = files.find(f => f.conflict);
  if (blocked) return CONFLICT[blocked.conflict];
  if (files.some(f => f.failing)) return '沒存到，重試中';
  if (files.some(f => f.rejected)) return '有意見沒存進去（伺服器不接受），請改對後再存';
  if (notice) return notice;
  if (overLimit()) return `小框裡的字超過 ${COMMENT_LIMIT} 字（目前 ${[...$('comment').value.trim()].length} 字），請縮短；字沒有被動過`;
  if (typed()) return '小框裡的字還沒存：按 Enter 成一則';
  if (files.some(f => f.savedVersion !== f.version)) return '儲存中';
  return '已存';
}

function refresh() {
  $('status').textContent = statusText();
  $('done').hidden = !sentDone;
  $('send').disabled = busy || finished || !(unsentAny() || typed());
  $('resend').hidden = !current().marks.some(m => m.sent);
  for (const control of document.querySelectorAll('button:not(#send)')) control.disabled = busy || finished;
}

function save(f) {
  if (f.saving) return f.saving;
  if (f.conflict || finished) return null;
  f.saving = (async () => {
    while (f.savedVersion !== f.version && !f.conflict) {
      const version = f.version;
      try {
        const result = await request(`/api/draft/${f.index}`, { method: 'PUT', json: { baseRev: f.rev, marks: copy(f.marks) } });
        f.rev = result.rev;
        f.savedVersion = version;
        f.failing = false;
        f.rejected = false;
        notice = '';
        clearTimeout(f.retry);
        f.retry = null;
      } catch (error) {
        if (CONFLICT[error.code]) f.conflict = error.code;
        else if (error.code === 'bad_request') f.rejected = true;   // 不是網路問題，重送也不會過
        else {
          f.failing = true;
          f.retry = setTimeout(() => { f.retry = null; save(f); }, 1500);
        }
        break;
      }
      refresh();
    }
  })().finally(() => { f.saving = null; refresh(); });
  return f.saving;
}

function dirty(f) {
  f.version++;
  f.rejected = false;
  save(f);
  refresh();
}

// 送出前把這個檔存到最新版；存不到就重試，三次都不行就停下來
async function settle(f) {
  for (let attempt = 1; f.savedVersion !== f.version; attempt++) {
    if (f.conflict) throw Object.assign(new Error(CONFLICT[f.conflict]), { code: f.conflict });
    if (attempt > 3) throw new Error('意見沒存好，請稍後再送');
    clearTimeout(f.retry);
    f.retry = null;
    await save(f);
  }
}

// ---- 圖片 ----
// 畫面的解碼圖只留保留範圍內的塊（DESIGN 第 8 節）。放掉只走 releaseTile：close、移出快取（含載入中）；畫布點陣設 0×0 在 drawTiles 裡做。
const bitmaps = new Map();   // key（file/page/tile）→ ImageBitmap，只有保留範圍內的
const loading = new Map();   // key → 載入中的 promise
let keep = new Set();        // 目前保留範圍的 key
let layoutKey = '';          // 目前排版的是哪一頁（file/page）
let scale = 1;               // 顯示縮放 s（只用 CSS）
let frameReq = 0;
const tileKey = (f, p, t) => `${f}/${p}/${t}`;

function releaseTile(key) {
  bitmaps.get(key)?.close();
  bitmaps.delete(key);
  loading.delete(key);
}

function tileImage(f, p, t) {
  const key = tileKey(f, p, t);
  if (!loading.has(key)) {
    const pending = fetch(`/api/page/${key}`, { headers: authHeaders() })
      .then(response => {
        if (!response.ok) throw new Error('圖片載入失敗');
        return response.blob();
      })
      .then(blob => createImageBitmap(blob))
      .then(bitmap => {
        // 載完時已不在保留範圍（或已換頁）：直接 close，不進快取
        // 一般頁（單塊）換頁後才載完的圖留在快取裡（上限由 trimCache 管）；其他不在範圍的直接 close
        if (!keep.has(key) && !singleTileKey(key)) {
          bitmap.close();
          loading.delete(key);
          return null;
        }
        // 同一把 key 已經有圖（換頁前的載入還沒結束）：關掉新的，沿用快取裡的，不留兩份
        if (bitmaps.has(key)) {
          bitmap.close();
          return bitmaps.get(key);
        }
        bitmaps.set(key, bitmap);
        return bitmap;
      });
    pending.catch(() => loading.delete(key));
    loading.set(key, pending);
  }
  return loading.get(key);
}

// 一般頁（單塊）的解碼圖換頁後保留，合計超過上限就放最久沒看的；目前頁的不放
const CACHE_PX = 64e6;
const singleTileKey = key => {
  const [f, p] = key.split('/');
  return files[f].pages[p].tiles.length === 1;
};
function trimCache() {
  let total = 0;
  for (const b of bitmaps.values()) total += b.width * b.height;
  for (const key of [...bitmaps.keys()]) {
    if (total <= CACHE_PX) break;
    if (keep.has(key)) continue;
    total -= bitmaps.get(key).width * bitmaps.get(key).height;
    releaseTile(key);
  }
}

// 縮圖與送出截圖各自解碼：不讀寫畫面的快取，用完即 close
async function decodeTile(f, p, t) {
  const response = await fetch(`/api/page/${tileKey(f, p, t)}`, { headers: authHeaders() });
  if (!response.ok) throw new Error('圖片載入失敗');
  return createImageBitmap(await response.blob());
}

function drawThumb(thumb, f, p) {
  const pg = files[f].pages[p];
  const scaleDown = thumb.width / pg.width;
  const done = `${f}/${p}`;
  if (thumb.dataset.done === done || thumb.dataset.busy === done) return;
  thumb.dataset.busy = done;
  (async () => {
    const c = thumb.getContext('2d');
    for (const [t, tile] of pg.tiles.entries()) {
      const image = await decodeTile(f, p, t);
      try { c.drawImage(image, 0, tile.y * scaleDown, thumb.width, tile.height * scaleDown); } finally { image.close(); }
    }
    thumb.dataset.done = done;
  })().catch(() => {
    delete thumb.dataset.busy;   // 失敗：下次重建清單會再試
  });
}

// ---- 畫面 ----

const isLong = pg => ['html', 'text'].includes(current().kind) || pg.height > 3 * pg.width;

// 顯示縮放：長頁只按寬度縮、上下捲；一般頁整張塞進視窗（DESIGN 第 8 節）
function scaleFor(pg) {
  const wv = stage.clientWidth - 48;
  if (isLong(pg)) return Math.min(1, wv / pg.width);
  const hv = stage.clientHeight - sheet.offsetTop - 24;
  return Math.max(0.05, Math.min(1, wv / pg.width, hv / pg.height));
}

function frame([x, y, w, h], color, dashed) {
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, page().width / 500);
  ctx.setLineDash(dashed ? [8, 5] : []);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
}

// 重畫合併到下一個畫格；捲動、載入、指標移動都只排程
function scheduleDraw() {
  frameReq ||= requestAnimationFrame(() => {
    frameReq = 0;
    drawTiles();
  });
}

// 每一塊一張畫布，上下相接；每張寬＝頁寬×s、高＝該塊高×s（DESIGN 第 8 節）。第一張保留 id canvas。
let shownTiles = [];
let pendingJump = null;

// 保留範圍＝和可視部分相交的塊，前後各加一塊
function keepRange(tiles) {
  const top = stage.scrollTop - sheet.offsetTop;
  const bottom = top + stage.clientHeight;
  let hit = tiles.map((_, i) => i).filter(i => tiles[i].y * scale < bottom && (tiles[i].y + tiles[i].height) * scale > top);
  if (!hit.length) hit = [top <= 0 ? 0 : tiles.length - 1];
  return [Math.max(0, hit[0] - 1), Math.min(tiles.length - 1, hit[hit.length - 1] + 1)];
}

function drawCanvas(c, tile, image, shot, numbered) {
  const pg = page();
  if (c.width !== pg.width || c.height !== tile.height) {
    c.width = pg.width;
    c.height = tile.height;
  }
  ctx = c.getContext('2d');
  // 尺寸沒變時 width 不會清空：透明處要自己清，否則會疊出上一次畫的像素（拖框、閃爍的殘影也一樣）
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.save();
  ctx.translate(0, -tile.y);
  // 和截圖同一套畫法：分塊、紅框、編號圓點都由 core 的 drawShot 畫
  drawShot(ctx, [{ image, y: tile.y, height: tile.height }], shot, numbered);
  for (const mark of current().marks) {
    if (mark.sent && mark.page === pageIndex + 1 && mark.box) frame(mark.box, GRAY, true);
  }
  if (editor?.target.box) frame(editor.target.box, RED, true);
  if (drag?.end) {
    const b = boundsOf([drag.start, drag.end]);
    frame([b.x, b.y, b.w, b.h], RED, true);
  }
  if (flash) {
    ctx.fillStyle = '#d9351f55';
    ctx.fillRect(...flash);
  }
  ctx.restore();
  c.dataset.drawn = pageKey();
}

function drawTiles() {
  const f = current();
  const pg = page();
  if (layoutKey !== pageKey()) {
    for (const key of [...bitmaps.keys()]) if (!singleTileKey(key)) releaseTile(key);
    keep = new Set();
    layoutKey = pageKey();
  }
  const tiles = pg.tiles;
  const numbered = numberMarks(f.marks.filter(m => !m.sent));
  const ns = numbered.filter(m => m.page === pageIndex + 1).map(m => m.n);
  const shot = { y0: 0, w: pg.width, h: pg.height, scale: 1, width: pg.width, height: pg.height, ns };
  // 警告列先顯示（它的高度影響 Hv）；版面先行：只由分塊資料與 s 決定，不等圖
  renderWarnings(f.warnings || []);
  scale = scaleFor(pg);
  while (tileCanvases.length < tiles.length) tileCanvases.push(addTileCanvas());
  for (const extra of tileCanvases.splice(tiles.length)) extra.remove();
  shownTiles = tiles;
  sheet.style.width = `${pg.width * scale}px`;
  tiles.forEach((tile, i) => {
    tileCanvases[i].style.width = `${pg.width * scale}px`;
    tileCanvases[i].style.height = `${tile.height * scale}px`;
  });
  // 捲到位在保留範圍之前（畫布尺寸已定，位置不會再動）
  if (pendingJump) {
    const box = pendingJump;
    pendingJump = null;
    scrollToBox(box);
  }
  if (drag?.last) drag.end = point(drag.last);
  keep = new Set();
  const [lo, hi] = keepRange(tiles);
  for (let i = lo; i <= hi; i++) keep.add(tileKey(fileIndex, pageIndex, i));
  let ready = true;
  tiles.forEach((tile, i) => {
    const c = tileCanvases[i];
    const key = tileKey(fileIndex, pageIndex, i);
    if (!keep.has(key)) {
      releaseTile(key);
      if (c.width) {
        c.width = 0;
        c.height = 0;
      }
      delete c.dataset.drawn;
      return;
    }
    const image = bitmaps.get(key);
    if (!image) {
      ready = false;
      delete c.dataset.drawn;
      // 還沒載好：畫布點陣歸零，不留上一頁的內容（DESIGN：換頁時畫布不留上一頁的內容）
      if (c.width) {
        c.width = 0;
        c.height = 0;
      }
      tileImage(fileIndex, pageIndex, i).then(scheduleDraw, () => {
        notice = '圖片載入失敗';
        refresh();
      });
      return;
    }
    bitmaps.delete(key);   // 重新放進去，快取順序就是最近看過的
    bitmaps.set(key, image);
    drawCanvas(c, tile, image, shot, numbered);
  });
  trimCache();
  if (visibleReady() && wholePending) {
    const want = wholePending;
    wholePending = '';
    if (want === pageKey() && !editor && !confirming) queueMicrotask(openWhole);
  }
  if (ready) notice = notice === '圖片載入失敗' ? '' : notice;
  placeEditor();
}

// 畫面上的警告：目前檔有警告就列出全部（中文說明；不認得的代碼原樣顯示）
const WARNINGS = {
  external_blocked: '有對外資源被擋下，畫面可能缺東西',
  clipped_width: '頁面比 1280 寬，超出的部分沒拍到',
  layout_moved: '拍圖前後版面有移動，點到的元素可能對不準',
  no_text_layer: '有些頁沒有文字層，點不到個別文字',
  marks_moved: '有些框超出現在的頁面，已調整；放不下的改成整頁意見',
};
function renderWarnings(codes) {
  const text = codes.map(code => WARNINGS[code] ?? code).join('；');
  $('warnings').textContent = text;
  $('warnings').hidden = !text;
}

// 頁面座標（像素）→ 畫面上的位置：框所在的那一塊決定用哪張畫布
function clientBox([x, y, w, h]) {
  const pg = page();
  let i = shownTiles.findIndex(tile => y < tile.y + tile.height);
  if (i < 0) i = Math.max(0, shownTiles.length - 1);
  const r = tileCanvases[i].getBoundingClientRect();
  const k = r.width / pg.width;
  const left = r.left + x * k;
  const top = r.top + (y - shownTiles[i].y) * k;
  return { left, top, right: left + w * k, bottom: top + h * k };
}

function scrollToBox(box) {
  const b = clientBox(box);
  const sr = stage.getBoundingClientRect();
  stage.scrollTop += b.top - sr.top - stage.clientHeight / 3;
  stage.scrollLeft += b.left - sr.left - stage.clientWidth / 3;
}

function addTileCanvas() {
  const c = document.createElement('canvas');
  c.width = 0;
  c.height = 0;
  attachPointer(c);
  sheet.append(c);
  return c;
}

// 小框放在框旁邊：右、左、下、上，哪邊放得下用哪邊；都放不下就貼著視窗邊
function placeEditor() {
  if (!editor) return;
  const el = $('editor');
  const box = editor.target.box;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const clamp = (v, max) => Math.min(Math.max(v, 8), Math.max(8, max));
  if (!box) {
    el.style.left = `${clamp((innerWidth - w) / 2, innerWidth - w - 8)}px`;
    el.style.top = `${clamp((innerHeight - h) / 2, innerHeight - h - 8)}px`;
    return;
  }
  const { left, top, right, bottom } = clientBox(box);
  const spots = [[right + 12, top], [left - w - 12, top], [left, bottom + 12], [left, top - h - 12]];
  const fits = ([x, y]) => x >= 8 && y >= 8 && x + w <= innerWidth - 8 && y + h <= innerHeight - 8;
  const [x, y] = spots.find(fits) || spots[0];
  el.style.left = `${clamp(x, innerWidth - w - 8)}px`;
  el.style.top = `${clamp(y, innerHeight - h - 8)}px`;
}

function fileButton(item, i) {
  const el = button(item.name, () => navigate(i, i === fileIndex ? pageIndex : 0));
  el.className = 'doc';
  el.setAttribute('aria-current', String(i === fileIndex));
  if (item.marks.length) {
    const count = document.createElement('small');
    count.textContent = `${item.marks.length} 則意見`;
    el.append(count);
  }
  return el;
}

const thumbs = new Map();   // key（file/page）→ 縮圖 canvas（不在 DOM 裡，只在清單按鈕裡）
function pageButton(i) {
  const pg = current().pages[i];
  const el = button('', () => navigate(fileIndex, i));
  el.setAttribute('aria-current', String(i === pageIndex));
  el.setAttribute('aria-label', `第 ${i + 1} 頁`);
  // 縮圖依檔、頁留在畫面之外：render() 重建清單時拿來用，不重畫（C-124）
  const key = `${fileIndex}/${i}`;
  let thumb = thumbs.get(key);
  if (!thumb) {
    thumb = document.createElement('canvas');
    thumb.width = 96;
    thumb.height = Math.max(1, Math.round(96 * pg.height / pg.width));
    thumbs.set(key, thumb);
  }
  const label = document.createElement('span');
  label.textContent = String(i + 1);
  el.append(thumb, label);
  drawThumb(thumb, fileIndex, i);
  return el;
}

// 跨檔的頁碼：這個檔前面所有頁加上這一頁的序號（清單與確認框用）
function pagesBefore(fi = fileIndex) {
  return files.slice(0, fi).reduce((n, f) => n + f.pages.length, 0);
}

function noteRow(mark, i, number) {
  const row = document.createElement('div');
  row.className = mark.sent ? 'note sent' : 'note';
  const dot = document.createElement('i');
  dot.textContent = number ? String(number) : '—';
  const where = button(`第 ${pagesBefore() + mark.page} 頁　${mark.label}${mark.sent ? '　已送出過' : ''}`, () => jumpTo(i), 'where');
  const del = button('刪', () => {
    if (!closeEditor(true)) return;
    const f = current();
    added = added.filter(m => m !== f.marks[i]);
    f.marks.splice(i, 1);
    dirty(f);
    render();
  }, 'del');
  const say = button(mark.comment, () => {
    if (editor?.index === i) {
      if (editor.target.box) scrollToBox(editor.target.box);   // 小框已開著：有框就把框捲回可視範圍，打到一半的字不動；整頁沒有框
      return $('comment').focus();
    }
    if (!closeEditor(true)) return;
    const m = current().marks[i];
    navigate(fileIndex, m.page - 1);
    if (m.box) pendingJump = m.box;   // 捲到框，小框開在框旁（畫好之後才捲，同清單的跳轉）
    openEditor(m, i, m.comment);
  }, 'say');
  row.append(dot, where, del, say);
  if (mark.sent) {
    row.append(button('再送', () => {
      delete mark.sent;
      dirty(current());
      render();
    }));
  }
  return row;
}

function render() {
  const f = current();
  $('title').textContent = f.name;
  // 多檔時顯示全部頁裡的第幾頁（例 3 / 23），單檔照舊
  const pagesBefore = files.slice(0, fileIndex).reduce((n, x) => n + x.pages.length, 0);
  const allPages = files.reduce((n, x) => n + x.pages.length, 0);
  $('page-number').textContent = files.length > 1
    ? `${pagesBefore + pageIndex + 1} / ${allPages}`
    : `${pageIndex + 1} / ${f.pages.length}`;
  $('restored').hidden = !f.restored;
  $('files').replaceChildren(...files.map(fileButton));
  $('files').children[fileIndex].scrollIntoView({ block: 'nearest' });
  // 只有一頁的檔不建頁籤縮圖（不另外抓圖，DESIGN C-124）
  $('pages').replaceChildren(...(f.pages.length > 1 ? f.pages.map((_, i) => pageButton(i)) : []));
  $('pages').hidden = f.pages.length < 2;
  const numbers = new Map();
  f.marks.forEach((mark, i) => { if (!mark.sent) numbers.set(i, numbers.size + 1); });
  $('list').replaceChildren(...f.marks.map((mark, i) => noteRow(mark, i, numbers.get(i))));
  refresh();
  scheduleDraw();
}

// ---- 小框 ----

function openEditor(target, index = null, text = '') {
  wholePending = '';
  if (busy || finished) return;
  editor = { target: { box: target.box, itemId: target.itemId, label: target.label }, index };
  $('target').textContent = target.label;
  const item = page().items.find(x => x.id === target.itemId);
  $('parent').hidden = !(item && parentOf(page(), item));
  $('comment').value = text;
  $('editor').hidden = false;
  placeEditor();
  render();
  $('comment').focus();
}

// 收起小框時先離開焦點：不然隱藏中的輸入框還拿著焦點，快速按的鍵會被它吃掉
function closeBox() {
  editor = null;
  $('comment').blur();
  $('editor').hidden = true;
  $('comment').value = '';
  // value 清空不會清掉復原歷史：移出再插回，下一個小框的 ⌘Z 就碰不到這一框的字
  const box = $('comment'), after = box.nextSibling, parent = box.parentNode;
  box.remove();
  parent.insertBefore(box, after);
}

// 回傳 false 表示小框還留著（字超過上限），呼叫端不要換頁、不要刪東西
function closeEditor(commit = false) {
  if (!editor) return true;
  if (commit && typed()) {
    if (overLimit()) return false;
    saveEditor($('comment').value, 'typed');
    return true;
  }
  closeBox();
  render();
  return true;
}

function saveEditor(text, input) {
  const comment = text.trim();
  if (!comment || !editor || [...comment].length > COMMENT_LIMIT) return;
  const f = current();
  const { target, index } = editor;
  const mark = { page: pageIndex + 1, box: target.box, itemId: target.itemId, label: target.label, comment, input };
  if (index === null) {
    f.marks.push(mark);
    added.push(mark);
  } else {
    const old = f.marks[index];
    const changed = old.comment !== comment || JSON.stringify(old.box) !== JSON.stringify(mark.box);
    if (old.sent && !changed) mark.sent = true;
    f.marks[index] = mark;
    const k = added.indexOf(old);
    if (k >= 0) added[k] = mark;
  }
  closeBox();
  dirty(f);
  render();
}

function openWhole() {
  if (busy || finished) return;
  // 圖還沒畫完：記下來，畫好後補開，不默默丟掉這一下
  if (!visibleReady()) { wholePending = pageKey(); return; }
  if (!closeEditor(true)) return;
  openEditor({ box: null, itemId: null, label: '整頁' });
}

function unit() {
  return page().width / tileCanvases[0].getBoundingClientRect().width;
}

// 指標位置 → 頁面座標（哪一塊的畫布，就用那一塊的位置換算）
function point(e) {
  const pg = page();
  let i = shownTiles.findIndex((tile, j) => e.clientY < tileCanvases[j].getBoundingClientRect().bottom);
  if (i < 0) i = shownTiles.length - 1;
  const r = tileCanvases[i].getBoundingClientRect();
  const tile = shownTiles[i];
  const x = (e.clientX - r.left) * pg.width / r.width;
  const y = tile.y + (e.clientY - r.top) * tile.height / r.height;
  return [Math.min(Math.max(x, 0), pg.width), Math.min(Math.max(y, 0), pg.height)];
}

// ---- 導覽 ----

function navigate(f, p) {
  wholePending = '';
  if (!closeEditor(true)) return;
  const moved = f !== fileIndex || p !== pageIndex;
  fileIndex = f;
  pageIndex = p;
  if (moved) {
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
  }
  render();
}

function step(n) {
  let f = fileIndex;
  let p = pageIndex + n;
  if (p >= files[f].pages.length) {
    if (f === files.length - 1) return;
    f += 1;
    p = 0;
  } else if (p < 0) {
    if (f === 0) return;
    f -= 1;
    p = files[f].pages.length - 1;
  }
  navigate(f, p);
}

function jumpTo(i) {
  const mark = current().marks[i];
  if (!closeEditor(true)) return;
  navigate(fileIndex, mark.page - 1);
  if (!mark.box) return;
  flash = mark.box;
  pendingJump = mark.box;   // 畫完之後才捲（跨頁時畫布還沒建好）
  scheduleDraw();
  setTimeout(() => { flash = null; scheduleDraw(); }, 700);
}

// 撤銷只限這次新加、還在這個檔裡的意見（送過或接回的不動）
function undo() {
  const f = current();
  for (let k = added.length - 1; k >= 0; k--) {
    const index = f.marks.indexOf(added[k]);
    if (index < 0) continue;
    f.marks.splice(index, 1);
    added.splice(k, 1);
    dirty(f);
    render();
    return;
  }
}

// ---- 送出 ----

async function upload(planId, fi, shot, marks) {
  const out = document.createElement('canvas');
  out.width = shot.width;
  out.height = shot.height;
  const ctx = out.getContext('2d');
  const pg = files[fi].pages[shot.page - 1];
  for (const [t, tile] of pg.tiles.entries()) {
    if (!(tile.y < shot.y0 + shot.h && tile.y + tile.height > shot.y0)) continue;
    const image = await decodeTile(fi, shot.page - 1, t);
    try { drawShot(ctx, [{ image, y: tile.y, height: tile.height }], shot, []); } finally { image.close(); }
  }
  drawShot(ctx, [], shot, marks);
  const blob = await new Promise(resolve => out.toBlob(resolve, 'image/png'));
  await request(`/api/shot/${encodeURIComponent(planId)}/${encodeURIComponent(shot.name)}`, { method: 'PUT', body: blob, type: 'image/png' });
}

// 第 a～b 張還沒有意見：最後一個有意見的頁（含送過的）之後的頁，頁碼用跨檔流水號
function restText() {
  const before = [];
  let total = 0;
  for (const f of files) { before.push(total); total += f.pages.length; }
  let last = -1;
  files.forEach((f, fi) => f.marks.forEach(m => { last = Math.max(last, before[fi] + m.page - 1); }));
  const rest = total - 1 - last;
  if (rest <= 0) return '';
  const first = last + 2;
  return first === total ? `第 ${total} 張還沒有意見` : `第 ${first}～${total} 張還沒有意見`;
}

// 確認框開著時背景設為 inert：Tab 走不到後面的畫面
function setBackgroundInert(on) {
  for (const el of document.querySelectorAll('body > *:not(#confirm)')) el.inert = on;
}

function requestSubmit() {
  wholePending = '';
  if (busy || finished || confirming || !closeEditor(true)) return;
  if (!unsentAny()) return;
  const count = files.reduce((n, f) => n + f.marks.filter(m => !m.sent).length, 0);
  const rest = restText();
  $('confirm-text').textContent = `送出 ${count} 則意見？`;
  $('confirm-rest').textContent = rest;
  $('confirm-rest').hidden = !rest;
  confirming = true;
  setBackgroundInert(true);
  $('confirm').hidden = false;
  $('confirm-back').focus();
}

function closeConfirm() {
  confirming = false;
  setBackgroundInert(false);
  $('confirm').hidden = true;
  $('send').focus();
  refresh();
}

async function submit() {
  if (busy || finished || !closeEditor(true)) return;
  if (!unsentAny()) return;
  notice = '';
  busy = true;
  refresh();
  try {
    for (const f of files) await settle(f);
    const plan = await request('/api/plan', { method: 'POST', json: { revs: files.map(f => f.rev) } });
    for (const [fi, planned] of plan.files.entries()) {
      for (const shot of planned.shots) await upload(plan.planId, fi, shot, planned.marks);
    }
    await request('/api/submit', { method: 'POST', json: { planId: plan.planId } });
    for (const f of files) for (const mark of f.marks) mark.sent = true;
    finished = true;
    sentDone = true;
    finishedText = '已送出，可以關掉';
  } catch (error) {
    notice = CONFLICT[error.code] || `沒送出：${error.message}`;
  } finally {
    busy = false;
    render();
  }
}

function connectAlive() {
  if (alive || !token) return;
  const controller = new AbortController();
  alive = controller;
  (async () => {
    try {
      const response = await fetch('/api/alive', { headers: authHeaders(), signal: controller.signal });
      const reader = response.body.getReader();
      while (!(await reader.read()).done) { /* 只為了一直讀到斷線 */ }
    } catch {
      // 中止或斷線都走下面的重連
    }
    if (alive !== controller) return;
    alive = null;
    setTimeout(connectAlive, 1000);
  })();
}

// ---- 事件 ----

// 可視範圍的每一張畫布都已畫好（DESIGN 第 8 節）：用當下的捲動與幾何算，不存旗標。點擊閘門與整頁 Enter 共用。
function visibleReady() {
  const sr = stage.getBoundingClientRect();
  return tileCanvases.every(c => {
    const r = c.getBoundingClientRect();
    if (r.bottom <= sr.top || r.top >= sr.bottom) return true;
    return c.dataset.drawn === pageKey();
  });
}

// 指標事件綁在每一張畫布上（拖曳時用 setPointerCapture，所以要用事件的 currentTarget）
function attachPointer(c) {
  c.onpointerdown = onPointerDown;
  c.onpointermove = onPointerMove;
  c.onpointerup = onPointerUp;
  c.onpointercancel = onPointerCancel;
}
attachPointer(canvas);
function onPointerDown(e) {
  // 圖還沒畫好（或載入失敗）時不能圈，不然會圈在舊圖上
  if (busy || finished || e.button !== 0 || !visibleReady()) return;
  const previous = editor?.target;
  if (!closeEditor(true)) return;
  drag = { start: point(e), x: e.clientX, y: e.clientY, previous, last: e };   // last：最後一次的指標（捲動時用它重算終點）
  e.currentTarget.setPointerCapture(e.pointerId);
}
function onPointerMove(e) {
  if (!drag) return;
  drag.last = e;
  drag.end = point(e);
  scheduleDraw();
}
function onPointerUp(e) {
  if (!drag) return;
  const d = drag;
  drag = null;
  const end = point(e);
  if (Math.hypot(end[0] - d.start[0], end[1] - d.start[1]) * scale > 5) {
    openEditor(markFromArea(page(), boundsOf([d.start, end])));
    return;
  }
  let item = hitTest(page(), ...d.start);
  // 再點同一個元素就往外擴一層
  if (item && d.previous?.itemId === item.id) item = parentOf(page(), item) || item;
  openEditor(markFromItem(page(), item, ...d.start, unit()));
}
function onPointerCancel() {
  drag = null;
  scheduleDraw();
}


$('parent').onclick = () => {
  const item = page().items.find(x => x.id === editor.target.itemId);
  const parent = item && parentOf(page(), item);
  if (!parent) return;
  openEditor(markFromItem(page(), parent, 0, 0, unit()), editor.index, $('comment').value);
};
$('close').onclick = () => closeEditor(false);
$('whole').onclick = openWhole;
$('previous').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('resend').onclick = () => {
  for (const m of current().marks) delete m.sent;
  dirty(current());
  render();
};
$('send').onclick = requestSubmit;
$('confirm-back').onclick = closeConfirm;
// 點到遮罩不搶焦點：焦點留在確認框裡（連按兩下時第二下不會把焦點丟到背景）
$('confirm').addEventListener('mousedown', e => { if (e.target === e.currentTarget) e.preventDefault(); });
$('confirm-send').onclick = () => { closeConfirm(); submit(); };
$('cancel').onclick = async () => {
  try {
    await request('/api/cancel', { method: 'POST', json: {} });
    finished = true;
    finishedText = '已取消，可以關掉';
    render();
  } catch (error) {
    notice = `沒取消成功：${error.message}`;
    refresh();
  }
};
$('phrases').replaceChildren(...PHRASES.map((phrase, i) => button(`${i + 1} ${phrase}`, () => {
  if (!typed()) return saveEditor(phrase, 'phrase');
  // 已經打了字：接在後面，不換掉。用 execCommand 才進得了復原歷史；不支援時退回直接改 value
  const box = $('comment');
  box.focus();
  box.setSelectionRange(box.value.trimEnd().length, box.value.length);
  if (!document.execCommand('insertText', false, `，${phrase}`)) box.value = `${box.value.trimEnd()}，${phrase}`;
  refresh();
})));

$('comment').oninput = refresh;
$('comment').onkeydown = e => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && e.repeat && !e.shiftKey) { e.preventDefault(); return; }
  const cmd = e.metaKey || e.ctrlKey;
  if (e.key === 'Enter' && cmd) {
    e.preventDefault();
  } else if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    saveEditor(e.target.value, 'typed');
  } else if (!e.target.value && /^[1-6]$/.test(e.key) && !cmd) {
    e.preventDefault();
    saveEditor(PHRASES[Number(e.key) - 1], 'phrase');
  }
};

addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229 || busy || finished) return;
  // 按住 Enter 的重複鍵不算新的一下（不然關掉確認框後會開出整頁意見）
  if (e.key === 'Enter' && e.repeat && !(e.shiftKey && e.target === $('comment'))) { e.preventDefault(); return; }
  // 確認框開著：只認 Esc（＝再看看），其他鍵不作用；按鈕的 Enter 由瀏覽器處理（預設焦點在「再看看」）
  if (confirming) {
    if (e.key === 'Escape') { e.preventDefault(); closeConfirm(); }
    return;
  }
  const typing = e.target.matches('textarea, input');
  const cmd = e.metaKey || e.ctrlKey;
  if (e.key === 'Escape' && editor) {
    e.preventDefault();
    closeEditor(false);
  } else if (cmd && editor && e.key.toLowerCase() === 'z') {
    // 小框開著：不攔，交給輸入框的原生復原／重做（只動打的字）
    $('comment').focus();
  } else if (cmd && !e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    undo();
  } else if (typing || cmd) {
    // 送出沒有快捷鍵；其他 ⌘ 組合也不作用
    return;
  } else if (e.key === 'ArrowRight' || (e.key === 'ArrowDown' && ['pdf', 'pptx'].includes(current().kind))) {
    e.preventDefault();
    step(1);
  } else if (e.key === 'ArrowLeft' || (e.key === 'ArrowUp' && ['pdf', 'pptx'].includes(current().kind))) {
    e.preventDefault();
    step(-1);
  } else if (e.key === 'Enter' && !e.target.matches('button')) {
    e.preventDefault();
    openWhole();
  }
});

// 不送了或已送出之後，離開頁面不再提醒
addEventListener('beforeunload', e => {
  if (finished) return;
  if (files.some(f => f.savedVersion !== f.version) || (editor && $('comment').value.trim())) {
    e.preventDefault();
    e.returnValue = '';
  }
});
addEventListener('pagehide', () => { alive?.abort(); alive = null; });
addEventListener('pageshow', e => { if (e.persisted) connectAlive(); });
addEventListener('resize', () => scheduleDraw());
stage.addEventListener('scroll', scheduleDraw);

// 接回的意見裡有送出過的：停在最後一個有意見的頁的下一頁（已是最後一頁就停在它）；否則第一頁
function startPosition() {
  if (!files.some(f => f.marks.some(m => m.sent))) return { fileIndex: 0, pageIndex: 0 };
  const flat = files.flatMap((f, fi) => f.pages.map((_, pi) => ({ fi, pi })));
  let last = 0;
  flat.forEach((pos, g) => {
    if (files[pos.fi].marks.some(m => m.page === pos.pi + 1)) last = g;
  });
  const next = flat[Math.min(last + 1, flat.length - 1)];
  return { fileIndex: next.fi, pageIndex: next.pi };
}

async function start() {
  try {
    const code = new URLSearchParams(location.hash.slice(1)).get('c');
    if (code) {
      const session = await request('/api/session', { method: 'POST', json: { code } });
      token = session.token;
      sessionStorage.setItem('redpen-token', token);
      history.replaceState(null, '', location.pathname);
    }
    const doc = await request('/api/doc');
    files = doc.files.map((f, index) => ({
      ...f, index, version: 0, savedVersion: 0, saving: null, retry: null, failing: false, conflict: null,
    }));
    connectAlive();
    ({ fileIndex, pageIndex } = startPosition());
    render();
  } catch (error) {
    notice = `打不開：${error.message}`;
    $('status').textContent = notice;
  }
}

start();

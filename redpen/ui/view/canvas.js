// 畫布（view）：分塊畫圖、解碼圖的快取、畫框、座標換算。圖經 deps.io.tile 取（DESIGN 第 8 節）。
import { boundsOf, drawShot, numberMarks } from '../../core/core.js';
import { s, current, page, pageKey } from '../logic/state.js';
import { $ } from './dom.js';
import { deps } from './deps.js';
import { narrow, sidePad } from './layout.js';

const canvas = $('canvas');
let ctx = canvas.getContext('2d');
const sheet = $('sheet');
canvas.width = 0;
canvas.height = 0;
const tileCanvases = [canvas];
const stage = $('stage');
const RED = '#d9351f';
const GRAY = '#888888';
// 畫面的互動狀態：拖框、閃爍、跳轉待捲、顯示縮放。畫布讀，輸入事件寫
export const live = { drag: null, flash: null, pendingJump: null, scale: 1 };
export { sheet, stage };

// ---- 圖片 ----
// 畫面的解碼圖只留保留範圍內的塊（DESIGN 第 8 節）。放掉只走 releaseTile：close、移出快取（含載入中）；畫布點陣設 0×0 在 drawTiles 裡做。
const bitmaps = new Map();   // key（file/page/tile）→ ImageBitmap，只有保留範圍內的
const loading = new Map();   // key → 載入中的 promise
let keep = new Set();        // 目前保留範圍的 key
let layoutKey = '';          // 目前排版的是哪一頁（file/page）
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
    const pending = deps.io.tile(f, p, t)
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
  return s.files[f].pages[p].tiles.length === 1;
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
export async function decodeTile(f, p, t) {
  return createImageBitmap(await deps.io.tile(f, p, t));
}

// ---- 畫面 ----

const isLong = pg => ['html', 'text'].includes(current().kind) || pg.height > 3 * pg.width;

// 顯示縮放：長頁只按寬度縮、上下捲；一般頁整張塞進視窗（DESIGN 第 8 節）
function scaleFor(pg) {
  const wv = stage.clientWidth - 2 * sidePad();
  if (isLong(pg)) return Math.min(1, wv / pg.width);
  const hv = stage.clientHeight - sheet.offsetTop - 24;
  return Math.max(0.05, Math.min(1, wv / pg.width, hv / pg.height));
}

// 窄版：線寬與虛線照螢幕像素（和稿的 3px 框一樣）；電腦寬度照圖寬算，不變
function frame([x, y, w, h], color, dashed) {
  const k = narrow() ? 1 / live.scale : 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = narrow() ? 3 * k : Math.max(2, page().width / 500);
  ctx.setLineDash(dashed ? [8 * k, 5 * k] : []);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
}

// 重畫合併到下一個畫格；捲動、載入、指標移動都只排程
export function scheduleDraw() {
  frameReq ||= requestAnimationFrame(() => {
    frameReq = 0;
    drawTiles();
  });
}

// 每一塊一張畫布，上下相接；每張寬＝頁寬×s、高＝該塊高×s（DESIGN 第 8 節）。第一張保留 id canvas。
let shownTiles = [];

// 保留範圍＝和可視部分相交的塊，前後各加一塊
function keepRange(tiles) {
  const top = stage.scrollTop - sheet.offsetTop;
  const bottom = top + stage.clientHeight;
  let hit = tiles.map((_, i) => i).filter(i => tiles[i].y * live.scale < bottom && (tiles[i].y + tiles[i].height) * live.scale > top);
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
  drawShot(ctx, [{ image, y: tile.y, height: tile.height }], shot, numbered, narrow() ? 1 / live.scale : undefined);
  for (const mark of current().marks) {
    if (mark.sent && mark.page === s.pageIndex + 1 && mark.box) frame(mark.box, GRAY, true);
  }
  if (s.editor?.target.box) frame(s.editor.target.box, RED, true);
  if (live.drag?.end) {
    const b = boundsOf([live.drag.start, live.drag.end]);
    frame([b.x, b.y, b.w, b.h], RED, true);
  }
  if (live.flash) {
    ctx.fillStyle = '#d9351f55';
    ctx.fillRect(...live.flash);
  }
  ctx.restore();
  c.dataset.drawn = pageKey();
}

export function drawTiles() {
  const f = current();
  const pg = page();
  if (layoutKey !== pageKey()) {
    for (const key of [...bitmaps.keys()]) if (!singleTileKey(key)) releaseTile(key);
    keep = new Set();
    layoutKey = pageKey();
  }
  const tiles = pg.tiles;
  const numbered = numberMarks(f.marks.filter(m => !m.sent));
  const ns = numbered.filter(m => m.page === s.pageIndex + 1).map(m => m.n);
  const shot = { y0: 0, w: pg.width, h: pg.height, scale: 1, width: pg.width, height: pg.height, ns };
  // 警告列先顯示（它的高度影響 Hv）；版面先行：只由分塊資料與 s 決定，不等圖
  renderWarnings(f.warnings || []);
  live.scale = scaleFor(pg);
  while (tileCanvases.length < tiles.length) tileCanvases.push(addTileCanvas());
  for (const extra of tileCanvases.splice(tiles.length)) extra.remove();
  shownTiles = tiles;
  sheet.style.width = `${pg.width * live.scale}px`;
  tiles.forEach((tile, i) => {
    tileCanvases[i].style.width = `${pg.width * live.scale}px`;
    tileCanvases[i].style.height = `${tile.height * live.scale}px`;
  });
  // 捲到位在保留範圍之前（畫布尺寸已定，位置不會再動）
  if (live.pendingJump) {
    const box = live.pendingJump;
    live.pendingJump = null;
    scrollToBox(box);
  }
  if (live.drag?.last) live.drag.end = point(live.drag.last);
  keep = new Set();
  const [lo, hi] = keepRange(tiles);
  for (let i = lo; i <= hi; i++) keep.add(tileKey(s.fileIndex, s.pageIndex, i));
  let ready = true;
  tiles.forEach((tile, i) => {
    const c = tileCanvases[i];
    const key = tileKey(s.fileIndex, s.pageIndex, i);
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
      tileImage(s.fileIndex, s.pageIndex, i).then(scheduleDraw, () => {
        s.notice = { code: 'tile_failed' };
        deps.refresh();
      });
      return;
    }
    bitmaps.delete(key);   // 重新放進去，快取順序就是最近看過的
    bitmaps.set(key, image);
    drawCanvas(c, tile, image, shot, numbered);
  });
  trimCache();
  // 圖自動取回（或重試成功）：清掉錯誤時同步更新畫面，不然狀態與重試鈕還停在失敗
  if (ready && s.notice?.code === 'tile_failed') {
    s.notice = null;
    deps.refresh();
  }
  deps.afterDraw();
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
export function clientBox([x, y, w, h]) {
  const pg = page();
  let i = shownTiles.findIndex(tile => y < tile.y + tile.height);
  if (i < 0) i = Math.max(0, shownTiles.length - 1);
  const r = tileCanvases[i].getBoundingClientRect();
  const k = r.width / pg.width;
  const left = r.left + x * k;
  const top = r.top + (y - shownTiles[i].y) * k;
  return { left, top, right: left + w * k, bottom: top + h * k };
}

export function scrollToBox(box) {
  const b = clientBox(box);
  const sr = stage.getBoundingClientRect();
  stage.scrollTop += b.top - sr.top - stage.clientHeight / 3;
  stage.scrollLeft += b.left - sr.left - stage.clientWidth / 3;
}

// 新的一塊畫布；指標事件由 input.js 在 sheet 上接（事件會冒泡上來）
function addTileCanvas() {
  const c = document.createElement('canvas');
  c.width = 0;
  c.height = 0;
  sheet.append(c);
  return c;
}

export const unit = () => page().width / tileCanvases[0].getBoundingClientRect().width;

// 指標位置 → 頁面座標（哪一塊的畫布，就用那一塊的位置換算）
export function point(e) {
  const pg = page();
  let i = shownTiles.findIndex((tile, j) => e.clientY < tileCanvases[j].getBoundingClientRect().bottom);
  if (i < 0) i = shownTiles.length - 1;
  const r = tileCanvases[i].getBoundingClientRect();
  const tile = shownTiles[i];
  const x = (e.clientX - r.left) * pg.width / r.width;
  const y = tile.y + (e.clientY - r.top) * tile.height / r.height;
  return [Math.min(Math.max(x, 0), pg.width), Math.min(Math.max(y, 0), pg.height)];
}

// 可視範圍的每一張畫布都已畫好（DESIGN 第 8 節）：用當下的捲動與幾何算，不存旗標。點擊閘門與整頁 Enter 共用。
export function visibleReady() {
  const sr = stage.getBoundingClientRect();
  return tileCanvases.every(c => {
    const r = c.getBoundingClientRect();
    if (r.bottom <= sr.top || r.top >= sr.bottom) return true;
    return c.dataset.drawn === pageKey();
  });
}

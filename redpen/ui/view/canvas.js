// 畫布（view）：分塊畫圖、解碼圖的快取、畫框、座標換算。圖經 deps.io.tile 取（DESIGN 第 8 節）。
import { boundsOf, drawShot, numberMarks } from '../../core/core.js';
import { s, current, page, pageKey } from '../logic/state.js';
import { $ } from './dom.js';
import { deps } from './deps.js';
import { narrow, sidePad, syncBanner } from './layout.js';
import { bitmaps, keep, setKeep, tileKey, isMismatched, pageMismatched, releaseTile, tileImage, singleTileKey, trimCache } from './tiles.js';
export { decodeTile } from './tiles.js';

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
let layoutKey = '';
let frameReq = 0;

// ---- 畫面 ----

export const isLong = pg => ['html', 'text'].includes(current().kind) || (deps.touch ? pg.height >= 3 * pg.width : pg.height > 3 * pg.width);
let openingScale = 1;
// resetScale：開啟倍率待重算（換頁、換方向，或可用高度變高）；userScaled：使用者縮放過，重算時不丟掉他的倍率
let resetScale = true, userScaled = false;
export const opening = () => openingScale;
// 換頁、換方向：開啟倍率與使用者的縮放都重設
export function resetZoom() { resetScale = true; userScaled = false; }
// 可用高度變高（鍵盤收起）：只待重算，使用者的縮放不動
export function openingPending() { resetScale = true; }
// 觸控的手動縮放：倍率真的改變才算使用者縮放；同步畫一次（一個畫格最多一次由呼叫端的畫格保證）
export function zoom(scale) {
  cancelAnimationFrame(frameReq);
  frameReq = 0;
  if (scale !== live.scale) userScaled = true;
  live.scale = scale;
  drawTiles();
}
// 螢幕像素的線寬與虛線（觸控、窄版）；電腦寬度照圖寬算
const screenPx = () => deps.touch || narrow();

// 顯示縮放：長頁只按寬度縮、上下捲；一般頁整張塞進視窗（DESIGN 第 8 節）
function scaleFor(pg) {
  const wv = stage.clientWidth - 2 * sidePad();
  if (isLong(pg)) return deps.touch ? wv / pg.width : Math.min(1, wv / pg.width);
  const hv = stage.clientHeight - (deps.touch ? 48 : sheet.offsetTop + 24);
  return Math.max(0.05, Math.min(1, wv / pg.width, hv / pg.height));
}

// 窄版：線寬與虛線照螢幕像素（和稿的 3px 框一樣）；電腦寬度照圖寬算，不變
function frame([x, y, w, h], color, dashed) {
  const k = screenPx() ? 1 / live.scale : 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = screenPx() ? 3 * k : Math.max(2, page().width / 500);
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
  drawShot(ctx, [{ image, y: tile.y, height: tile.height }], shot, numbered, screenPx() ? 1 / live.scale : undefined);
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

// 開框前要先排好本頁（--touch-top 用）：只有換了頁才排（drawTiles 會換頁並算倍率），同頁不動
export function ensureLayout() {
  if (layoutKey !== pageKey()) drawTiles();
}
// 排版與畫格。開啟倍率在換頁、或待重算且小框沒開時算（小框開著先不算，關框後算）
export function drawTiles() {
  const f = current();
  const pg = page();
  if (layoutKey !== pageKey()) {
    for (const key of [...bitmaps.keys()]) if (!singleTileKey(key)) releaseTile(key);
    setKeep(new Set());
    layoutKey = pageKey();
    resetZoom();
  }
  const tiles = pg.tiles;
  const numbered = numberMarks(f.marks.filter(m => !m.sent));
  const ns = numbered.filter(m => m.page === s.pageIndex + 1).map(m => m.n);
  const shot = { y0: 0, w: pg.width, h: pg.height, scale: 1, width: pg.width, height: pg.height, ns };
  // 警告列先顯示（它的高度影響 Hv）；版面先行：只由分塊資料與 s 決定，不等圖
  renderWarnings(f.warnings || []);
  // 開啟倍率：提示列高先量（它影響可用高）；小框開著（鍵盤在）時不算，收起後再算；使用者縮放過就保留他的倍率
  if (!deps.touch || (resetScale && !s.editor)) {
    syncBanner();
    openingScale = scaleFor(pg);
    live.scale = userScaled ? Math.max(live.scale, openingScale) : openingScale;
    resetScale = false;
  }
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
  setKeep(new Set());
  const [lo, hi] = keepRange(tiles);
  for (let i = lo; i <= hi; i++) keep.add(tileKey(s.fileIndex, s.pageIndex, i));
  let ready = true, hasLoading = false;
  tiles.forEach((tile, i) => {
    const c = tileCanvases[i];
    const key = tileKey(s.fileIndex, s.pageIndex, i);
    if (pg.unavailable || !keep.has(key)) {
      if (!pg.unavailable) releaseTile(key);
      if (c.width) { c.width = 0; c.height = 0; }
      delete c.dataset.drawn;
      return;
    }
    if (isMismatched(s.fileIndex, s.pageIndex, i)) {
      ready = false;
      delete c.dataset.drawn;
      if (c.width) { c.width = 0; c.height = 0; }
      return;
    }
    const image = bitmaps.get(key);
    if (!image) {
      ready = false; hasLoading = true;
      delete c.dataset.drawn;
      // 還沒載好：畫布點陣歸零，不留上一頁的內容（DESIGN：換頁時畫布不留上一頁的內容）
      if (c.width) { c.width = 0; c.height = 0; }
      tileImage(s.fileIndex, s.pageIndex, i).then(() => {
        if (isMismatched(s.fileIndex, s.pageIndex, i)) deps.refresh();
        scheduleDraw();
      }, () => {
        // 舊頁晚到的失敗不算：換頁後到下一次重畫前 keep 還是舊頁的，所以也要比目前頁
        if (!keep.has(key) || !key.startsWith(`${pageKey()}/`)) return;
        s.tileLoading = false;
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
  const bad = pageMismatched(s.fileIndex, s.pageIndex);
  const wantLoading = Boolean(deps.touch && !pg.unavailable && hasLoading && !bad && s.notice?.code !== 'tile_failed');
  let changed = false;
  if (s.tileLoading !== wantLoading) { s.tileLoading = wantLoading; changed = true; }
  if (ready && s.notice?.code === 'tile_failed') { s.notice = null; changed = true; }
  if (changed) deps.refresh();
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

// 觸控手動移動後夾回圖的範圍：圖比視窗小就置中；比較大就不讓它離開邊。小框開著時不夾垂直（要能上下移到框），關框後才回到自然範圍
export function keepInRange() {
  const box = sheet.getBoundingClientRect(), view = stage.getBoundingClientRect();
  if (!s.editor) {
    if (box.height <= stage.clientHeight) stage.scrollTop += box.top + box.height / 2 - (view.top + stage.clientHeight / 2);
    else if (box.top > view.top) stage.scrollTop += box.top - view.top;
    else if (box.bottom < view.top + stage.clientHeight) stage.scrollTop += box.bottom - view.top - stage.clientHeight;
  }
  if (box.width <= stage.clientWidth) stage.scrollLeft += box.left + box.width / 2 - (view.left + stage.clientWidth / 2);
  else if (box.left > view.left) stage.scrollLeft += box.left - view.left;
  else if (box.right < view.left + stage.clientWidth) stage.scrollLeft += box.right - view.left - stage.clientWidth;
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
  if (page().unavailable || pageMismatched(s.fileIndex, s.pageIndex)) return false;
  const sr = stage.getBoundingClientRect();
  return tileCanvases.every(c => {
    const r = c.getBoundingClientRect();
    if (r.bottom <= sr.top || r.top >= sr.bottom) return true;
    return c.dataset.drawn === pageKey();
  });
}

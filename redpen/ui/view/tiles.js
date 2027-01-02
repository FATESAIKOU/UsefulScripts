// 畫面的解碼圖片快取。
import { s } from '../logic/state.js';
import { deps } from './deps.js';

export const bitmaps = new Map();   // key（file/page/tile）→ ImageBitmap，只有保留範圍內的
const loading = new Map();   // key → 載入中的 promise
const mismatched = new Set(); // key → 尺寸對不上的塊（不因重畫或 releaseTile 清掉）
export let keep = new Set();        // 目前保留範圍的 key
export const tileKey = (f, p, t) => `${f}/${p}/${t}`;
export const isMismatched = (f, p, t) => mismatched.has(tileKey(f, p, t));
export function pageMismatched(f, p) {
  const prefix = `${f}/${p}/`;
  for (const k of mismatched) if (k.startsWith(prefix)) return true;
  return false;
}

export function releaseTile(key) {
  bitmaps.get(key)?.close();
  bitmaps.delete(key);
  loading.delete(key);
}

export function tileImage(f, p, t) {
  const key = tileKey(f, p, t);
  if (!loading.has(key)) {
    const pending = deps.io.tile(f, p, t)
      .then(blob => createImageBitmap(blob))
      .then(bitmap => {
        const pg = s.files[f]?.pages[p];
        const tile = pg?.tiles?.[t];
        if (tile && (bitmap.width !== pg.width || bitmap.height !== tile.height)) {
          bitmap.close();
          loading.delete(key);
          mismatched.add(key);
          return null;
        }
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
export const singleTileKey = key => {
  const [f, p] = key.split('/');
  return s.files[f].pages[p].tiles.length === 1;
};
export function trimCache() {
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

export function setKeep(keys) { keep = keys; }

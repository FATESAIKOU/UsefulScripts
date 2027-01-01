// 送出（view）：確認框、送出、不送了。送出的截圖由畫面畫（renderShot，畫法同 core）；上傳與 plan 由 io 做。
import { drawShot } from '../../core/core.js';
import { s, unsentAny, unsentCount, restRange, markAllSent, isConflict } from '../logic/state.js';
import { $ } from './dom.js';
import { deps } from './deps.js';
import { decodeTile } from './canvas.js';
import { closeEditor } from './editor.js';
import { narrow } from './layout.js';

// 確認框開著時背景設為 inert：Tab 走不到後面的畫面
function setBackgroundInert(on) {
  for (const el of document.querySelectorAll('body > *:not(#confirm)')) el.inert = on;
}

// 第 a～b 張還沒有意見（跨檔流水號）；沒有就空字串
function restWords() {
  const r = restRange();
  if (!r) return '';
  return r.first === r.total ? `第 ${r.total} 張還沒有意見` : `第 ${r.first}～${r.total} 張還沒有意見`;
}

// 開框前的焦點：關框時還原（按鈕停用或看不到時用後備，C-209）
let focusBack = null;

// 共用的確認框：kind 是 'send' 或 'cancel'（窄版的「不送了」先再問一次）；鈕的字跟著 kind
function ask(kind, text, rest = '') {
  focusBack = document.activeElement;
  $('confirm-text').textContent = text;
  $('confirm-rest').textContent = rest;
  $('confirm-rest').hidden = !rest;
  $('confirm-send').textContent = kind === 'cancel' ? '不送了' : '送出';
  s.confirming = kind;
  setBackgroundInert(true);
  $('confirm').hidden = false;
  $('confirm-back').focus();
}

export function requestSubmit() {
  s.wholePending = '';
  if (s.busy || s.finished || s.confirming || !closeEditor(true)) return;
  if (!unsentAny()) return;
  ask('send', `送出 ${unsentCount()} 則意見？`, restWords());
}

// 電腦寬度照舊直接取消；窄版先再問一次
export function requestCancel() {
  s.wholePending = '';
  if (s.busy || s.finished || s.confirming) return;
  if (!narrow()) return cancel();
  ask('cancel', '不送了？這次的意見不會送出。');
}

// 確認框的送出鈕：依開的是哪一種決定做什麼
export function confirmSend() {
  const kind = s.confirming;
  closeConfirm();
  if (kind === 'cancel') cancel();
  else submit();
}

export function closeConfirm() {
  s.confirming = '';
  setBackgroundInert(false);
  $('confirm').hidden = true;
  restoreFocus();
  deps.refresh();
}

// 還原焦點：小框開著時回輸入框（字在那裡）；否則回開框前的那顆；都用不了（看不到或停用）就給看得到的後備
function restoreFocus() {
  // body 不算：沒有焦點的時候 activeElement 是 body，還原到它等於沒還原
  const usable = el => Boolean(el) && el !== document.body && el.isConnected && !el.disabled && el.getClientRects().length > 0;
  const target = [s.editor ? $('comment') : null, focusBack, ...['send', 'cancel', 'open-notes'].map(id => $(id))].find(usable);
  focusBack = null;
  target?.focus();
}

// 送出的一張截圖：畫面自己畫（分塊的圖由 io 取，畫法同 core）
async function renderShot(fi, shot, marks) {
  const out = document.createElement('canvas');
  out.width = shot.width;
  out.height = shot.height;
  const ctx = out.getContext('2d');
  const pg = s.files[fi].pages[shot.page - 1];
  for (const [t, tile] of pg.tiles.entries()) {
    if (!(tile.y < shot.y0 + shot.h && tile.y + tile.height > shot.y0)) continue;
    const image = await decodeTile(fi, shot.page - 1, t);
    try { drawShot(ctx, [{ image, y: tile.y, height: tile.height }], shot, []); } finally { image.close(); }
  }
  drawShot(ctx, [], shot, marks);
  return new Promise(resolve => out.toBlob(resolve, 'image/png'));
}

export async function submit() {
  if (s.busy || s.finished || !closeEditor(true)) return;
  if (!unsentAny()) return;
  s.drawer = '';   // 完成後抽屜不能還開著（關不掉）
  s.notice = null;
  s.busy = true;
  deps.refresh();
  try {
    for (const f of s.files) await deps.sync.settle(f);
    await deps.io.submit(s.files.map(f => f.rev), renderShot);
    markAllSent();
    s.finished = true;
    s.sentDone = true;
    s.finishedKind = 'sent';
  } catch (error) {
    s.notice = isConflict(error.code) ? { code: error.code }
      : error.code === 'unsaved' ? { code: 'unsaved' }
        : { code: 'submit_failed', message: error.message };
  } finally {
    s.busy = false;
    deps.render();
  }
}

export async function cancel() {
  s.drawer = '';
  try {
    await deps.io.cancel();
    s.finished = true;
    s.finishedKind = 'cancelled';
    deps.render();
  } catch (error) {
    s.notice = { code: 'cancel_failed', message: error.message };
    deps.refresh();
  }
}

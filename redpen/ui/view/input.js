// 輸入（view）：指標（圈選、點元素）、鍵盤、按鈕與短語的接線。決定（能不能圈、要不要換頁）在 logic 與其他 view 檔。
import { PHRASES, parentOf, markFromItem, markFromArea, boundsOf } from '../../core/core.js';
import { s, current, page, typed, undoLast, resendAll, innermost } from '../logic/state.js';
import { narrow, availHeight } from './layout.js';
import { touch } from './touch.js';
import { toggleDrawer, closeDrawer } from './drawer.js';
import { $, button } from './dom.js';
import { deps } from './deps.js';
import { live, point, unit, visibleReady, scheduleDraw, sheet, stage, resetZoom, openingPending } from './canvas.js';
import { closeEditor, openEditor, openWhole, placeEditor, saveEditor, commentText, adjustForKeyboard, selectPoint } from './editor.js';
import { render, refresh, step, watchBand } from './screen.js';
import { requestSubmit, requestCancel, confirmSend, closeConfirm } from './submit.js';

// ---- 指標：綁在 #sheet 上，事件冒泡上來（每一塊畫布都不必各綁一次）----

function onPointerDown(e) {
  if (deps.touch && e.pointerType === 'touch') return;
  // 圖還沒畫好（或載入失敗）時不能圈，不然會圈在舊圖上
  if (e.target.tagName !== 'CANVAS' || s.busy || s.finished || e.button !== 0 || !visibleReady()) return;   // 只有畫布接指標（sheet 本身不接）
  const previous = s.editor?.target;
  if (!closeEditor(true)) return;
  live.drag = { start: point(e), x: e.clientX, y: e.clientY, previous, last: e };   // last：最後一次的指標（捲動時用它重算終點）
  e.target.setPointerCapture(e.pointerId);
}
function onPointerMove(e) {
  if (deps.touch && e.pointerType === 'touch') return;
  if (!live.drag) return;
  live.drag.last = e;
  live.drag.end = point(e);
  scheduleDraw();
}
function onPointerUp(e) {
  if (deps.touch && e.pointerType === 'touch') return;
  if (!live.drag) return;
  const d = live.drag;
  live.drag = null;
  const end = point(e);
  if (Math.hypot(end[0] - d.start[0], end[1] - d.start[1]) * live.scale > 5) {
    openEditor(markFromArea(page(), boundsOf([d.start, end])));
    return;
  }
  selectPoint(d.start, d.previous);
}
function onPointerCancel(e) {
  if (deps.touch && e.pointerType === 'touch') return;
  live.drag = null;
  scheduleDraw();
}

// ---- 復原（⌘Z）----

// 小框開著時撤銷＝取消（不存）；沒開時拿掉這次新加的最後一則
function undo() {
  if (s.editor) { closeEditor(false); return; }
  const f = current();
  if (!undoLast()) return;
  deps.sync.dirty(f);
  render();
}

// 換行鈕（手機沒有 Shift＋Enter）：游標處插一個換行，輸入框留著焦點
function newline() {
  const box = $('comment');
  box.focus();
  if (!document.execCommand('insertText', false, '\n')) {
    const a = box.selectionStart;
    box.value = `${box.value.slice(0, a)}\n${box.value.slice(box.selectionEnd)}`;
    box.setSelectionRange(a + 1, a + 1);
    deps.sync.typing(current());   // 改 value 不會觸發 input 事件
  }
  refresh();
}

// 觸控的按鈕按下時不搶焦點：輸入框不失焦、鍵盤不收起
const keepFocus = b => { b.onpointerdown = e => e.preventDefault(); b.onmousedown = e => e.preventDefault(); };

// ---- 鍵盤：小框開著時輸入框自己處理；整頁 Enter、換頁鍵、⌘Z、Esc 在這裡 ----

function onKey(e) {
  // 送出中、完成後：Esc 仍能關已開的抽屜（小框與確認框不在這裡處理，照舊）
  if (e.key === 'Escape' && (s.busy || s.finished) && innermost() === 'drawer') {
    e.preventDefault();
    closeDrawer();
    return;
  }
  if (e.isComposing || e.keyCode === 229 || s.busy || s.finished) return;
  // 按住 Enter 的重複鍵不算新的一下（不然關掉確認框後會開出整頁意見）
  if (e.key === 'Enter' && e.repeat && !(e.shiftKey && e.target === $('comment'))) { e.preventDefault(); return; }
  // 確認框開著：只認 Esc（＝再看看），其他鍵不作用；按鈕的 Enter 由瀏覽器處理（預設焦點在「再看看」）
  if (s.confirming) {
    if (e.key === 'Escape') { e.preventDefault(); closeConfirm(); }
    return;
  }
  const typing = e.target.matches('textarea, input');
  const cmd = e.metaKey || e.ctrlKey;
  const inner = innermost();
  if (e.key === 'Escape' && inner) {
    // 和 back() 同一套次序：小框 → 抽屜（確認框已在上面處理）
    e.preventDefault();
    if (inner === 'editor') closeEditor(false);
    else closeDrawer();
  } else if (cmd && s.editor && e.key.toLowerCase() === 'z') {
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
}

function onCommentKey(e) {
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
}

// ---- 按鈕與短語 ----

// 接上所有的事件。只在 mount 時呼叫一次
export function attach() {
  watchBand();
  for (const [event, type] of [['pointerdown', 'down'], ['pointermove', 'move'], ['pointerup', 'up'], ['pointercancel', 'cancel']]) {
    stage.addEventListener(event, e => { if (deps.touch && e.pointerType === 'touch') touch(e, type); });
  }
  // 畫布上的 touchend 不讓瀏覽器補發點擊，不然輸入框會被失焦
  stage.addEventListener('touchend', e => { if (deps.touch && e.target.tagName === 'CANVAS') e.preventDefault(); }, { passive: false });
  sheet.onpointerdown = onPointerDown;
  sheet.onpointermove = onPointerMove;
  sheet.onpointerup = onPointerUp;
  sheet.onpointercancel = onPointerCancel;
  addEventListener('keydown', onKey);
  let orientation = `${screen.orientation?.angle ?? ''}/${innerWidth > innerHeight}`;
  let viewportWidth = innerWidth;
  // 可用高度變高（鍵盤收起）：開啟倍率待重算，使用者的縮放不動；變矮（鍵盤出現）不算
  let viewportHeight = availHeight();
  const viewportResized = () => {
    const now = availHeight();
    if (deps.touch && now > viewportHeight) openingPending();
    viewportHeight = now;
  };
  addEventListener('resize', () => {
    const now = `${screen.orientation?.angle ?? ''}/${innerWidth > innerHeight}`;
    if (innerWidth !== viewportWidth) {
      if (deps.touch && now !== orientation) resetZoom();
      orientation = now;
      viewportWidth = innerWidth;
    }
    viewportResized();
    if (!narrow()) s.drawer = '';   // 變寬了就沒有抽屜（電腦寬度用不到）
    if (!s.files.length) return;    // 還沒載好：畫面還沒有東西可以重排
    refresh();
    scheduleDraw();
    if (deps.touch) requestAnimationFrame(adjustForKeyboard);
  });
  visualViewport?.addEventListener('resize', () => { viewportResized(); placeEditor(); if (s.files.length) { refresh(); requestAnimationFrame(adjustForKeyboard); } });
  stage.addEventListener('scroll', scheduleDraw);

  $('parent').onclick = () => {
    const item = page().items.find(x => x.id === s.editor.target.itemId);
    const parent = item && parentOf(page(), item);
    if (!parent) return;
    openEditor(markFromItem(page(), parent, 0, 0, unit()), s.editor.index, commentText(), s.editor.id);
  };
  $('close').onclick = () => closeEditor(false);
  $('whole').onclick = openWhole;
  $('previous').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  $('resend').onclick = () => {
    resendAll();
    deps.sync.dirty(current());
    render();
  };
  $('send').onclick = requestSubmit;
  $('confirm-back').onclick = closeConfirm;
  // 點到遮罩不搶焦點：焦點留在確認框裡（連按兩下時第二下不會把焦點丟到背景）
  $('confirm').addEventListener('mousedown', e => { if (e.target === e.currentTarget) e.preventDefault(); });
  $('confirm-send').onclick = confirmSend;
  $('cancel').onclick = requestCancel;
  $('undo').onclick = undo;
  $('open-notes').onclick = () => toggleDrawer('notes');
  // 圖讀不到：清掉錯誤、重畫；缺的那塊會再取一次（成功時 drawTiles 會清掉錯誤，失敗再顯示）
  $('retry').onclick = () => { s.notice = null; refresh(); scheduleDraw(); };
  $('drawer-close').onclick = closeDrawer;
  $('page-number').onclick = () => toggleDrawer('pages');
  $('nl').onclick = newline;
  $('phrases').replaceChildren(...PHRASES.map((phrase, i) => button(`${i + 1} ${phrase}`, () => {
    if (!typed(commentText())) return saveEditor(phrase, 'phrase');
    // 已經打了字：接在後面，不換掉。用 execCommand 才進得了復原歷史；不支援時退回直接改 value
    const box = $('comment');
    box.focus();
    box.setSelectionRange(box.value.trimEnd().length, box.value.length);
    // 退路改 value 不會觸發 input 事件，所以這裡自己排暫存
    if (!document.execCommand('insertText', false, `，${phrase}`)) {
      box.value = `${box.value.trimEnd()}，${phrase}`;
      deps.sync.typing(current());
    }
    refresh();
  })));
  keepFocus($('nl'));
  for (const b of $('phrases').children) keepFocus(b);
  // 有字：排暫存。空字：收計時器；送過或在途的暫存才馬上存回原清單（沒暫存過就什麼都不存）
  $('comment').oninput = () => {
    refresh();
    if (typed(commentText())) deps.sync.typing(current());
    else deps.sync.abandon(current());
  };
  $('comment').onkeydown = onCommentKey;
}

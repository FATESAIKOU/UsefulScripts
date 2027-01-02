// 小框（view）：開、收、存成一則，小框貼在框旁邊；整頁意見。決定（字數、有沒有小框）在 logic。
import { parentOf, hitTest, markFromItem } from '../../core/core.js';
import { s, current, page, pageKey, typed, overLimit, commitEditor, newId } from '../logic/state.js';
import { $ } from './dom.js';
import { deps } from './deps.js';
import { clientBox, visibleReady, stage, sheet, unit, scheduleDraw, ensureLayout } from './canvas.js';
import { narrow } from './layout.js';

let savedScroll = null;
let movedByTouch = false;
export function touchMoved() { if (s.editor) movedByTouch = true; }
export function selectPoint(at, previous) {
  let item = hitTest(page(), ...at);
  if (item && previous?.itemId === item.id) item = parentOf(page(), item) || item;
  openEditor(markFromItem(page(), item, ...at, unit()));
}
export function adjustForKeyboard() {
  if (!deps.touch || !s.editor?.target.box) return;
  const box = clientBox(s.editor.target.box);
  stage.scrollTop += box.top - stage.getBoundingClientRect().top - 16;
  scheduleDraw();
}

export const commentText = () => $('comment').value;

// 小框放在框旁邊：右、左、下、上，哪邊放得下用哪邊；都放不下就貼著視窗邊
// 窄版不量框：貼在看得到的區域底端（軟鍵盤上緣），左右交給 CSS；位置用 bottom，不蓋 left／top
export function placeEditor() {
  if (!s.editor) return;
  const el = $('editor');
  if (narrow()) {
    const vv = window.visualViewport;
    el.style.left = '';
    el.style.top = '';
    el.style.bottom = `${vv ? Math.max(0, innerHeight - vv.offsetTop - vv.height) + 8 : 8}px`;
    return;
  }
  el.style.bottom = '';
  const box = s.editor.target.box;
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

// id：新的一則在開框時就給（暫存、換大一塊、確定都用它）；換大一塊時把原來的 id 傳回來
export function openEditor(target, index = null, text = '', id = null) {
  s.wholePending = '';
  if (s.busy || s.finished) return;
  if (deps.touch && !s.editor) {
    savedScroll = { top: stage.scrollTop, left: stage.scrollLeft };   // 先記：排版可能捲到待跳的框
    ensureLayout();   // 換頁後還沒排版時先排（--touch-top 要是這一頁的位置）；同頁不動，倍率留到關框後算
    movedByTouch = false;
    stage.style.setProperty('--touch-top', `${sheet.offsetTop}px`);
    stage.classList.add('editing');
  }
  s.drawer = '';   // 一次只開一個內層：小框開的時候抽屜收起
  s.editor = { target: { box: target.box, itemId: target.itemId, label: target.label }, index, id: index === null ? (id ?? newId()) : null };
  $('target').textContent = target.label;
  const item = page().items.find(x => x.id === target.itemId);
  $('parent').hidden = !(item && parentOf(page(), item));
  $('comment').value = text;
  $('editor').hidden = false;
  placeEditor();
  deps.render();
  $('comment').focus();
  if (deps.touch) {
    deps.io.requestKeyboard?.();
    requestAnimationFrame(adjustForKeyboard);
  }
}

// 收起小框時先離開焦點：不然隱藏中的輸入框還拿著焦點，快速按的鍵會被它吃掉
export function closeBox() {
  s.editor = null;
  if (deps.touch) {
    const before = sheet.getBoundingClientRect();
    const oldTop = stage.scrollTop, oldLeft = stage.scrollLeft;
    stage.classList.remove('editing');
    const after = sheet.getBoundingClientRect();
    stage.scrollTop = movedByTouch ? oldTop + after.top - before.top : savedScroll?.top ?? oldTop;
    stage.scrollLeft = movedByTouch ? oldLeft + after.left - before.left : savedScroll?.left ?? oldLeft;
    savedScroll = null;
    scheduleDraw();
  }
  $('comment').blur();
  $('editor').hidden = true;
  $('comment').value = '';
  // value 清空不會清掉復原歷史：移出再插回，下一個小框的 ⌘Z 就碰不到這一框的字
  const box = $('comment'), after = box.nextSibling, parent = box.parentNode;
  box.remove();
  parent.insertBefore(box, after);
}

// 回傳 false 表示小框還留著（字超過上限），呼叫端不要換頁、不要刪東西
export function closeEditor(commit = false) {
  if (!s.editor) return true;
  if (commit && typed(commentText())) {
    if (overLimit(commentText())) return false;
    saveEditor(commentText(), 'typed');
    return true;
  }
  const f = current();
  closeBox();
  deps.sync.abandon(f);   // 沒確定：停打存過暫存的，把原清單再存回去
  deps.render();
  return true;
}

// 小框的字成為一則（或改舊的一則）：存進草稿，收起小框
export function saveEditor(text, input) {
  const f = current();
  if (!commitEditor(text, input)) return;
  closeBox();
  deps.sync.dirty(f);
  deps.render();
}

export function openWhole() {
  if (s.busy || s.finished) return;
  // 圖還沒畫完：記下來，畫好後補開，不默默丟掉這一下
  if (!visibleReady()) { s.wholePending = pageKey(); return; }
  if (!closeEditor(true)) return;
  openEditor({ box: null, itemId: null, label: '整頁' });
}

// 畫完一輪後：整頁意見的 Enter 若記在這一頁，補開（換了頁或已開小框就作廢）
export function flushWhole() {
  if (!(visibleReady() && s.wholePending)) return;
  const want = s.wholePending;
  s.wholePending = '';
  if (want === pageKey() && !s.editor && !s.confirming) queueMicrotask(openWhole);
}

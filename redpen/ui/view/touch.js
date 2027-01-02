// 指標由圖區接收（input.js 綁在 #stage）。移動排進畫格、每格只套用一次；按下、放手、取消當下就處理，放手開小框要在事件裡完成（輸入框才拿得到焦點）。
import { gesture, startGesture } from '../logic/gesture.js';
import { markFromArea, boundsOf } from '../../core/core.js';
import { s, page, pageKey } from '../logic/state.js';
import { live, point, visibleReady, scheduleDraw, stage, sheet, zoom, opening, keepInRange } from './canvas.js';
import { closeEditor, openEditor, selectPoint, touchMoved } from './editor.js';
import { deps } from './deps.js';
let state = startGesture(), anchor = null, previous = null, key = '', frame = 0, queue = [], panMovedPending = false;
const eventPoint = e => ({ clientX: e[0], clientY: e[1] });
const blocked = () => !s.files.length || s.busy || s.finished || s.confirming || s.drawer;

// 換頁、抽屜、忙碌等：手勢中斷；還按著的手指變成 ghost，全部離開前不起單指
export function resetTouch() {
  state = gesture(state, { type: 'reset' }, 0, 0).state;
  anchor = null;
  previous = null;
  cancelAnimationFrame(frame);
  frame = 0;
  queue = [];
  panMovedPending = false;
  live.drag = null;
  scheduleDraw();
}

export function touch(e, type) {
  if (!s.files.length) return;   // 還沒載好：沒有圖可以圈，也不畫
  const ev = { type, id: e.pointerId, x: e.clientX, y: e.clientY, onImage: e.target.tagName === 'CANVAS' };
  if (type === 'move') {
    queue.push(ev);
    frame ||= requestAnimationFrame(flush);
    return;
  }
  flush();   // 先套用排著的移動，再處理這一下
  if (type === 'down') stage.setPointerCapture(e.pointerId);
  act(step(ev));
  if (panMovedPending && state.mode === 'idle') {
    panMovedPending = false;
    s.panHintDone = true;
    deps.render();
  }
}

// 一個畫格：依序處理排著的移動；縮放只留最後一次，畫一次
function flush() {
  cancelAnimationFrame(frame);
  frame = 0;
  let last = null;
  for (const ev of queue.splice(0)) {
    const a = step(ev);
    if (a?.type === 'zoom') last = a;
    else act(a);
  }
  if (last) act(last);
}

// 交給手勢純邏輯；忙碌、抽屜、換頁等先重置
function step(ev) {
  if (blocked() || key !== pageKey()) resetTouch();
  key = pageKey();
  if (ev.type === 'down' && state.mode === 'idle') previous = s.editor?.target;
  const result = gesture(state, { ...ev, ready: !blocked() && visibleReady() }, live.scale, opening());
  state = result.state;
  return result.action;
}

function act(a) {
  if (!a) return;
  if (a.type === 'zoom') {
    if (anchor) applyZoom(a);
    return;
  }
  if (a.type === 'cancel') {
    live.drag = null;
    if (a.middle) {
      const r = sheet.getBoundingClientRect();
      anchor = [(a.middle[0] - r.left) / live.scale, (a.middle[1] - r.top) / live.scale];
    }
    scheduleDraw();
  } else if (a.type === 'drag') {
    live.drag = { start: point(eventPoint(a.start)), end: point(eventPoint(a.end)) };
    scheduleDraw();
  } else if (a.type === 'tap' || a.type === 'box') {
    const start = point(eventPoint(a.type === 'tap' ? a.at : a.start));
    const end = point(eventPoint(a.type === 'tap' ? a.at : a.end));
    live.drag = null;
    if (!closeEditor(true)) { scheduleDraw(); return; }
    if (a.type === 'box') openEditor(markFromArea(page(), boundsOf([start, end])));
    else selectPoint(end, previous);
  }
}

// 縮放：倍率改了就畫一次，讓錨點（兩指中點一開始指的那一點）留在兩指中點下；手動移動後夾回範圍
function applyZoom(a) {
  if (a.scale !== live.scale || a.to[0] !== a.from[0] || a.to[1] !== a.from[1]) {
    touchMoved();
    if (!s.panHintDone) panMovedPending = true;
  }
  zoom(a.scale);
  const r = sheet.getBoundingClientRect();
  stage.scrollLeft += r.left + anchor[0] * live.scale - a.to[0];
  stage.scrollTop += r.top + anchor[1] * live.scale - a.to[1];
  keepInRange();
}

// 指標由圖區接收；每個畫格合併縮放並保留最後一個位置。
import { gesture, startGesture } from '../logic/gesture.js';
import { markFromArea, boundsOf } from '../../core/core.js';
import { s, page, pageKey } from '../logic/state.js';
import { live, point, visibleReady, scheduleDraw, stage, sheet, zoom, opening } from './canvas.js';
import { closeEditor, openEditor, selectPoint, touchMoved } from './editor.js';
let state = startGesture(), anchor = null, previous = null, key = '', frame = 0, queue = [], painting = false, generation = 0;
const eventPoint = e => ({ clientX: e[0], clientY: e[1] });
const blocked = () => !s.files.length || s.busy || s.finished || s.confirming || s.drawer;
export function resetTouch() {
  generation++; painting = false;
  state = startGesture(); anchor = null; previous = null; queue = [];
  if (frame) cancelAnimationFrame(frame);
  frame = 0; live.drag = null; scheduleDraw();
}
export function touch(e, type) {
  if (blocked() || (key && key !== pageKey())) { resetTouch(); if (blocked()) return; }
  key = pageKey();
  if (type === 'cancel') { resetTouch(); return; }
  if (type === 'down') {
    if (!visibleReady()) return;
    stage.setPointerCapture(e.pointerId);
  }
  queue.push({ type, id: e.pointerId, x: e.clientX, y: e.clientY, onImage: e.target.tagName === 'CANVAS' });
  if (!painting) frame ||= requestAnimationFrame(flush);
}
function flush() {
  frame = 0;
  if (blocked() || key !== pageKey()) { resetTouch(); return; }
  let lastZoom = null;
  while (queue.length) {
    // 手指數變動前先完成這一畫格的縮放，下一格從畫面實際位置重新起算。
    if (lastZoom && queue[0].type !== 'move') break;
    const e = queue.shift();
    if (e.type === 'down' && state.mode === 'idle') previous = s.editor?.target;
    const result = gesture(state, e, live.scale, opening());
    state = result.state;
    const a = result.action;
    if (!a) continue;
    if (a.type === 'cancel') {
      live.drag = null;
      if (a.middle) {
        const r = sheet.getBoundingClientRect();
        anchor = [(a.middle[0] - r.left) / live.scale, (a.middle[1] - r.top) / live.scale];
      }
      scheduleDraw();
    } else if (a.type === 'zoom' && anchor) lastZoom = a;
    else if (a.type === 'drag') {
      live.drag = { start: point(eventPoint(a.start)), end: point(eventPoint(a.end)) };
      scheduleDraw();
    } else if (a.type === 'tap' || a.type === 'box') {
      const start = point(eventPoint(a.type === 'tap' ? a.at : a.start));
      const end = point(eventPoint(a.type === 'tap' ? a.at : a.end));
      live.drag = null;
      if (!closeEditor(true)) { scheduleDraw(); continue; }
      if (a.type === 'box') openEditor(markFromArea(page(), boundsOf([start, end])));
      else selectPoint(end, previous);
    }
  }
  if (lastZoom) {
    if (lastZoom.scale !== live.scale || lastZoom.to[0] !== lastZoom.from[0] || lastZoom.to[1] !== lastZoom.from[1]) touchMoved();
    painting = true;
    const token = generation;
    zoom(lastZoom.scale, applied => {
      if (token !== generation) return;
      if (!applied) { resetTouch(); return; }
      painting = false;
      const r = sheet.getBoundingClientRect();
      stage.scrollLeft += r.left + anchor[0] * live.scale - lastZoom.to[0];
      stage.scrollTop += r.top + anchor[1] * live.scale - lastZoom.to[1];
      // 手動移動限制在圖片的自然範圍，關閉小框移除額外空間時才能保留位置。
      const box = sheet.getBoundingClientRect(), view = stage.getBoundingClientRect();
      if (box.height <= stage.clientHeight) stage.scrollTop += box.top + box.height / 2 - (view.top + stage.clientHeight / 2);
      else if (box.top > view.top) stage.scrollTop += box.top - view.top;
      else if (box.bottom < view.top + stage.clientHeight) stage.scrollTop += box.bottom - view.top - stage.clientHeight;
      if (box.width <= stage.clientWidth) stage.scrollLeft += box.left + box.width / 2 - (view.left + stage.clientWidth / 2);
      else if (box.left > view.left) stage.scrollLeft += box.left - view.left;
      else if (box.right < view.left + stage.clientWidth) stage.scrollLeft += box.right - view.left - stage.clientWidth;
      if (queue.length) frame = requestAnimationFrame(flush);
    }, () => token === generation && !blocked() && key === pageKey());
    return;
  }
  if (queue.length) frame = requestAnimationFrame(flush);
}

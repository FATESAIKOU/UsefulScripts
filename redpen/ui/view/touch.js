// 觸控事件與畫面座標的接線；滑鼠仍由 input.js 處理。
import { gesture, startGesture } from '../logic/gesture.js';
import { hitTest, parentOf, markFromItem, markFromArea, boundsOf } from '../../core/core.js';
import { s, page } from '../logic/state.js';
import { live, point, unit, visibleReady, scheduleDraw, stage, sheet, zoom, opening } from './canvas.js';
import { closeEditor, openEditor } from './editor.js';
let state = startGesture();
let anchor = null;
let previous = null;
const eventPoint = e => ({ clientX: e[0], clientY: e[1] });
export function touch(e, type) {
  if (type === 'down' && (s.busy || s.finished || !visibleReady())) return;
  if (type === 'down') {
    if (state.mode === 'idle') previous = s.editor?.target;
    e.target.setPointerCapture(e.pointerId);
  }
  const result = gesture(state, { type, id: e.pointerId, x: e.clientX, y: e.clientY }, live.scale, opening());
  state = result.state;
  const a = result.action;
  if (!a) return;
  if (a.type === 'cancel') {
    live.drag = null;
    if (a.middle) {
      const rect = sheet.getBoundingClientRect();
      anchor = [(a.middle[0] - rect.left) / live.scale, (a.middle[1] - rect.top) / live.scale];
    }
    scheduleDraw();
  } else if (a.type === 'zoom' && anchor) {
    zoom(a.scale);
    const rect = sheet.getBoundingClientRect();
    stage.scrollLeft += rect.left + anchor[0] * live.scale - a.to[0];
    stage.scrollTop += rect.top + anchor[1] * live.scale - a.to[1];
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
    else {
      let item = hitTest(page(), ...end);
      if (item && previous?.itemId === item.id) item = parentOf(page(), item) || item;
      openEditor(markFromItem(page(), item, ...end, unit()));
    }
  }
}

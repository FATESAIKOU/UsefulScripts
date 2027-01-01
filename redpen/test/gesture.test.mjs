import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gesture, startGesture } from '../ui/logic/gesture.js';
const event = (type, id, x, y) => ({ type, id, x, y });
function send(s, type, id, x, y, scale = 1, opening = 1) { return gesture(s, event(type, id, x, y), scale, opening); }
test('C-240 單指以放手座標判斷 8px 的點與框', () => {
  let s = send(startGesture(), 'down', 1, 10, 10).state;
  assert.deepEqual(send(s, 'up', 1, 18, 10).action, { type: 'tap', at: [18, 10] });
  assert.deepEqual(send(s, 'up', 1, 19, 10).action, { type: 'box', start: [10, 10], end: [19, 10] });
});
test('C-241 第二指取消框，全部離開前不再圈', () => {
  let s = send(startGesture(), 'down', 1, 0, 0).state;
  let r = send(s, 'down', 2, 10, 0); assert.equal(r.action.type, 'cancel'); s = r.state;
  r = send(s, 'move', 1, 20, 0); assert.notEqual(r.action?.type, 'drag', '雙指中移動還變成框'); s = r.state;
  r = send(s, 'up', 2, 10, 0); assert.equal(r.action, null); s = r.state;
  r = send(s, 'up', 1, 0, 0); assert.equal(r.action, null); assert.equal(r.state.mode, 'idle');
});
test('C-242 雙指中點移動與倍率上下限', () => {
  let s = send(startGesture(), 'down', 1, 0, 0).state;
  s = send(s, 'down', 2, 10, 0).state;
  let a = send(s, 'move', 2, 30, 10).action;
  assert.deepEqual(a.from, [5, 0]); assert.deepEqual(a.to, [15, 5]);
  assert.ok(Math.abs(a.scale - Math.sqrt(1000) / 10) < 1e-12);
  assert.equal(send(s, 'move', 2, 1000, 0).action.scale, 8);
  assert.equal(send(s, 'move', 2, 1, 0).action.scale, 1);
});
test('C-255 手指增減後以現有位置與倍率重新起算', () => {
  let s = send(startGesture(), 'down', 1, 0, 0).state;
  s = send(s, 'down', 2, 20, 0).state;
  s = send(s, 'move', 2, 40, 0).state;
  s = send(s, 'up', 2, 40, 0, 2).state;
  let r = send(s, 'down', 3, 40, 0, 2); s = r.state;
  assert.deepEqual(r.action.middle, [20, 0]);
  r = send(s, 'move', 3, 40, 0, 2); assert.equal(r.action.scale, 2);
  s = send(r.state, 'down', 4, 60, 0, 2).state;
  r = send(s, 'up', 1, 0, 0, 2); s = r.state;
  assert.deepEqual(r.action.middle, [50, 0]);
  assert.equal(send(s, 'move', 3, 40, 0, 2).action.scale, 2);
});

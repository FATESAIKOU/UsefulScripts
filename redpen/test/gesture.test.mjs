import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gesture, startGesture } from '../ui/logic/gesture.js';
// ready：畫好、可圈；onImage：按在圖上（灰底的單指不圈）
const event = (type, id, x, y, extra = {}) => ({ type, id, x, y, ready: true, onImage: true, ...extra });
function send(s, type, id, x, y, scale = 1, opening = 1, extra) { return gesture(s, event(type, id, x, y, extra), scale, opening); }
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
test('C-257 重置或沒畫好時按下的手指，全部離開前不起單指；放手與取消從記錄移除', () => {
  // 抽屜等重置時還按著的手指：之後再按下的一指不圈，放開後才回到閒置
  let s = send(startGesture(), 'down', 1, 0, 0).state;
  s = gesture(s, { type: 'reset' }, 1, 1).state;
  let r = send(s, 'down', 2, 10, 10); assert.equal(r.action, null); s = r.state;
  r = send(s, 'up', 2, 10, 10); assert.equal(r.action, null); s = r.state;
  r = send(s, 'up', 1, 0, 0); assert.equal(r.action, null); assert.equal(r.state.mode, 'idle');
  // 沒畫好時按下：不圈，也不當成單指的起點
  s = send(startGesture(), 'down', 1, 0, 0, 1, 1, { ready: false }).state;
  assert.equal(send(s, 'up', 1, 20, 0).action, null);
  // 取消的那一指離開記錄；其餘還按著的不起單指，全部放開後才回到閒置
  s = send(startGesture(), 'down', 1, 0, 0).state;
  s = send(s, 'down', 2, 20, 0).state;
  r = send(s, 'cancel', 2, 20, 0); assert.equal(r.action, null); s = r.state;
  r = send(s, 'down', 3, 40, 0); assert.equal(r.action, null); s = r.state;
  r = send(s, 'up', 3, 40, 0); assert.equal(r.action, null); s = r.state;
  r = send(s, 'up', 1, 0, 0); assert.equal(r.action, null); assert.equal(r.state.mode, 'idle');
});

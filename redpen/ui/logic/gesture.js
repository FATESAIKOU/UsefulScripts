// 手勢只處理畫面座標；不讀畫面或計時器。
export const startGesture = () => ({ points: {}, mode: 'idle', start: null, pinch: null });
const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export function gesture(state, event, scale, opening) {
  const points = { ...state.points };
  const pos = [event.x, event.y];
  let { mode, start, pinch } = state;
  let action = null;
  if (event.type === 'down') {
    points[event.id] = pos;
    if (mode === 'idle') { mode = 'single'; start = pos; }
    else if (mode === 'single') {
      const [a, b] = Object.values(points);
      mode = 'multi';
      pinch = { middle: middle(a, b), distance: distance(a, b), scale };
      action = { type: 'cancel', middle: pinch.middle };
    }
  } else if (event.type === 'move' && points[event.id]) {
    points[event.id] = pos;
    if (mode === 'single') action = { type: 'drag', start, end: pos };
    else if (mode === 'multi' && Object.keys(points).length >= 2 && pinch) {
      const [a, b] = Object.values(points);
      action = { type: 'zoom', from: pinch.middle, to: middle(a, b), scale: Math.max(opening, Math.min(opening * 8, pinch.scale * distance(a, b) / (pinch.distance || 1))) };
    }
  } else if ((event.type === 'up' || event.type === 'cancel') && points[event.id]) {
    if (mode === 'single' && event.type === 'up') action = distance(start, pos) <= 8 ? { type: 'tap', at: pos } : { type: 'box', start, end: pos };
    else if (event.type === 'cancel') action = { type: 'cancel' };
    delete points[event.id];
    if (!Object.keys(points).length) { mode = 'idle'; start = null; pinch = null; }
  }
  return { state: { points, mode, start, pinch }, action };
}

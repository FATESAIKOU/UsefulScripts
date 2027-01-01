// 手勢只處理畫面座標；不讀畫面或計時器。
export const startGesture = () => ({ points: {}, mode: 'idle', start: null, pinch: null, eligible: false });
const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export function gesture(state, event, scale, opening) {
  const points = { ...state.points }, pos = [event.x, event.y];
  let { mode, start, pinch, eligible } = state;
  let action = null;
  if (event.type === 'cancel') return { state: startGesture(), action: { type: 'cancel' } };
  if (event.type === 'down') {
    points[event.id] = pos;
    if (mode === 'idle') { mode = 'single'; start = pos; eligible = event.onImage !== false; }
    else { mode = 'multi'; action = { type: 'cancel' }; }
  } else if (event.type === 'move' && points[event.id]) {
    points[event.id] = pos;
    if (mode === 'single' && eligible) action = { type: 'drag', start, end: pos };
    else if (mode === 'multi' && Object.keys(points).length >= 2 && pinch) {
      const [a, b] = Object.values(points);
      action = { type: 'zoom', from: pinch.middle, to: middle(a, b), scale: Math.max(opening, Math.min(opening * 8, pinch.scale * distance(a, b) / (pinch.distance || 1))) };
    }
  } else if (event.type === 'up' && points[event.id]) {
    if (mode === 'single' && eligible) action = distance(start, pos) <= 8 ? { type: 'tap', at: pos } : { type: 'box', start, end: pos };
    delete points[event.id];
    if (!Object.keys(points).length) return { state: startGesture(), action };
  }
  if (mode === 'multi' && (event.type === 'down' || event.type === 'up')) {
    const values = Object.values(points);
    pinch = values.length >= 2 ? { middle: middle(values[0], values[1]), distance: distance(values[0], values[1]), scale } : null;
    if (pinch) action = { type: 'cancel', middle: pinch.middle };
  }
  return { state: { points, mode, start, pinch, eligible }, action };
}

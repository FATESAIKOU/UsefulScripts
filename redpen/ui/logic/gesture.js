// 手勢只處理畫面座標；不讀畫面或計時器。
// points 記著所有還按著的手指。ghost：重置（抽屜、忙碌、換頁）或沒畫好時按下的，全部離開前不起單指、不圈、不縮放。
export const startGesture = () => ({ points: {}, mode: 'idle', start: null, pinch: null, eligible: false });
const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export function gesture(state, event, scale, opening) {
  const points = { ...state.points }, pos = [event.x, event.y];
  let { mode, start, pinch, eligible } = state;
  let action = null;
  if (event.type === 'reset') {
    return { state: Object.keys(points).length ? { ...startGesture(), points, mode: 'ghost' } : startGesture(), action };
  }
  if (event.type === 'down') {
    const first = !Object.keys(points).length;
    points[event.id] = pos;
    if (first) { mode = event.ready ? 'single' : 'ghost'; start = pos; eligible = Boolean(event.onImage); }
    else if (mode === 'single') mode = 'multi';
  } else if (event.type === 'move' && points[event.id]) {
    points[event.id] = pos;
    if (mode === 'single' && eligible) action = { type: 'drag', start, end: pos };
    else if (mode === 'multi' && Object.keys(points).length >= 2 && pinch) {
      const [a, b] = Object.values(points);
      action = { type: 'zoom', from: pinch.middle, to: middle(a, b), scale: Math.max(opening, Math.min(opening * 8, pinch.scale * distance(a, b) / (pinch.distance || 1))) };
    }
  } else if ((event.type === 'up' || event.type === 'cancel') && points[event.id]) {
    if (mode === 'single' && eligible) action = event.type === 'cancel' ? { type: 'cancel' } : distance(start, pos) <= 8 ? { type: 'tap', at: pos } : { type: 'box', start, end: pos };
    delete points[event.id];
    if (!Object.keys(points).length) return { state: startGesture(), action };
    // 取消的那一指離開記錄；其餘還按著的不再起手勢
    if (event.type === 'cancel') { mode = 'ghost'; pinch = null; eligible = false; }
  }
  if (mode === 'multi' && (event.type === 'down' || event.type === 'up')) {
    const values = Object.values(points);
    pinch = values.length >= 2 ? { middle: middle(values[0], values[1]), distance: distance(values[0], values[1]), scale } : null;
    if (pinch) action = { type: 'cancel', middle: pinch.middle };
  }
  return { state: { points, mode, start, pinch, eligible }, action };
}

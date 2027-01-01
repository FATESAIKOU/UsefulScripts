// 畫面的 DOM 小工具（view 專用）
export const $ = id => document.getElementById(id);

export function button(text, action, className) {
  const el = document.createElement('button');
  el.textContent = text;
  el.onclick = action;
  if (className) el.className = className;
  return el;
}

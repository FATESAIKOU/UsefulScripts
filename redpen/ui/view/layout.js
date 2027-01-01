// 版面判斷（view）：窄版、橫拿、可用高只在這裡量。NARROW 與 PHONE_LANDSCAPE 的字串和 style.css 的 media query 一樣（C-183 比對）。
import { s } from '../logic/state.js';

export const NARROW = '(max-width: 899px)';
export const PHONE_LANDSCAPE = '(max-width: 899px) and (max-height: 499px)';
export const SHORT_HEIGHT = 240;

export const narrow = () => matchMedia(NARROW).matches;

// 可用高：軟鍵盤出來時 visualViewport 變小；沒有 visualViewport 就用 innerHeight
export const availHeight = () => window.visualViewport?.height ?? innerHeight;

// 寫到 <html> 的屬性，CSS 讀屬性：short＝可用高不到 240 ；editing＝小框開著 ；drawer＝開的抽屜；
// banner＝頂列下的提示列有字（窄版才會顯示）；retry＝圖讀不到、頂列有「再試一次」
// --banner 是提示列的實際高（量出來），圖區的頂端跟著它往下，不蓋住圖
// 回傳提示列高度有沒有變（變了就要重畫圖）
export function syncLayout(banner = false, retry = false) {
  const root = document.documentElement;
  root.toggleAttribute('data-short', availHeight() < SHORT_HEIGHT);
  root.toggleAttribute('data-editing', Boolean(s.editor));
  root.toggleAttribute('data-banner', banner);
  root.toggleAttribute('data-retry', retry);
  root.dataset.drawer = s.drawer;
  document.getElementById('page-number').tabIndex = narrow() ? 0 : -1;
  const before = root.style.getPropertyValue('--banner');
  const height = document.getElementById('band').offsetHeight;
  root.style.setProperty('--banner', `${height}px`);
  return before !== `${height}px`;
}

// 版面判斷（view）：窄版、橫拿、可用高只在這裡量。NARROW 與 PHONE_LANDSCAPE 的字串和 style.css 的 media query 一樣（C-183 比對）。
import { s } from '../logic/state.js';

export const NARROW = '(max-width: 899px)';
export const PHONE_LANDSCAPE = '(max-width: 899px) and (max-height: 499px)';
export const SHORT_HEIGHT = 240;

export const narrow = () => matchMedia(NARROW).matches;

// 可用高：軟鍵盤出來時 visualViewport 變小；沒有 visualViewport 就用 innerHeight
export const availHeight = () => window.visualViewport?.height ?? innerHeight;

// 寫到 <html> 的屬性，CSS 讀屬性：short＝可用高不到 240 ；editing＝小框開著 ；drawer＝開的抽屜
export function syncLayout() {
  const root = document.documentElement;
  root.toggleAttribute('data-short', availHeight() < SHORT_HEIGHT);
  root.toggleAttribute('data-editing', Boolean(s.editor));
  root.dataset.drawer = s.drawer;
}

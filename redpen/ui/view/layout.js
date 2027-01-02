// 版面判斷（view）：窄版、可用高只在這裡量。NARROW 的字串和 style.css 的 media query 一樣（C-183 比對）。
import { s } from '../logic/state.js';

export const NARROW = '(max-width: 899px)';
// 橫拿的媒體條件（字串和 style.css 的 @media 一樣，C-183 比對）
export const PHONE_LANDSCAPE = '(min-width: 500px) and (max-width: 899px) and (max-height: 499px)';
export const SHORT_HEIGHT = 240;

export const narrow = () => matchMedia(NARROW).matches;

// 圖左右的留白（CSS px）：電腦寬 24；窄版直拿 12（照稿 .sheet）；橫拿 16（照稿）
export const sidePad = () => (!narrow() ? 24 : matchMedia(PHONE_LANDSCAPE).matches ? 16 : 12);

// 可用高：軟鍵盤出來時 visualViewport 變小；沒有 visualViewport 就用 innerHeight
export const availHeight = () => window.visualViewport?.height ?? innerHeight;

// 寫到 <html> 的屬性，CSS 讀屬性：short＝可用高不到 240 ；editing＝小框開著 ；drawer＝開的抽屜；
// banner＝頂列下的提示列有字（窄版才會顯示）；retry＝圖讀不到、頂列有「再試一次」
// 提示列的實際高寫到 --banner，圖區的頂端跟著它；回傳有沒有變（畫圖算倍率前呼叫，觀察器也呼叫）
export function syncBanner() {
  const value = `${document.getElementById('band').offsetHeight}px`;
  if (document.documentElement.style.getPropertyValue('--banner') === value) return false;
  document.documentElement.style.setProperty('--banner', value);
  return true;
}

export function syncLayout(banner = false, retry = false) {
  const root = document.documentElement;
  root.toggleAttribute('data-short', availHeight() < SHORT_HEIGHT);
  root.toggleAttribute('data-editing', Boolean(s.editor));
  root.toggleAttribute('data-banner', banner);
  root.toggleAttribute('data-retry', retry);
  root.dataset.drawer = s.drawer;
  document.getElementById('page-number').tabIndex = narrow() ? 0 : -1;
}

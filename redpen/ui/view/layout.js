// 版面判斷（view）：窄版、可用高只在這裡量。NARROW 的字串和 style.css 的 media query 一樣（C-183 比對）。
import { s } from '../logic/state.js';

export const NARROW = '(max-width: 899px)';
// 橫拿的媒體條件（字串和 style.css 的 @media 一樣，C-183 比對）
export const PHONE_LANDSCAPE = '(max-width: 899px) and (max-height: 499px)';
export const SHORT_HEIGHT = 240;

export const narrow = () => matchMedia(NARROW).matches;

// 圖左右的留白（CSS px）：電腦寬 24；窄版直拿 12（照稿 .sheet）；橫拿 16（照稿）
export const sidePad = () => (!narrow() ? 24 : matchMedia(PHONE_LANDSCAPE).matches ? 16 : 12);

// 可用高：軟鍵盤出來時 visualViewport 變小；沒有 visualViewport 就用 innerHeight
export const availHeight = () => window.visualViewport?.height ?? innerHeight;

// 寫到 <html> 的屬性，CSS 讀屬性：short＝可用高不到 240 ；editing＝小框開著 ；drawer＝開的抽屜；
// banner＝頂列下的提示列有字（窄版才會顯示）；retry＝圖讀不到、頂列有「再試一次」
// 提示列的實際高（--banner）不在這裡量：screen.js 的 ResizeObserver 負責，高度變了才寫
export function syncLayout(banner = false, retry = false) {
  const root = document.documentElement;
  root.toggleAttribute('data-short', availHeight() < SHORT_HEIGHT);
  root.toggleAttribute('data-editing', Boolean(s.editor));
  root.toggleAttribute('data-banner', banner);
  root.toggleAttribute('data-retry', retry);
  root.dataset.drawer = s.drawer;
  document.getElementById('page-number').tabIndex = narrow() ? 0 : -1;
}

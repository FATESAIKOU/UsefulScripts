// 窄版的抽屜（view）：意見清單、檔與頁。一次只開一個；開的時候小框收起（它的字先存成一則），一次只開一個內層。
import { s } from '../logic/state.js';
import { deps } from './deps.js';
import { closeEditor } from './editor.js';
import { narrow } from './layout.js';

// 同一顆再按一次就收起；換開另一個時先把小框收掉（存不了就不換）
// 只在窄版有作用（電腦寬度的頁碼不是按鈕，C-200）
export function toggleDrawer(name) {
  if (!narrow()) return;
  if (!closeEditor(true)) return;
  s.drawer = s.drawer === name ? '' : name;
  deps.refresh();
}

export function closeDrawer() {
  s.drawer = '';
  deps.refresh();
}

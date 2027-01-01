// 電腦版入口：建立本機服務的 io、啟動畫面；離頁、回頁的事件也在這裡
import { start } from './app.js';
import { createHttpIo } from './io-http.js';

const io = createHttpIo();
const screen = start(io);

// 不送了或已送出之後，離開頁面不再提醒
addEventListener('beforeunload', e => {
  if (!screen.unsaved()) return;
  e.preventDefault();
  e.returnValue = '';
});
addEventListener('pagehide', () => io.close());
addEventListener('pageshow', e => { if (e.persisted) io.resume(); });

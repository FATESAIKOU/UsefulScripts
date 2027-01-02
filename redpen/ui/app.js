// 圈選畫面的組裝：接上 logic 與 view，匯出 mount(io, host?) → { back, flush, dirty }。
// 傳輸 io 由呼叫的人給（電腦版是 io-http.js；假 io 是測試用的 test/fake-io.js）。這裡只接線，不做決定。
// host 是呼叫的人選的行為，全部預設關：commitOnHidden（轉背景時小框的字存成一則）、saveWhileTyping（停打時存暫存）。
import { s, current, unsaved, giveIds, startPosition, innermost, snapshotOf } from './logic/state.js';
import { createSync } from './logic/sync.js';
import { deps } from './view/deps.js';
import { closeEditor, commentText, flushWhole, placeEditor } from './view/editor.js';
import { render, refresh, showStatus } from './view/screen.js';
import { closeConfirm } from './view/submit.js';
import { closeDrawer } from './view/drawer.js';
import { attach } from './view/input.js';

export function mount(io, host = {}) {
  const timer = { set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) };
  // 存的清單：只有開了暫存或轉背景存才可能是套上小框的字的複本，其餘永遠是畫面上的清單（見 snapshotOf）
  const drafting = Boolean(host.saveWhileTyping || host.commitOnHidden);
  const sync = createSync({
    saveDraft: (index, marks, rev) => io.saveDraft(index, marks, rev),
    notify: refresh,
    timer,
    snapshot: f => snapshotOf(f, commentText(), drafting),
    saveWhileTyping: Boolean(host.saveWhileTyping),
  });
  Object.assign(deps, {
    io,
    sync,
    touch: Boolean(host.touch),
    render,
    refresh,
    afterDraw: () => { flushWhole(); placeEditor(); },
  });
  document.getElementById('stage').classList.toggle('touch', Boolean(host.touch));
  attach();
  loadDoc(io);
  // 小框的字存成一則；超過上限就留著框。超限的截斷複本只在開了 host 時存；沒開就和以前一樣不多存
  const commitBox = () => { if (!closeEditor(true) && drafting) sync.dirty(current()); };
  if (host.commitOnHidden) {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') commitBox(); });
  }
  return {
    // 關最內層：確認框 → 小框 → 抽屜，一次一層；關了回 true，沒有可關的回 false（呼叫的人再決定要不要離開）
    back() {
      const inner = innermost();
      if (inner === 'confirm') closeConfirm();
      else if (inner === 'editor') closeEditor(false);
      else if (inner === 'drawer') closeDrawer();
      return inner !== '';
    },
    // 小框裡的字存成一則，並把草稿存到最新版
    async flush() {
      commitBox();
      for (const f of s.files) await sync.save(f);
    },
    dirty: () => unsaved(commentText()),
  };
}

async function loadDoc(io) {
  try {
    const doc = await io.load();
    s.docNotice = doc.notice || '';
    s.sentLeft = 0;
    s.sentCount = 0;
    s.sentLocked = false;
    s.tileLoading = false;
    s.files = doc.files.map((f, index) => ({
      ...f, index, version: 0, savedVersion: 0, saving: null, retry: null, failing: false, conflict: null,
    }));
    for (const f of s.files) giveIds(f.marks);
    Object.assign(s, startPosition());
    render();
  } catch (error) {
    // 載入失敗：頂列與提示列同一個函式寫（沒有檔，不呼叫 refresh）
    s.notice = { code: 'open_failed', message: error.message };
    showStatus();
  }
}

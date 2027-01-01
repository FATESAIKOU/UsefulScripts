// 圈選畫面的組裝：接上 logic 與 view，匯出 mount(io) → { back, flush, dirty }。
// 傳輸 io 由呼叫的人給（電腦版是 io-http.js；假 io 是測試用的 test/fake-io.js）。這裡只接線，不做決定。
import { s, unsaved, giveIds, startPosition } from './logic/state.js';
import { createSync } from './logic/sync.js';
import { deps } from './view/deps.js';
import { $ } from './view/dom.js';
import { closeEditor, commentText, flushWhole, placeEditor } from './view/editor.js';
import { render, refresh, statusLine } from './view/screen.js';
import { closeConfirm } from './view/submit.js';
import { attach } from './view/input.js';

export function mount(io) {
  const timer = { set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) };
  const sync = createSync({ saveDraft: (index, marks, rev) => io.saveDraft(index, marks, rev), notify: refresh, timer });
  Object.assign(deps, {
    io,
    sync,
    render,
    refresh,
    dirty: f => sync.dirty(f),
    afterDraw: () => { flushWhole(); placeEditor(); },
  });
  attach();
  loadDoc(io);
  return {
    // 關最內層（確認框、小框）；關了回 true，沒有可關的回 false（呼叫的人再決定要不要離開）
    back() {
      if (s.confirming) { closeConfirm(); return true; }
      if (s.editor) { closeEditor(false); return true; }
      return false;
    },
    // 小框裡的字存成一則，並把草稿存到最新版
    async flush() {
      closeEditor(true);
      for (const f of s.files) await sync.save(f);
    },
    dirty: () => unsaved(commentText()),
  };
}

async function loadDoc(io) {
  try {
    const doc = await io.load();
    s.files = doc.files.map((f, index) => ({
      ...f, index, version: 0, savedVersion: 0, saving: null, retry: null, failing: false, conflict: null,
    }));
    for (const f of s.files) giveIds(f.marks);
    Object.assign(s, startPosition());
    render();
  } catch (error) {
    s.notice = { code: 'open_failed', message: error.message };
    $('status').textContent = statusLine();
  }
}

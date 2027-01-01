// 草稿的存檔（logic）：存、存不到就重試、送出前確認存好；打字時的暫存也在這裡。傳輸、通知、計時器、要存的清單都用參數傳進來，這裡不碰網路與畫面。
import { s, isConflict } from './state.js';

const copy = value => JSON.parse(JSON.stringify(value));
const RETRY_MS = 1500;
const IDLE_MS = 1000;   // 停打這麼久就存一次暫存
const CAP_MS = 2000;    // 一直打也最多這麼久存一次

// saveDraft(index, marks, rev) → {rev}，失敗丟 {code, message}；notify() 畫面要重畫時呼叫；
// timer：{ set(fn, ms) → 記號, clear(記號) }；snapshot(f)：這一次要存的清單（預設 f.marks）；
// saveWhileTyping：開了才會因打字而暫存
export function createSync({ saveDraft, notify, timer, snapshot = f => f.marks, saveWhileTyping = false }) {
  function save(f) {
    if (f.saving) return f.saving;
    if (f.conflict || s.finished) return null;
    f.saving = (async () => {
      while (f.savedVersion !== f.version && !f.conflict) {
        const version = f.version;
        const marks = snapshot(f);
        // 這次送出的不是畫面上的清單，就記下來：之後取消時要把原清單再存回去（不論是停打、超限或重試送出的）
        f.drafted = marks !== f.marks;
        try {
          const result = await saveDraft(f.index, copy(marks), f.rev);
          f.rev = result.rev;
          f.savedVersion = version;
          f.failing = false;
          f.rejected = false;
          s.notice = null;
          timer.clear(f.retry);
          f.retry = null;
        } catch (error) {
          if (isConflict(error.code)) f.conflict = error.code;
          else if (error.code === 'bad_request') f.rejected = true;   // 不是網路問題，重送也不會過
          else {
            f.failing = true;
            f.retry = timer.set(() => { f.retry = null; save(f); }, RETRY_MS);
          }
          break;
        }
        notify();
      }
    })().finally(() => { f.saving = null; notify(); });
    return f.saving;
  }

  // 改了（版號加一）就存；停打的暫存、確定、取消都從這裡走，順便收掉還在等的暫存計時器
  function dirty(f) {
    clearDraft(f);
    f.version++;
    f.rejected = false;
    save(f);
    notify();
  }

  function clearDraft(f) {
    timer.clear(f.idle);
    timer.clear(f.cap);
    f.idle = null;
    f.cap = null;
  }

  // 打字時：停 1 秒存一次；一直打也最多 2 秒存一次（沒開 saveWhileTyping 就什麼都不做）
  function typing(f) {
    if (!saveWhileTyping) return;
    timer.clear(f.idle);
    f.idle = timer.set(() => dirty(f), IDLE_MS);
    if (!f.cap) f.cap = timer.set(() => dirty(f), CAP_MS);
  }

  // 小框收掉沒有確定：停打的計時器一律收掉（還沒觸發過也要收，不然之後會多存或提前存下一框）；存過暫存的，再把原清單存回去
  function abandon(f) {
    clearDraft(f);
    if (f.drafted) dirty(f);
  }

  // 送出前把這個檔存到最新版；存不到就重試，三次都不行就停下來
  async function settle(f) {
    for (let attempt = 1; f.savedVersion !== f.version; attempt++) {
      if (f.conflict) throw Object.assign(new Error(f.conflict), { code: f.conflict });
      if (attempt > 3) throw Object.assign(new Error('unsaved'), { code: 'unsaved' });
      timer.clear(f.retry);
      f.retry = null;
      await save(f);
    }
  }

  return { save, dirty, typing, abandon, settle };
}

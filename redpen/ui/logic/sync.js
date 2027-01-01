// 草稿的存檔（logic）：存、存不到就重試、送出前確認存好。傳輸、通知、計時器都用參數傳進來，這裡不碰網路與畫面。
import { s, isConflict } from './state.js';

const copy = value => JSON.parse(JSON.stringify(value));
const RETRY_MS = 1500;

// saveDraft(index, marks, rev) → {rev}，失敗丟 {code, message}；notify() 畫面要重畫時呼叫；
// timer：{ set(fn, ms) → 記號, clear(記號) }
export function createSync({ saveDraft, notify, timer }) {
  function save(f) {
    if (f.saving) return f.saving;
    if (f.conflict || s.finished) return null;
    f.saving = (async () => {
      while (f.savedVersion !== f.version && !f.conflict) {
        const version = f.version;
        try {
          const result = await saveDraft(f.index, copy(f.marks), f.rev);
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

  function dirty(f) {
    f.version++;
    f.rejected = false;
    save(f);
    notify();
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

  return { save, dirty, settle };
}

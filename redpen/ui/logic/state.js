// 圈選畫面的狀態與決定（logic）：選哪頁、小框、復原、未送出、能不能換頁、開始位置、狀態代碼。
// 不碰 DOM、網路、計時器；要量尺寸、畫圖、中文字都在 view。狀態回代碼，view 對照字句。
// 小框的字不在這裡：由 view 讀出來當參數傳進來（text）。

export const COMMENT_LIMIT = 2000;
export const CONFLICT_CODES = ['taken_over', 'stale_page', 'published', 'stale_plan'];
export const isConflict = code => CONFLICT_CODES.includes(code);

// 整個畫面的狀態（一個畫面一份；view 與 sync 共用）
export const s = {
  files: [],
  fileIndex: 0,
  pageIndex: 0,
  editor: null,        // {target:{box,itemId,label}, index}；index 為 null 是新的一則
  added: [],           // 這次新加的意見（⌘Z 只撤這些）
  confirming: '',      // 確認框開著：'send'（送出）、'cancel'（窄版的「不送了」先再問一次）；'' 是沒開
  drawer: '',          // 窄版的抽屜：'notes'（意見清單）、'pages'（檔與頁）；'' 是沒開（電腦寬度不用）
  sentDone: false,     // 已送出成功，畫面顯示接著圈的說明
  docNotice: '',       // 載入時的說明（Doc.notice），不被存檔清掉
  sentLocked: '',      // 送出後收到 locked 的訊息（非空時送出鈕停用，不被存檔或抓圖失敗清掉）
  sentCount: 0,        // 這次已送出的則數
  sentLeft: 0,         // 這次留下的則數
  confirmDisabled: false, // 確認框的送出鈕停用（可送則數為 0）
  tileLoading: false,  // 觸控模式下分塊載入中（獨立於 notice，不進提示列）
  wholePending: '',    // 整頁意見的 Enter 按在圖還沒畫完時記下的頁（file/page）；換頁、開小框、開確認框就作廢
  busy: false,
  finished: false,
  finishedKind: '',    // 'sent' | 'cancelled'
  notice: null,        // {code, …}：畫面上的通知，view 對照字句
  panHintDone: false,  // 觸控長圖的「兩指可上下捲」提示：兩指移動過一次就不再顯示
  seq: 0,              // 意見 id 的流水號
};

export const current = () => s.files[s.fileIndex];
export const page = () => current().pages[s.pageIndex];
export const pageKey = () => `${s.fileIndex}/${s.pageIndex}`;
export const markUnavailable = (f, mark) => Boolean(f.pages[mark.page - 1]?.unavailable);
export const isSendableMark = (f, mark) => !mark.sent && !markUnavailable(f, mark);
export const unsentAny = () => s.files.some(f => f.marks.some(m => isSendableMark(f, m)));
export const lengthOf = text => [...text.trim()].length;
export const typed = text => Boolean(s.editor && text.trim());
export const overLimit = text => lengthOf(text) > COMMENT_LIMIT;
export const canSend = text => !s.busy && !s.finished && !s.sentLocked && (unsentAny() || typed(text));
export const unsaved = text => !s.finished && (s.files.some(f => f.savedVersion !== f.version) || typed(text));
export const hasSent = () => current().marks.some(m => m.sent);

// 畫面上方的狀態（代碼）。次序：結束、送出中、衝突、存不到、被拒、通知、超限、小框未存、存中、已存
// 短的狀態留在頂列；其餘要使用者看的說明，窄版改放頂列下的提示列（C-197、C-198）
export const QUIET_CODES = Object.freeze(['saved', 'saving', 'typed', 'busy', 'tile_loading']);

export function statusCode(text) {
  if (s.finished) return { code: s.finishedKind };
  if (s.busy) return { code: 'busy' };
  const blocked = s.files.find(f => f.conflict);
  if (blocked) return { code: blocked.conflict };
  if (s.files.some(f => f.failing)) return { code: 'failing' };
  if (s.files.some(f => f.rejected)) return { code: 'rejected' };
  if (s.sentLocked) return { code: 'locked', message: s.sentLocked };
  if (s.notice) return { code: 'notice', notice: s.notice };
  if (overLimit(text)) return { code: 'over_limit', count: lengthOf(text) };
  if (s.tileLoading) return { code: 'tile_loading' };
  if (typed(text)) return { code: 'typed' };
  if (s.files.some(f => f.savedVersion !== f.version)) return { code: 'saving' };
  return { code: 'saved' };
}

// 意見 id：畫面新增時給；改的時候保留；載入的意見沒有就補
// 跳過所有檔已用的 id（載入的意見可能已帶 m1，手機的傳輸會保留 id）
export const newId = () => {
  const used = new Set(s.files.flatMap(f => f.marks.map(m => m.id)));
  let id;
  do { id = `m${++s.seq}`; } while (used.has(id));
  return id;
};
export function giveIds(marks) {
  for (const m of marks) if (!m.id) m.id = newId();
}

// 小框的意見 id：開框時給（s.editor.id）；改舊的沿用它的 id。直接設 s.editor 沒給 id 時，第一次用到才補
const editorId = old => (old ? old.id : (s.editor.id ??= newId()));

// 小框的字組成一則：commitEditor 與暫存共用。改了字或框，送過的就不再算已送出
function buildMark(f, comment, input) {
  const { target, index } = s.editor;
  const old = index === null ? null : f.marks[index];
  const mark = { id: editorId(old), page: s.pageIndex + 1, box: target.box, itemId: target.itemId, label: target.label, comment, input };
  const changed = old && (old.comment !== comment || JSON.stringify(old.box) !== JSON.stringify(mark.box));
  if (old?.sent && !changed) mark.sent = true;
  return mark;
}

// 小框的字成為一則（新的，或改舊的）。回 false：沒有字、沒有小框、超過上限，什麼都不動
export function commitEditor(text, input) {
  const comment = text.trim();
  if (!comment || !s.editor || lengthOf(comment) > COMMENT_LIMIT) return false;
  const f = current();
  const { index } = s.editor;
  const old = index === null ? null : f.marks[index];
  const mark = buildMark(f, comment, input);
  if (!old) {
    f.marks.push(mark);
    s.added.push(mark);
  } else {
    f.marks[index] = mark;
    const k = s.added.indexOf(old);
    if (k >= 0) s.added[k] = mark;
  }
  return true;
}

// 暫存用的清單：小框的字套在複本上（新的加在後面、改舊的換掉），不動 f.marks。
// 空字＝原清單；超過上限存前 2000 字（畫面上的超限仍照 commitEditor 不收）
export function draftMarks(f, text) {
  const comment = [...text.trim()].slice(0, COMMENT_LIMIT).join('');
  if (!comment || !s.editor) return f.marks;
  const marks = f.marks.slice();
  const mark = buildMark(f, comment, 'typed');
  if (s.editor.index === null) marks.push(mark);
  else marks[s.editor.index] = mark;
  return marks;
}

// 存檔時這個檔要送的清單。沒有開 saveWhileTyping 或 commitOnHidden（drafting 為假）就永遠是畫面上的清單，
// 未確定的字不會被任何一次存檔（包括重試）送出去；開了才可能是套上小框的字的複本
export function snapshotOf(f, text, drafting) {
  return drafting && s.editor && f === current() ? draftMarks(f, text) : f.marks;
}

// 刪掉第 i 則（同時從復原歷史拿掉）
export function removeMark(i) {
  const f = current();
  s.added = s.added.filter(m => m !== f.marks[i]);
  f.marks.splice(i, 1);
}

// 撤銷只限這次新加、還在這個檔裡的意見（送過或接回的不動）。回 true 表示撤了一則
export function undoLast() {
  const f = current();
  for (let k = s.added.length - 1; k >= 0; k--) {
    const index = f.marks.indexOf(s.added[k]);
    if (index < 0) continue;
    f.marks.splice(index, 1);
    s.added.splice(k, 1);
    return true;
  }
  return false;
}

// 撤銷能不能按：小框開著（等同取消）或還有這次新加、還在的一則
export const canUndo = () => Boolean(s.editor) || s.added.some(m => current().marks.includes(m));

// back() 關哪一層：確認框 → 小框 → 抽屜，一次一層；都沒開回 ''
export function innermost() {
  if (s.confirming) return 'confirm';
  if (s.editor) return 'editor';
  if (s.drawer) return 'drawer';
  return '';
}

// 整檔重新再送：送過的意見拿掉「已送出」（跳過不可圈頁）
export function resendAll() {
  const f = current();
  for (const m of f.marks) if (!markUnavailable(f, m)) delete m.sent;
}

// 送出成功：不在 left 裡且非不可圈頁的標成已送出
export function markSent(left = []) {
  const skip = new Set(left.map(x => `${x.f}/${x.i}`));
  s.files.forEach((f, fi) => f.marks.forEach((mark, i) => {
    if (!skip.has(`${fi}/${i}`) && !markUnavailable(f, mark)) mark.sent = true;
  }));
}

// 換到 (f, p)；回傳是否真的換了頁（呼叫的人據此把捲動歸零）
export function moveTo(f, p) {
  const moved = f !== s.fileIndex || p !== s.pageIndex;
  s.fileIndex = f;
  s.pageIndex = p;
  return moved;
}

// 前一頁（n＝-1）或後一頁（n＝1）的位置（跨檔）；已經是頭尾就 null
export function stepTarget(n) {
  let f = s.fileIndex;
  let p = s.pageIndex + n;
  if (p >= s.files[f].pages.length) {
    if (f === s.files.length - 1) return null;
    f += 1;
    p = 0;
  } else if (p < 0) {
    if (f === 0) return null;
    f -= 1;
    p = s.files[f].pages.length - 1;
  }
  return [f, p];
}

// 跨檔的頁碼：這個檔前面所有頁的張數
export function pagesBefore(fi = s.fileIndex) {
  return s.files.slice(0, fi).reduce((n, f) => n + f.pages.length, 0);
}

// 還沒有意見的頁：{first, total}（跨檔流水號，從 1 起）；沒有就 null
export function restRange() {
  const before = [];
  let total = 0;
  for (const f of s.files) { before.push(total); total += f.pages.length; }
  let last = -1;
  s.files.forEach((f, fi) => f.marks.forEach(m => { last = Math.max(last, before[fi] + m.page - 1); }));
  if (total - 1 - last <= 0) return null;
  return { first: last + 2, total };
}

// 送出前的計數：還沒送的意見則數（跨檔，排除不可圈頁）
export const unsentCount = () => s.files.reduce((n, f) => n + f.marks.filter(m => isSendableMark(f, m)).length, 0);

// 接回的意見裡有送出過的：停在最後一個有意見的頁的下一頁（已是最後一頁就停在它）；否則第一頁
export function startPosition() {
  if (!s.files.some(f => f.marks.some(m => m.sent))) return { fileIndex: 0, pageIndex: 0 };
  const flat = s.files.flatMap((f, fi) => f.pages.map((_, pi) => ({ fi, pi })));
  let last = 0;
  flat.forEach((pos, g) => {
    if (s.files[pos.fi].marks.some(m => m.page === pos.pi + 1)) last = g;
  });
  const next = flat[Math.min(last + 1, flat.length - 1)];
  return { fileIndex: next.fi, pageIndex: next.pi };
}

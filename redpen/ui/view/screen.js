// 畫面的清單與頁（view）：檔案、頁縮圖、意見清單、狀態列；換頁、跳到某則意見。
import { COMMENT_LIMIT, s, current, pagesBefore, hasSent, canSend, statusCode, moveTo, stepTarget, removeMark } from '../logic/state.js';
import { $, button } from './dom.js';
import { deps } from './deps.js';
import { decodeTile, live, scheduleDraw, scrollToBox, stage } from './canvas.js';
import { closeEditor, openEditor, commentText } from './editor.js';

// 狀態與通知的字句（中文只在這裡）
const CONFLICT = {
  taken_over: '已被另一個視窗接手，請複製剛輸入的文字',
  stale_page: '另一個視窗改過這個檔，請重新整理',
  published: '已送出，這個畫面不能再改',
  stale_plan: '內容有改動，請再送一次',
};
const TEXT = {
  sent: '已送出，可以關掉',
  cancelled: '已取消，可以關掉',
  busy: '送出中',
  failing: '沒存到，重試中',
  rejected: '有意見沒存進去（伺服器不接受），請改對後再存',
  typed: '小框裡的字還沒存：按 Enter 成一則',
  saving: '儲存中',
  saved: '已存',
};
const NOTICE = {
  tile_failed: () => '圖片載入失敗',
  open_failed: n => `打不開：${n.message}`,
  submit_failed: n => `沒送出：${n.message}`,
  unsaved: () => '沒送出：意見沒存好，請稍後再送',
  cancel_failed: n => `沒取消成功：${n.message}`,
};

export function statusLine() {
  const st = statusCode(commentText());
  if (st.code === 'notice') return NOTICE[st.notice.code]?.(st.notice) ?? CONFLICT[st.notice.code];
  if (st.code === 'over_limit') return `小框裡的字超過 ${COMMENT_LIMIT} 字（目前 ${st.count} 字），請縮短；字沒有被動過`;
  return CONFLICT[st.code] ?? TEXT[st.code];
}

export function refresh() {
  $('status').textContent = statusLine();
  $('done').hidden = !s.sentDone;
  $('send').disabled = !canSend(commentText());
  $('resend').hidden = !hasSent();
  for (const control of document.querySelectorAll('button:not(#send)')) control.disabled = s.busy || s.finished;
}

function fileButton(item, i) {
  const el = button(item.name, () => navigate(i, i === s.fileIndex ? s.pageIndex : 0));
  el.className = 'doc';
  el.setAttribute('aria-current', String(i === s.fileIndex));
  if (item.marks.length) {
    const count = document.createElement('small');
    count.textContent = `${item.marks.length} 則意見`;
    el.append(count);
  }
  return el;
}

const thumbs = new Map();   // key（file/page）→ 縮圖 canvas（不在 DOM 裡，只在清單按鈕裡）
function pageButton(i) {
  const pg = current().pages[i];
  const el = button('', () => navigate(s.fileIndex, i));
  el.setAttribute('aria-current', String(i === s.pageIndex));
  el.setAttribute('aria-label', `第 ${i + 1} 頁`);
  // 縮圖依檔、頁留在畫面之外：render() 重建清單時拿來用，不重畫（C-124）
  const key = `${s.fileIndex}/${i}`;
  let thumb = thumbs.get(key);
  if (!thumb) {
    thumb = document.createElement('canvas');
    thumb.width = 96;
    thumb.height = Math.max(1, Math.round(96 * pg.height / pg.width));
    thumbs.set(key, thumb);
  }
  const label = document.createElement('span');
  label.textContent = String(i + 1);
  el.append(thumb, label);
  drawThumb(thumb, s.fileIndex, i);
  return el;
}

function drawThumb(thumb, f, p) {
  const pg = s.files[f].pages[p];
  const scaleDown = thumb.width / pg.width;
  const done = `${f}/${p}`;
  if (thumb.dataset.done === done || thumb.dataset.busy === done) return;
  thumb.dataset.busy = done;
  (async () => {
    const c = thumb.getContext('2d');
    for (const [t, tile] of pg.tiles.entries()) {
      const image = await decodeTile(f, p, t);
      try { c.drawImage(image, 0, tile.y * scaleDown, thumb.width, tile.height * scaleDown); } finally { image.close(); }
    }
    thumb.dataset.done = done;
  })().catch(() => {
    delete thumb.dataset.busy;   // 失敗：下次重建清單會再試
  });
}

function noteRow(mark, i, number) {
  const row = document.createElement('div');
  row.className = mark.sent ? 'note sent' : 'note';
  const dot = document.createElement('i');
  dot.textContent = number ? String(number) : '—';
  const where = button(`第 ${pagesBefore() + mark.page} 頁　${mark.label}${mark.sent ? '　已送出過' : ''}`, () => jumpTo(i), 'where');
  const del = button('刪', () => {
    if (!closeEditor(true)) return;
    removeMark(i);
    deps.sync.dirty(current());
    render();
  }, 'del');
  const say = button(mark.comment, () => {
    if (s.editor?.index === i) {
      if (s.editor.target.box) scrollToBox(s.editor.target.box);   // 小框已開著：有框就把框捲回可視範圍，打到一半的字不動；整頁沒有框
      return $('comment').focus();
    }
    if (!closeEditor(true)) return;
    const m = current().marks[i];
    navigate(s.fileIndex, m.page - 1);
    if (m.box) live.pendingJump = m.box;   // 捲到框，小框開在框旁（畫好之後才捲，同清單的跳轉）
    openEditor(m, i, m.comment);
  }, 'say');
  row.append(dot, where, del, say);
  if (mark.sent) {
    row.append(button('再送', () => {
      delete mark.sent;
      deps.sync.dirty(current());
      render();
    }));
  }
  return row;
}

export function render() {
  const f = current();
  $('title').textContent = f.name;
  // 多檔時顯示全部頁裡的第幾頁（例 3 / 23），單檔照舊
  const allPages = s.files.reduce((n, x) => n + x.pages.length, 0);
  $('page-number').textContent = s.files.length > 1
    ? `${pagesBefore() + s.pageIndex + 1} / ${allPages}`
    : `${s.pageIndex + 1} / ${f.pages.length}`;
  $('restored').hidden = !f.restored;
  $('files').replaceChildren(...s.files.map(fileButton));
  $('files').children[s.fileIndex].scrollIntoView({ block: 'nearest' });
  // 只有一頁的檔不建頁籤縮圖（不另外抓圖，DESIGN C-124）
  $('pages').replaceChildren(...(f.pages.length > 1 ? f.pages.map((_, i) => pageButton(i)) : []));
  $('pages').hidden = f.pages.length < 2;
  const numbers = new Map();
  f.marks.forEach((mark, i) => { if (!mark.sent) numbers.set(i, numbers.size + 1); });
  $('list').replaceChildren(...f.marks.map((mark, i) => noteRow(mark, i, numbers.get(i))));
  refresh();
  scheduleDraw();
}

// 換頁：小框的字先存成一則（存不了就不換）；換了頁才把捲動歸零
export function navigate(f, p) {
  s.wholePending = '';
  if (!closeEditor(true)) return;
  if (moveTo(f, p)) {
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
  }
  render();
}

export function step(n) {
  const target = stepTarget(n);
  if (target) navigate(...target);
}

// 跳到某則意見：換到它的頁，閃一下它的框；畫好之後才捲（跨頁時畫布還沒建好）
export function jumpTo(i) {
  const mark = current().marks[i];
  if (!closeEditor(true)) return;
  navigate(s.fileIndex, mark.page - 1);
  if (!mark.box) return;
  live.flash = mark.box;
  live.pendingJump = mark.box;
  scheduleDraw();
  setTimeout(() => { live.flash = null; scheduleDraw(); }, 700);
}

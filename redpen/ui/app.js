import { PHRASES, hitTest, parentOf, markFromItem, markFromArea, boundsOf, numberMarks, drawShot } from '/core.js';

const $ = id => document.getElementById(id);
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const stage = $('stage');
const RED = '#d9351f';
const GRAY = '#888888';
const CONFLICT = {
  taken_over: '已被另一個視窗接手，請複製剛輸入的文字',
  stale_page: '另一個視窗改過這個檔，請重新整理',
  published: '已送出，這個畫面不能再改',
  stale_plan: '內容有改動，請再送一次',
};

let token = sessionStorage.getItem('redpen-token');
let files = [];
let fileIndex = 0;
let pageIndex = 0;
let editor = null;      // {target:{box,itemId,label}, index}；index 為 null 是新的一則
let drag = null;        // {start, end, x, y, previous}
let flash = null;       // 清單跳過去時閃一下的框（頁座標）
let notice = '';
let finishedText = '';
let busy = false;
let finished = false;
let paintSeq = 0;
let alive = null;
const bitmaps = new Map();
const loading = new Map();

const current = () => files[fileIndex];
const page = () => current().pages[pageIndex];
const copy = value => JSON.parse(JSON.stringify(value));
const typed = () => Boolean(editor && $('comment').value.trim());
const unsentAny = () => files.some(f => f.marks.some(m => !m.sent));
const authHeaders = (extra = {}) => (token ? { 'X-Redpen-Token': token, ...extra } : { ...extra });

function button(text, action, className) {
  const el = document.createElement('button');
  el.textContent = text;
  el.onclick = action;
  if (className) el.className = className;
  return el;
}

async function request(path, { method = 'GET', json, body, type } = {}) {
  const headers = authHeaders();
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  if (type) headers['Content-Type'] = type;
  const response = await fetch(path, { method, headers, body });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw Object.assign(new Error(detail.message || `HTTP ${response.status}`), { code: detail.error || 'internal' });
  }
  return response.status === 204 ? null : response.json();
}

// ---- 存檔 ----

function statusText() {
  if (finished) return finishedText;
  if (busy) return '送出中';
  if (notice) return notice;
  const blocked = files.find(f => f.conflict);
  if (blocked) return CONFLICT[blocked.conflict];
  if (files.some(f => f.failing)) return '沒存到，重試中';
  if (typed()) return '小框裡的字還沒存：按 Enter 成一則';
  if (files.some(f => f.savedVersion !== f.version)) return '儲存中';
  return '已存';
}

function refresh() {
  $('status').textContent = statusText();
  $('send').disabled = busy || finished || !(unsentAny() || typed());
  $('resend').hidden = !current().marks.some(m => m.sent);
  for (const control of document.querySelectorAll('button:not(#send)')) control.disabled = busy || finished;
}

function save(f) {
  if (f.saving) return f.saving;
  if (f.conflict || finished) return null;
  f.saving = (async () => {
    while (f.savedVersion !== f.version && !f.conflict) {
      const version = f.version;
      try {
        const result = await request(`/api/draft/${f.index}`, { method: 'PUT', json: { baseRev: f.rev, marks: copy(f.marks) } });
        f.rev = result.rev;
        f.savedVersion = version;
        f.failing = false;
        clearTimeout(f.retry);
        f.retry = null;
      } catch (error) {
        if (CONFLICT[error.code]) f.conflict = error.code;
        else {
          f.failing = true;
          f.retry = setTimeout(() => { f.retry = null; save(f); }, 1500);
        }
        break;
      }
      refresh();
    }
  })().finally(() => { f.saving = null; refresh(); });
  return f.saving;
}

function dirty(f) {
  f.version++;
  save(f);
  refresh();
}

// 送出前把這個檔存到最新版；存不到就重試，三次都不行就停下來
async function settle(f) {
  for (let attempt = 1; f.savedVersion !== f.version; attempt++) {
    if (f.conflict) throw Object.assign(new Error(CONFLICT[f.conflict]), { code: f.conflict });
    if (attempt > 3) throw new Error('意見沒存好，請稍後再送');
    clearTimeout(f.retry);
    f.retry = null;
    await save(f);
  }
}

// ---- 圖片 ----

function tileImage(f, p, t) {
  const key = `${f}/${p}/${t}`;
  if (!loading.has(key)) {
    const pending = fetch(`/api/page/${key}`, { headers: authHeaders() })
      .then(response => {
        if (!response.ok) throw new Error('圖片載入失敗');
        return response.blob();
      })
      .then(blob => createImageBitmap(blob))
      .then(bitmap => { bitmaps.set(key, bitmap); return bitmap; });
    pending.catch(() => loading.delete(key));
    loading.set(key, pending);
  }
  return loading.get(key);
}

function tilesFor(f, p) {
  const tiles = files[f].pages[p].tiles;
  return Promise.all(tiles.map((tile, t) => tileImage(f, p, t).then(image => ({ image, y: tile.y, height: tile.height }))));
}

// 圖都已經在記憶體裡就直接回傳，讓畫面同步重畫（拖框時不閃）
function loadedTiles(f, p) {
  const tiles = files[f].pages[p].tiles;
  const images = tiles.map((_, t) => bitmaps.get(`${f}/${p}/${t}`));
  if (!images.every(Boolean)) return null;
  return tiles.map((tile, t) => ({ image: images[t], y: tile.y, height: tile.height }));
}

function drawThumb(thumb, f, p) {
  const pg = files[f].pages[p];
  const scale = thumb.width / pg.width;
  tilesFor(f, p).then(tiles => {
    const c = thumb.getContext('2d');
    for (const tile of tiles) c.drawImage(tile.image, 0, tile.y * scale, thumb.width, tile.height * scale);
  }).catch(() => {});
}

// ---- 畫面 ----

async function paint() {
  const seq = ++paintSeq;
  const f = fileIndex;
  const p = pageIndex;
  let tiles = loadedTiles(f, p);
  if (!tiles) {
    try {
      tiles = await tilesFor(f, p);
    } catch {
      notice = '圖片載入失敗';
      refresh();
      return;
    }
    if (seq !== paintSeq) return;
  }
  if (notice === '圖片載入失敗') notice = '';
  drawPage(tiles);
}

function frame([x, y, w, h], color, dashed) {
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, page().width / 500);
  ctx.setLineDash(dashed ? [8, 5] : []);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
}

function drawPage(tiles) {
  const f = current();
  const pg = page();
  const numbered = numberMarks(f.marks.filter(m => !m.sent));
  const ns = numbered.filter(m => m.page === pageIndex + 1).map(m => m.n);
  canvas.width = pg.width;
  canvas.height = pg.height;
  // 和截圖同一套畫法：分塊、紅框、編號圓點都由 core 的 drawShot 畫
  drawShot(ctx, tiles, { y0: 0, w: pg.width, h: pg.height, scale: 1, width: pg.width, height: pg.height, ns }, numbered);
  for (const mark of f.marks) {
    if (mark.sent && mark.page === pageIndex + 1 && mark.box) frame(mark.box, GRAY, true);
  }
  if (editor?.target.box) frame(editor.target.box, RED, true);
  if (drag?.end) {
    const b = boundsOf([drag.start, drag.end]);
    frame([b.x, b.y, b.w, b.h], RED, true);
  }
  if (flash) {
    ctx.fillStyle = '#d9351f55';
    ctx.fillRect(...flash);
  }
  const scale = Math.max(0.05, Math.min(1, (stage.clientWidth - 48) / pg.width, (stage.clientHeight - 48) / pg.height));
  canvas.style.width = `${pg.width * scale}px`;
  canvas.style.height = `${pg.height * scale}px`;
  placeEditor();
}

// 小框放在框旁邊：右、左、下、上，哪邊放得下用哪邊；都放不下就貼著視窗邊
function placeEditor() {
  if (!editor) return;
  const el = $('editor');
  const box = editor.target.box;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const clamp = (v, max) => Math.min(Math.max(v, 8), Math.max(8, max));
  if (!box) {
    el.style.left = `${clamp((innerWidth - w) / 2, innerWidth - w - 8)}px`;
    el.style.top = `${clamp((innerHeight - h) / 2, innerHeight - h - 8)}px`;
    return;
  }
  const r = canvas.getBoundingClientRect();
  const k = r.width / page().width;
  const left = r.left + box[0] * k;
  const top = r.top + box[1] * k;
  const right = left + box[2] * k;
  const bottom = top + box[3] * k;
  const spots = [[right + 12, top], [left - w - 12, top], [left, bottom + 12], [left, top - h - 12]];
  const fits = ([x, y]) => x >= 8 && y >= 8 && x + w <= innerWidth - 8 && y + h <= innerHeight - 8;
  const [x, y] = spots.find(fits) || spots[0];
  el.style.left = `${clamp(x, innerWidth - w - 8)}px`;
  el.style.top = `${clamp(y, innerHeight - h - 8)}px`;
}

function fileButton(item, i) {
  const el = button(item.name, () => navigate(i, i === fileIndex ? pageIndex : 0));
  el.className = 'doc';
  el.setAttribute('aria-current', String(i === fileIndex));
  if (item.marks.length) {
    const count = document.createElement('small');
    count.textContent = `${item.marks.length} 則意見`;
    el.append(count);
  }
  return el;
}

function pageButton(i) {
  const pg = current().pages[i];
  const el = button('', () => navigate(fileIndex, i));
  el.setAttribute('aria-current', String(i === pageIndex));
  el.setAttribute('aria-label', `第 ${i + 1} 頁`);
  const thumb = document.createElement('canvas');
  thumb.width = 96;
  thumb.height = Math.max(1, Math.round(96 * pg.height / pg.width));
  const label = document.createElement('span');
  label.textContent = String(i + 1);
  el.append(thumb, label);
  drawThumb(thumb, fileIndex, i);
  return el;
}

function noteRow(mark, i, number) {
  const row = document.createElement('div');
  row.className = mark.sent ? 'note sent' : 'note';
  const dot = document.createElement('i');
  dot.textContent = number ? String(number) : '—';
  const where = button(`第 ${mark.page} 頁　${mark.label}${mark.sent ? '　已送出過' : ''}`, () => jumpTo(i), 'where');
  const del = button('刪', () => {
    current().marks.splice(i, 1);
    dirty(current());
    render();
  }, 'del');
  const say = button(mark.comment, () => {
    navigate(fileIndex, mark.page - 1);
    openEditor(mark, i, mark.comment);
  }, 'say');
  row.append(dot, where, del, say);
  if (mark.sent) {
    row.append(button('再送', () => {
      delete mark.sent;
      dirty(current());
      render();
    }));
  }
  return row;
}

function render() {
  const f = current();
  $('title').textContent = f.name;
  // 多檔時顯示全部頁裡的第幾頁（例 3 / 23），單檔照舊
  const pagesBefore = files.slice(0, fileIndex).reduce((n, x) => n + x.pages.length, 0);
  const allPages = files.reduce((n, x) => n + x.pages.length, 0);
  $('page-number').textContent = files.length > 1
    ? `${pagesBefore + pageIndex + 1} / ${allPages}`
    : `${pageIndex + 1} / ${f.pages.length}`;
  $('restored').hidden = !f.restored;
  $('files').replaceChildren(...files.map(fileButton));
  $('files').children[fileIndex].scrollIntoView({ block: 'nearest' });
  $('pages').replaceChildren(...f.pages.map((_, i) => pageButton(i)));
  $('pages').hidden = f.pages.length < 2;
  const numbers = new Map();
  f.marks.forEach((mark, i) => { if (!mark.sent) numbers.set(i, numbers.size + 1); });
  $('list').replaceChildren(...f.marks.map((mark, i) => noteRow(mark, i, numbers.get(i))));
  refresh();
  paint();
}

// ---- 小框 ----

function openEditor(target, index = null, text = '') {
  if (busy || finished) return;
  editor = { target: { box: target.box, itemId: target.itemId, label: target.label }, index };
  $('target').textContent = target.label;
  const item = page().items.find(x => x.id === target.itemId);
  $('parent').hidden = !(item && parentOf(page(), item));
  $('comment').value = text;
  $('editor').hidden = false;
  placeEditor();
  render();
  $('comment').focus();
}

// 收起小框時先離開焦點：不然隱藏中的輸入框還拿著焦點，快速按的鍵會被它吃掉
function closeBox() {
  editor = null;
  $('comment').blur();
  $('editor').hidden = true;
  $('comment').value = '';
}

function closeEditor(commit = false) {
  if (!editor) return;
  if (commit && typed()) return saveEditor($('comment').value, 'typed');
  closeBox();
  render();
}

function saveEditor(text, input) {
  const comment = text.trim();
  if (!comment || !editor) return;
  const f = current();
  const { target, index } = editor;
  const mark = { page: pageIndex + 1, box: target.box, itemId: target.itemId, label: target.label, comment, input };
  if (index === null) f.marks.push(mark);
  else {
    const old = f.marks[index];
    const changed = old.comment !== comment || JSON.stringify(old.box) !== JSON.stringify(mark.box);
    if (old.sent && !changed) mark.sent = true;
    f.marks[index] = mark;
  }
  closeBox();
  dirty(f);
  render();
}

function openWhole() {
  closeEditor(true);
  openEditor({ box: null, itemId: null, label: '整頁' });
}

function unit() {
  return page().width / canvas.getBoundingClientRect().width;
}

function point(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) * page().width / r.width, (e.clientY - r.top) * page().height / r.height];
}

// ---- 導覽 ----

function navigate(f, p) {
  closeEditor(true);
  fileIndex = f;
  pageIndex = p;
  stage.scrollTop = 0;
  stage.scrollLeft = 0;
  render();
}

function step(n) {
  let f = fileIndex;
  let p = pageIndex + n;
  if (p >= files[f].pages.length) {
    if (f === files.length - 1) return;
    f += 1;
    p = 0;
  } else if (p < 0) {
    if (f === 0) return;
    f -= 1;
    p = files[f].pages.length - 1;
  }
  navigate(f, p);
}

function jumpTo(i) {
  const mark = current().marks[i];
  navigate(fileIndex, mark.page - 1);
  if (!mark.box) return;
  flash = mark.box;
  const k = canvas.clientWidth / page().width;
  stage.scrollTop = canvas.offsetTop + mark.box[1] * k - stage.clientHeight / 3;
  stage.scrollLeft = canvas.offsetLeft + mark.box[0] * k - stage.clientWidth / 3;
  paint();
  setTimeout(() => { flash = null; paint(); }, 700);
}

function undo() {
  const f = current();
  if (!f.marks.length) return;
  f.marks.pop();
  dirty(f);
  render();
}

// ---- 送出 ----

async function upload(planId, fi, shot, marks) {
  const out = document.createElement('canvas');
  out.width = shot.width;
  out.height = shot.height;
  drawShot(out.getContext('2d'), await tilesFor(fi, shot.page - 1), shot, marks);
  const blob = await new Promise(resolve => out.toBlob(resolve, 'image/png'));
  await request(`/api/shot/${encodeURIComponent(planId)}/${encodeURIComponent(shot.name)}`, { method: 'PUT', body: blob, type: 'image/png' });
}

async function submit() {
  if (busy || finished) return;
  closeEditor(true);
  if (!unsentAny()) return;
  notice = '';
  busy = true;
  refresh();
  try {
    for (const f of files) await settle(f);
    const plan = await request('/api/plan', { method: 'POST', json: { revs: files.map(f => f.rev) } });
    for (const [fi, planned] of plan.files.entries()) {
      for (const shot of planned.shots) await upload(plan.planId, fi, shot, planned.marks);
    }
    await request('/api/submit', { method: 'POST', json: { planId: plan.planId } });
    for (const f of files) for (const mark of f.marks) mark.sent = true;
    finished = true;
    finishedText = '已送出，可以關掉';
  } catch (error) {
    notice = CONFLICT[error.code] || `沒送出：${error.message}`;
  } finally {
    busy = false;
    render();
  }
}

function connectAlive() {
  if (alive || !token) return;
  const controller = new AbortController();
  alive = controller;
  (async () => {
    try {
      const response = await fetch('/api/alive', { headers: authHeaders(), signal: controller.signal });
      const reader = response.body.getReader();
      while (!(await reader.read()).done) { /* 只為了一直讀到斷線 */ }
    } catch {
      // 中止或斷線都走下面的重連
    }
    if (alive !== controller) return;
    alive = null;
    setTimeout(connectAlive, 1000);
  })();
}

// ---- 事件 ----

canvas.onpointerdown = e => {
  if (busy || finished || e.button !== 0) return;
  const previous = editor?.target;
  closeEditor(true);
  drag = { start: point(e), x: e.clientX, y: e.clientY, previous };
  canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove = e => {
  if (!drag) return;
  drag.end = point(e);
  paint();
};
canvas.onpointerup = e => {
  if (!drag) return;
  const d = drag;
  drag = null;
  const end = point(e);
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) {
    openEditor(markFromArea(page(), boundsOf([d.start, end])));
    return;
  }
  let item = hitTest(page(), ...d.start);
  // 再點同一個元素就往外擴一層
  if (item && d.previous?.itemId === item.id) item = parentOf(page(), item) || item;
  openEditor(markFromItem(page(), item, ...d.start, unit()));
};
canvas.onpointercancel = () => {
  drag = null;
  paint();
};

$('parent').onclick = () => {
  const item = page().items.find(x => x.id === editor.target.itemId);
  const parent = item && parentOf(page(), item);
  if (!parent) return;
  openEditor(markFromItem(page(), parent, 0, 0, unit()), editor.index, $('comment').value);
};
$('close').onclick = () => closeEditor(false);
$('whole').onclick = openWhole;
$('previous').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('resend').onclick = () => {
  for (const m of current().marks) delete m.sent;
  dirty(current());
  render();
};
$('send').onclick = submit;
$('cancel').onclick = async () => {
  try {
    await request('/api/cancel', { method: 'POST', json: {} });
    finished = true;
    finishedText = '已取消，可以關掉';
    render();
  } catch (error) {
    notice = `沒取消成功：${error.message}`;
    refresh();
  }
};
$('phrases').replaceChildren(...PHRASES.map((phrase, i) => button(`${i + 1} ${phrase}`, () => saveEditor(phrase, 'phrase'))));

$('comment').oninput = refresh;
$('comment').onkeydown = e => {
  if (e.isComposing || e.keyCode === 229) return;
  const cmd = e.metaKey || e.ctrlKey;
  if (e.key === 'Enter' && cmd) {
    e.preventDefault();
    submit();
  } else if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    saveEditor(e.target.value, 'typed');
  } else if (!e.target.value && /^[1-6]$/.test(e.key) && !cmd) {
    e.preventDefault();
    saveEditor(PHRASES[Number(e.key) - 1], 'phrase');
  }
};

addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229 || busy || finished) return;
  const typing = e.target.matches('textarea, input');
  const cmd = e.metaKey || e.ctrlKey;
  if (cmd && e.key === 'Enter') {
    e.preventDefault();
    submit();
  } else if (e.key === 'Escape' && editor) {
    e.preventDefault();
    closeEditor(false);
  } else if (cmd && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    // 小框開著時只關框，不撤銷
    if (editor) closeEditor(false);
    else undo();
  } else if (typing) {
    return;
  } else if (e.key === 'ArrowRight' || (e.key === 'ArrowDown' && ['pdf', 'pptx'].includes(current().kind))) {
    e.preventDefault();
    step(1);
  } else if (e.key === 'ArrowLeft' || (e.key === 'ArrowUp' && ['pdf', 'pptx'].includes(current().kind))) {
    e.preventDefault();
    step(-1);
  } else if (e.key === 'Enter' && !e.target.matches('button')) {
    e.preventDefault();
    openWhole();
  }
});

// 不送了或已送出之後，離開頁面不再提醒
addEventListener('beforeunload', e => {
  if (finished) return;
  if (files.some(f => f.savedVersion !== f.version) || (editor && $('comment').value.trim())) {
    e.preventDefault();
    e.returnValue = '';
  }
});
addEventListener('pagehide', () => { alive?.abort(); alive = null; });
addEventListener('pageshow', e => { if (e.persisted) connectAlive(); });
addEventListener('resize', () => paint());

async function start() {
  try {
    const code = new URLSearchParams(location.hash.slice(1)).get('c');
    if (code) {
      const session = await request('/api/session', { method: 'POST', json: { code } });
      token = session.token;
      sessionStorage.setItem('redpen-token', token);
      history.replaceState(null, '', location.pathname);
    }
    const doc = await request('/api/doc');
    files = doc.files.map((f, index) => ({
      ...f, index, version: 0, savedVersion: 0, saving: null, retry: null, failing: false, conflict: null,
    }));
    connectAlive();
    render();
  } catch (error) {
    notice = `打不開：${error.message}`;
    $('status').textContent = notice;
  }
}

start();

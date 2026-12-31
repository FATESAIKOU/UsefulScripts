import { PHRASES, hitTest, parentOf, markFromItem, markFromArea, boundsOf, numberMarks, drawShot } from '/core.js';

const $ = id => document.getElementById(id);
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
let files = [];
let fileIndex = 0;
let pageIndex = 0;
let editor = null;
let drag = null;
let busy = false;
let finished = false;
let alive = null;
let flash = null;
let paintVersion = 0;
let token = sessionStorage.getItem('redpen-token');
const current = () => files[fileIndex];
const page = () => current().pages[pageIndex];
const copy = value => JSON.parse(JSON.stringify(value));
const button = (text, action) => {
  const el = document.createElement('button');
  el.textContent = text;
  el.onclick = action;
  return el;
};
async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  if (token) headers.set('X-Redpen-Token', token);
  if (options.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    options.body = JSON.stringify(options.json);
  }
  const response = await fetch(path, { ...options, headers });
  if (!response.ok) {
    let detail = {};
    try { detail = await response.json(); } catch {}
    const error = new Error(detail.error || detail.code || `HTTP ${response.status}`);
    error.code = detail.error || detail.code;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}
function status(text) { $('status').textContent = text; }
function fail(error) {
  status(error.code === 'taken_over' ? '已被另一個視窗接手，請複製剛輸入的文字' : `沒存到：${error.message}`);
}
function dirty(f) {
  f.version++;
  status('儲存中');
  save(f);
}
function save(f) {
  if (f.saving || f.conflict || finished) return;
  f.saving = (async () => {
    while (f.savedVersion !== f.version) {
      const version = f.version;
      const marks = copy(f.marks);
      try {
        const result = await request(`/api/draft/${files.indexOf(f)}`, { method: 'PUT', json: { baseRev: f.rev, marks } });
        f.rev = result.rev;
        f.savedVersion = version;
        if (files.every(x => x.savedVersion === x.version)) status('已存');
      } catch (error) {
        fail(error);
        if (error.code === 'taken_over' || error.code === 'stale_page' || error.code === 'published') f.conflict = true;
        else f.retry = setTimeout(() => { f.retry = null; save(f); }, 1500);
        break;
      }
    }
  })().finally(() => { f.saving = null; });
}
function imageFor(f, p, t) {
  const key = `${f}/${p}/${t}`;
  if (!images.has(key)) {
    images.set(key, (async () => {
      const response = await fetch(`/api/page/${key}`, { headers: { 'X-Redpen-Token': token } });
      if (!response.ok) throw new Error('圖片載入失敗');
      const url = URL.createObjectURL(await response.blob());
      const image = new Image();
      try { await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = url; }); }
      finally { URL.revokeObjectURL(url); }
      return image;
    })());
  }
  return images.get(key);
}
const images = new Map();
async function tilesFor(f, p) {
  const pg = files[f].pages[p];
  return Promise.all(pg.tiles.map(async (tile, t) => ({ image: await imageFor(f, p, t), y: tile.y, height: tile.height })));
}
async function paint() {
  const version = ++paintVersion;
  const f = fileIndex;
  const p = pageIndex;
  const pg = page();
  canvas.width = pg.width;
  canvas.height = pg.height;
  const stage = $('stage');
  const width = Math.min(pg.width, Math.max(1, stage.clientWidth - 40), Math.max(1, stage.clientHeight - 40) * pg.width / pg.height);
  canvas.style.width = `${width}px`;
  try {
    const tiles = await tilesFor(f, p);
    if (version !== paintVersion || f !== fileIndex || p !== pageIndex) return;
    for (const tile of tiles) ctx.drawImage(tile.image, 0, tile.y, pg.width, tile.height);
    const marks = numberMarks(current().marks);
    for (const mark of marks.filter(m => m.page === p + 1 && m.box)) {
      const [x, y, w, h] = mark.box;
      ctx.strokeStyle = mark.sent ? '#888' : '#d9351f';
      ctx.lineWidth = Math.max(2, pg.width / 500);
      ctx.setLineDash(mark.sent ? [8, 5] : []);
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
      ctx.fillStyle = mark.sent ? '#888' : '#d9351f';
      ctx.beginPath(); ctx.arc(x, y, Math.max(10, pg.width / 70), 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'white'; ctx.font = `bold ${Math.max(12, pg.width / 90)}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(mark.n), x, y);
    }
    if (drag && drag.end) {
      const b = boundsOf([drag.start, drag.end]);
      ctx.strokeStyle = '#d9351f'; ctx.lineWidth = Math.max(2, pg.width / 500); ctx.setLineDash([8, 5]);
      ctx.strokeRect(b.x, b.y, b.w, b.h); ctx.setLineDash([]);
    }
    if (flash) { ctx.fillStyle = '#d9351f55'; ctx.fillRect(...flash); }
  } catch { status('圖片載入失敗'); }
}
function render() {
  const f = current();
  $('title').textContent = f.name;
  $('page-number').textContent = `${pageIndex + 1} / ${f.pages.length}`;
  $('restored').hidden = !f.restored;
  $('files').replaceChildren(...files.map((item, i) => {
    const b = button(item.name, () => navigate(i, 0));
    b.setAttribute('aria-current', String(i === fileIndex));
    const small = document.createElement('small');
    small.textContent = `${item.marks.length} 則意見`;
    b.append(small);
    return b;
  }));
  $('files').children[fileIndex].scrollIntoView({ block: 'nearest' });
  $('pages').replaceChildren(...f.pages.map((_, i) => {
    const b = button(String(i + 1), () => navigate(fileIndex, i));
    b.setAttribute('aria-current', String(i === pageIndex));
    b.setAttribute('aria-label', `第 ${i + 1} 頁`);
    const thumb = document.createElement('canvas');
    thumb.width = 96; thumb.height = Math.max(1, Math.round(96 * f.pages[i].height / f.pages[i].width));
    b.prepend(thumb);
    const selectedFile = fileIndex;
    tilesFor(selectedFile, i).then(tiles => {
      const c = thumb.getContext('2d');
      for (const tile of tiles) c.drawImage(tile.image, 0, tile.y * thumb.height / f.pages[i].height, thumb.width, tile.height * thumb.height / f.pages[i].height);
    }).catch(() => {});
    return b;
  }));
  $('pages').hidden = f.pages.length < 2;
  $('list').replaceChildren(...f.marks.map((mark, i) => {
    const row = document.createElement('div'); row.className = 'note';
    const where = button(`${i + 1}　${mark.label}${mark.sent ? '　已送出過' : ''}`, () => {
      navigate(fileIndex, mark.page - 1);
      flash = mark.box;
      paint();
      if (flash) $('stage').scrollTop = mark.box[1] * canvas.clientWidth / page().width - 100;
      setTimeout(() => { flash = null; paint(); }, 700);
    });
    if (mark.sent) where.className = 'sent';
    const del = button('刪', () => { f.marks.splice(i, 1); dirty(f); render(); });
    const text = button(mark.comment, () => { navigate(fileIndex, mark.page - 1); openEditor(mark, i); }); text.className = 'text';
    row.append(where, del, text);
    if (mark.sent) row.append(button('再送', () => { delete mark.sent; dirty(f); render(); }));
    return row;
  }));
  $('send').disabled = busy || (!files.some(x => x.marks.some(m => !m.sent)) && !$('comment').value.trim());
  $('resend').hidden = !f.marks.some(m => m.sent);
  for (const control of document.querySelectorAll('button')) {
    if (control.id !== 'send') control.disabled = busy || finished;
  }
  paint();
}
function closeEditor(commit = false) {
  if (commit && editor && $('comment').value.trim()) { saveEditor($('comment').value, 'typed'); return; }
  editor = null; $('editor').hidden = true; $('comment').value = ''; render();
}
function openEditor(target, index = null) {
  if (busy || finished) return;
  editor = { target: { ...target }, index };
  $('target').textContent = target.label;
  const item = page().items.find(x => x.id === target.itemId);
  $('parent').hidden = !item || !parentOf(page(), item);
  $('comment').value = index === null ? '' : target.comment;
  $('editor').hidden = false;
  $('comment').focus();
  render();
}
function saveEditor(text, input) {
  text = text.trim();
  if (!text || !editor) return;
  const f = current();
  const mark = { ...editor.target, page: pageIndex + 1, comment: text, input };
  if (editor.index === null) f.marks.push(mark);
  else { if (mark.comment !== f.marks[editor.index].comment || JSON.stringify(mark.box) !== JSON.stringify(f.marks[editor.index].box)) delete mark.sent; f.marks[editor.index] = mark; }
  editor = null; $('editor').hidden = true; $('comment').value = '';
  dirty(f); render();
}
function navigate(f, p) { closeEditor(true); fileIndex = f; pageIndex = p; $('stage').scrollTop = 0; render(); }
function step(n) {
  let f = fileIndex, p = pageIndex + n;
  if (p >= files[f].pages.length) { if (f === files.length - 1) return; f++; p = 0; }
  if (p < 0) { if (f === 0) return; f--; p = files[f].pages.length - 1; }
  navigate(f, p);
}
function point(e) { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * page().width / r.width, (e.clientY - r.top) * page().height / r.height]; }
canvas.onpointerdown = e => { if (busy || finished || e.button !== 0) return; const previous = editor?.target; closeEditor(true); drag = { start: point(e), x: e.clientX, y: e.clientY, previous }; canvas.setPointerCapture(e.pointerId); };
canvas.onpointermove = e => { if (drag) { drag.end = point(e); paint(); } };
canvas.onpointerup = e => {
  if (!drag) return;
  const d = drag; drag = null;
  const end = point(e);
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return openEditor(markFromArea(page(), boundsOf([d.start, end])));
  let item = hitTest(page(), ...d.start);
  if (item && d.previous?.itemId === item.id) item = parentOf(page(), item) || item;
  openEditor(markFromItem(page(), item, ...d.start, page().width / canvas.clientWidth));
};
canvas.onpointercancel = () => { drag = null; };
$('parent').onclick = () => {
  const item = page().items.find(x => x.id === editor.target.itemId);
  const parent = item && parentOf(page(), item);
  if (!parent) return;
  const text = $('comment').value;
  const target = markFromItem(page(), parent, 0, 0, page().width / canvas.clientWidth);
  if (editor.index !== null) { target.comment = current().marks[editor.index].comment; target.input = current().marks[editor.index].input; }
  openEditor(target, editor.index);
  $('comment').value = text;
};
$('close').onclick = () => closeEditor();
$('whole').onclick = () => { closeEditor(true); openEditor({ box: null, itemId: null, label: '整頁' }); };
$('previous').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('resend').onclick = () => { for (const m of current().marks) delete m.sent; dirty(current()); render(); };
$('phrases').replaceChildren(...PHRASES.map((phrase, i) => button(`${i + 1} ${phrase}`, () => saveEditor(phrase, 'phrase'))));
$('comment').oninput = () => { $('send').disabled = busy || (!files.some(x => x.marks.some(m => !m.sent)) && !$('comment').value.trim()); };
$('comment').onkeydown = e => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); saveEditor(e.target.value, 'typed'); }
  else if (!e.target.value && /^[1-6]$/.test(e.key) && !e.metaKey && !e.ctrlKey) { e.preventDefault(); saveEditor(PHRASES[Number(e.key) - 1], 'phrase'); }
};
async function submit() {
  if (busy || finished) return;
  closeEditor(true);
  if (!files.some(f => f.marks.some(m => !m.sent))) return;
  busy = true; render(); status('送出中');
  try {
    for (const f of files) {
      if (f.retry) { clearTimeout(f.retry); f.retry = null; }
      save(f);
      if (f.saving) await f.saving;
      if (f.savedVersion !== f.version) throw new Error('請先確認意見已存');
    }
    const plan = await request('/api/plan', { method: 'POST', json: { revs: files.map(f => f.rev) } });
    for (let f = 0; f < plan.files.length; f++) for (const shot of plan.files[f].shots) {
      const offscreen = document.createElement('canvas'); offscreen.width = shot.width; offscreen.height = shot.height;
      drawShot(offscreen.getContext('2d'), await tilesFor(f, shot.page - 1), shot, plan.files[f].marks);
      const blob = await new Promise(resolve => offscreen.toBlob(resolve, 'image/png'));
      const response = await fetch(`/api/shot/${encodeURIComponent(plan.planId)}/${encodeURIComponent(shot.name)}`, { method: 'PUT', headers: { 'X-Redpen-Token': token, 'Content-Type': 'image/png' }, body: blob });
      if (!response.ok) throw new Error(`截圖上傳失敗 (${response.status})`);
    }
    await request('/api/submit', { method: 'POST', json: { planId: plan.planId } });
    finished = true; status('已送出，可以關掉');
  } catch (error) { fail(error); }
  finally { busy = false; render(); if (finished) { $('send').disabled = true; $('whole').disabled = true; } }
}
$('send').onclick = submit;
$('cancel').onclick = async () => { try { await request('/api/cancel', { method: 'POST', json: {} }); finished = true; status('已取消，可以關掉'); } catch (e) { fail(e); } };
addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229 || finished || busy) return;
  const typing = e.target.matches('textarea,input');
  const cmd = e.metaKey || e.ctrlKey;
  if (e.key === 'Escape' && editor) { e.preventDefault(); closeEditor(); }
  else if (cmd && e.key === 'Enter') { e.preventDefault(); submit(); }
  else if (cmd && e.key.toLowerCase() === 'z' && (!typing || editor)) { e.preventDefault(); if (editor) closeEditor(); else if (current().marks.length) { current().marks.pop(); dirty(current()); render(); } }
  else if (!typing && (e.key === 'ArrowRight' || (e.key === 'ArrowDown' && ['pdf', 'pptx'].includes(current().kind)))) { e.preventDefault(); step(1); }
  else if (!typing && (e.key === 'ArrowLeft' || (e.key === 'ArrowUp' && ['pdf', 'pptx'].includes(current().kind)))) { e.preventDefault(); step(-1); }
  else if (!typing && e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); $('whole').click(); }
});
addEventListener('beforeunload', e => { if (!finished && (files.some(f => f.savedVersion !== f.version) || (editor && $('comment').value.trim()))) { e.preventDefault(); e.returnValue = ''; } });
function connectAlive() { alive = new AbortController(); fetch('/api/alive', { headers: { 'X-Redpen-Token': token }, signal: alive.signal }).catch(() => {}); }
addEventListener('pagehide', () => alive?.abort());
addEventListener('pageshow', e => { if (e.persisted && token) connectAlive(); });
addEventListener('resize', () => { if (files.length) paint(); });
async function start() {
  try {
    const code = new URLSearchParams(location.hash.slice(1)).get('c');
    if (code) { const session = await request('/api/session', { method: 'POST', json: { code } }); token = session.token; sessionStorage.setItem('redpen-token', token); history.replaceState(null, '', location.pathname); }
    const doc = await request('/api/doc');
    files = doc.files.map(f => ({ ...f, marks: f.marks || [], version: 0, savedVersion: 0, saving: null }));
    connectAlive(); status('已存'); render();
  } catch (error) { fail(error); }
}
start();

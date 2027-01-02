// 圈選畫面的層次與共用檔（DESIGN 第 13 節 C-168～C-175）。只用 Node，不開瀏覽器，不碰網路。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 網路在這個檔裡一律是錯的：logic 不該碰 fetch（測試前就換掉，之後任何呼叫都會丟錯）
globalThis.fetch = () => { throw new Error('logic 不該呼叫 fetch'); };
const { s, statusCode, commitEditor, undoLast, stepTarget, restRange, startPosition, giveIds, unsaved, canSend, draftMarks, snapshotOf, markSent, markUnavailable, resendAll, unsentCount, QUIET_CODES } = await import('../ui/logic/state.js');
const { createSync } = await import('../ui/logic/sync.js');

// redpen/ 的路徑：測試在副本裡跑也照副本的檔案
const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFile(path.join(root, file), 'utf8');
// 註解不算：名稱只在註解裡出現不影響依賴判斷（字串裡的 http:// 不在這裡剝，下面另外查）
const stripComments = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
const importsOf = src => [...stripComments(src).matchAll(/\bimport\s*\(?\s*['"]([^'"]+)['"]|\bfrom\s*['"]([^'"]+)['"]/g)].map(m => m[1] ?? m[2]);
const resolveFrom = (file, spec) => (spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)) : null);

// 兩層的檔用資料夾內容決定：資料夾裡多出的檔也在檢查之內（認不得的檔也算錯）
const listJs = async dir => (await readdir(path.join(root, dir))).filter(n => n.endsWith('.js')).map(n => `${dir}/${n}`);
const LOGIC = await listJs('ui/logic');
const VIEW = await listJs('ui/view');

// 依賴的層：logic、view、app（組裝）、io（電腦版的傳輸）、entry（入口）、core（共用塊）
const layerOf = file => {
  if (file.startsWith('ui/logic/')) return 'logic';
  if (file.startsWith('ui/view/')) return 'view';
  if (file === 'ui/app.js') return 'app';
  if (file === 'ui/io-http.js' || file === 'ui/io-shell.js') return 'io';
  if (file === 'ui/desktop.js' || file === 'ui/phone.js') return 'entry';
  if (file === 'core/core.js') return 'core';
  return null;
};
const MAY = { logic: ['logic', 'core'], view: ['logic', 'view', 'core'], app: ['logic', 'view', 'core'], io: [], core: [] };

// ---- C-168 logic 在沒有網頁的 Node 直接跑（fetch 已換成會丟錯） ----

const file = (name, pages, marks = []) => ({
  name, kind: 'html', warnings: [], rev: 1, restored: false, marks,
  pages: Array.from({ length: pages }, () => ({ width: 100, height: 100, items: [], tiles: [{ y: 0, height: 100 }] })),
});
function reset(files = []) {
  Object.assign(s, {
    files, fileIndex: 0, pageIndex: 0, editor: null, added: [], confirming: false, sentDone: false,
    wholePending: '', busy: false, finished: false, finishedKind: '', notice: null,
  });
}
const box = [1, 2, 3, 4];

test('C-168 logic 狀態代碼：已存、小框的字、超過上限、衝突、送出中、結束（次序照原來）', () => {
  reset([file('a.html', 2)]);
  assert.deepEqual(statusCode(''), { code: 'saved' });
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null };
  assert.deepEqual(statusCode('字'), { code: 'typed' });
  assert.deepEqual(statusCode('字'.repeat(2001)), { code: 'over_limit', count: 2001 });
  s.files[0].conflict = 'stale_page';
  assert.deepEqual(statusCode('字'), { code: 'stale_page' });
  s.files[0].conflict = null;
  s.busy = true;
  assert.deepEqual(statusCode(''), { code: 'busy' });
  s.busy = false;
  s.finished = true;
  s.finishedKind = 'cancelled';
  assert.deepEqual(statusCode(''), { code: 'cancelled' });
});

test('C-168 logic 小框的字成為一則：空字、沒有小框、超長都不動；改舊的保留已送出的標記（字沒變）', () => {
  reset([file('a.html', 2)]);
  s.editor = { target: { box, itemId: null, label: '段落' }, index: null };
  assert.equal(commitEditor('  第一則  ', 'typed'), true);
  const [m] = s.files[0].marks;
  assert.equal(m.comment, '第一則');
  assert.equal(m.page, 1);
  assert.deepEqual(m.box, box);
  assert.equal(s.added[0], m);
  assert.equal(commitEditor('   ', 'typed'), false);
  assert.equal(commitEditor('字'.repeat(2001), 'typed'), false);
  assert.equal(s.files[0].marks.length, 1);
  m.sent = true;
  s.editor = { target: { box, itemId: null, label: '段落' }, index: 0 };
  assert.equal(commitEditor('第一則', 'typed'), true);
  assert.equal(s.files[0].marks[0].sent, true, '字沒變、框沒變：還是已送出');
  assert.equal(commitEditor('改了', 'typed'), true);
  assert.equal(s.files[0].marks[0].sent, undefined, '改了就要再送');
});

test('C-168 logic 撤銷只撤這次新加、還在的一則；送過的不動', () => {
  reset([file('a.html', 1, [{ page: 1, box: null, itemId: null, label: '整頁', comment: '舊', input: 'typed', sent: true }])]);
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null };
  commitEditor('新', 'typed');
  assert.equal(undoLast(), true);
  assert.deepEqual(s.files[0].marks.map(m => m.comment), ['舊']);
  assert.equal(undoLast(), false);
});

test('C-168 logic 換頁的目標、還沒有意見的頁、開始位置', () => {
  reset([file('a.html', 2), file('b.html', 2)]);
  s.fileIndex = 0; s.pageIndex = 1;
  assert.deepEqual(stepTarget(1), [1, 0], '跨檔往後');
  s.fileIndex = 1; s.pageIndex = 1;
  assert.equal(stepTarget(1), null, '最後一頁往後是 null');
  s.fileIndex = 0; s.pageIndex = 0;
  assert.equal(stepTarget(-1), null, '第一頁往前是 null');

  assert.deepEqual(restRange(), { first: 1, total: 4 });
  s.files[0].marks.push({ page: 2, box: null, itemId: null, label: '整頁', comment: 'x', input: 'typed' });
  assert.deepEqual(restRange(), { first: 3, total: 4 });
  s.files[1].marks.push({ page: 2, box: null, itemId: null, label: '整頁', comment: 'y', input: 'typed' });
  assert.equal(restRange(), null);

  reset([file('a.html', 3)]);
  assert.deepEqual(startPosition(), { fileIndex: 0, pageIndex: 0 }, '沒有送過的：第一頁');
  s.files[0].marks.push({ page: 1, box: null, itemId: null, label: '整頁', comment: 'x', input: 'typed', sent: true });
  assert.deepEqual(startPosition(), { fileIndex: 0, pageIndex: 1 }, '送過的在第一頁：停在下一頁');
  s.files[0].marks[0].page = 3;
  assert.deepEqual(startPosition(), { fileIndex: 0, pageIndex: 2 }, '已是最後一頁：停在它');
});

test('C-173 意見 id：載入的意見已帶 m1，再新增一則，兩則 id 不同', () => {
  s.seq = 0;   // 從 m1 起給，正好撞上載入的那一個
  reset([file('a.html', 1, [{ page: 1, comment: '載入', id: 'm1' }])]);
  s.editor = { target: { box, itemId: null, label: '段落' }, index: null };
  commitEditor('新的', 'typed');
  const [old, added] = s.files[0].marks;
  assert.equal(old.id, 'm1');
  assert.notEqual(added.id, 'm1');
  assert.notEqual(added.id, old.id);
});

test('C-173 意見 id：畫面新增時給，改的時候保留，載入時沒有的補上、有的不換', () => {
  reset([file('a.html', 1, [{ page: 1, comment: '有 id', id: 'keep' }, { page: 1, comment: '沒 id' }])]);
  giveIds(s.files[0].marks);
  assert.equal(s.files[0].marks[0].id, 'keep');
  assert.ok(s.files[0].marks[1].id && s.files[0].marks[1].id !== 'keep');
  s.editor = { target: { box, itemId: null, label: '段落' }, index: null };
  commitEditor('新的', 'typed');
  const added = s.files[0].marks[2];
  assert.ok(added.id && added.id !== 'keep');
  s.editor = { target: { box, itemId: null, label: '段落' }, index: 2 };
  commitEditor('改過', 'typed');
  assert.equal(s.files[0].marks[2].id, added.id, '改的時候 id 不變');
});

test('C-168 logic 未存與能不能送：只看版號與小框的字', () => {
  reset([file('a.html', 1)]);
  const f = s.files[0];
  f.version = 1; f.savedVersion = 0;
  assert.equal(unsaved(''), true);
  assert.equal(canSend(''), false, '沒有未送出的意見、小框也沒字：不能送');
  f.version = 0; f.savedVersion = 0;
  assert.equal(unsaved(''), false);
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null };
  assert.equal(unsaved('字'), true, '小框的字還沒存也算未存');
  s.finished = true;
  assert.equal(unsaved('字'), false, '結束後不再問');
});

// ---- C-174 草稿存檔：logic 只靠參數（存、通知、計時器）----

test('C-174 草稿存檔：成功標已存、存不到用計時器 1500 ms 重試、衝突停下、bad_request 標被拒、送出前三次不行丟 unsaved', async () => {
  const errors = [];
  const timers = [];
  const timer = { set: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clear: () => {} };
  const sync = createSync({
    saveDraft: async (index, marks, rev) => {
      if (errors.length) throw errors.shift();
      return { rev: rev + 1 };
    },
    notify: () => {},
    timer,
  });
  const fresh = () => {
    reset([file('a.html', 1)]);
    const f = s.files[0];
    f.index = 0; f.version = 1; f.savedVersion = 0; f.rev = 1; f.marks = [];
    return f;
  };
  const fail = code => Object.assign(new Error(code), { code });

  let f = fresh();
  await sync.save(f);
  assert.equal(f.savedVersion, 1);
  assert.equal(f.rev, 2, '版號跟著回來的 rev 走');
  assert.equal(f.failing, false);

  f = fresh();
  errors.push(fail('internal'));
  await sync.save(f);
  assert.equal(f.failing, true);
  assert.equal(timers.at(-1).ms, 1500);
  timers.at(-1).fn();
  await f.saving;
  assert.equal(f.savedVersion, 1, '計時器觸發後重送成功');
  assert.equal(f.failing, false);

  f = fresh();
  errors.push(fail('stale_page'));
  await sync.save(f);
  assert.equal(f.conflict, 'stale_page');
  await assert.rejects(sync.settle(f), { code: 'stale_page' });

  f = fresh();
  errors.push(fail('bad_request'));
  await sync.save(f);
  assert.equal(f.rejected, true, '不是網路問題，不重試');

  f = fresh();
  for (let i = 0; i < 5; i++) errors.push(fail('internal'));
  await assert.rejects(sync.settle(f), { code: 'unsaved' });
});

// ---- C-169 依賴方向（由外往內）----

test('C-169 依賴方向：logic 只 import logic 與 core；view 不 import io、app、入口；app 不 import io 與入口', async () => {
  const files = [...LOGIC, ...VIEW, 'ui/app.js', 'core/core.js'];
  for (const f of files) {
    const from = layerOf(f);
    assert.ok(from, `${f} 不在任何層裡`);
    for (const spec of importsOf(await read(f))) {
      const target = resolveFrom(f, spec);
      assert.ok(target, `${f} import ${spec}：只允許相對路徑`);
      const to = layerOf(target);
      assert.ok(to, `${f} import ${target}：不認得的檔`);
      assert.ok(MAY[from].includes(to), `${f}（${from}）不可 import ${target}（${to}）`);
    }
  }
  for (const f of ['ui/io-http.js']) assert.deepEqual(importsOf(await read(f)), [], 'io 不 import 畫面的檔');
});

// ---- C-170 logic 不碰 DOM、網路、計時器、量尺寸（註解不算）----

const FORBIDDEN = /\b(document|window|fetch|sessionStorage|localStorage|location|visualViewport|addEventListener|requestAnimationFrame|cancelAnimationFrame|setTimeout|clearTimeout|getBoundingClientRect|dataset|innerWidth|innerHeight)\b|\b(client|offset|scroll|inner)[A-Z]\w*/;

test('C-170 logic 沒有 document、window、fetch、sessionStorage、location、visualViewport、addEventListener、requestAnimationFrame、計時器與量尺寸的名稱', async () => {
  for (const f of LOGIC) {
    const hit = stripComments(await read(f)).match(FORBIDDEN);
    assert.equal(hit, null, `${f} 含 ${hit?.[0]}`);
  }
});

// ---- C-171、C-172 共用檔（手機會一起拷）----

const SHARED = JSON.parse(await read('ui/shared-files.json'));
const BANNED = [
  ['fetch', /\bfetch\b/],
  ['eval', /\beval\s*\(/],
  ['new Function', /\bnew\s+Function\b/],
  ['Function(', /\bFunction\s*\(/],
  ['動態 import(', /\bimport\s*\(/],
  ['XMLHttpRequest', /XMLHttpRequest/],
  ['WebSocket', /WebSocket/],
  ['sendBeacon', /sendBeacon/],
  ['localStorage', /localStorage/],
  ['innerHTML', /innerHTML/],
  ['insertAdjacentHTML', /insertAdjacentHTML/],
];
const URL_RE = /https?:\/\/|wss?:\/\//;

test('C-171 共用檔限制 fetch（io-shell.js 只准取 images/）、eval、Function(（含 new）、動態 import(、innerHTML、insertAdjacentHTML、外部網址（http、https、ws、wss）', async () => {
  for (const f of SHARED) {
    const src = await read(f);
    for (const [name, re] of BANNED) {
      if (name === 'fetch' && f === 'ui/io-shell.js') continue;
      assert.doesNotMatch(stripComments(src), re, `${f} 含 ${name}`);
    }
    assert.doesNotMatch(src, URL_RE, `${f} 含外部網址`);
  }
});

test('C-172 共用清單：檔都在；清單內的 import 都在清單裡；logic、view、app、core 都在清單裡', async () => {
  for (const f of SHARED) await read(f);
  for (const f of SHARED) {
    for (const spec of importsOf(await read(f))) {
      const target = resolveFrom(f, spec);
      assert.ok(target && SHARED.includes(target), `${f} import ${spec}（${target}）不在清單裡`);
    }
  }
  const viewFiles = (await readdir(path.join(root, 'ui/view'))).map(n => `ui/view/${n}`).filter(n => n.endsWith('.js'));
  const logicFiles = (await readdir(path.join(root, 'ui/logic'))).map(n => `ui/logic/${n}`).filter(n => n.endsWith('.js'));
  for (const f of [...viewFiles, ...logicFiles, 'ui/app.js', 'core/core.js']) assert.ok(SHARED.includes(f), `${f} 沒在清單裡`);
});

// ---- 單檔行數（完成判準）----

test('C-175 畫面的每個檔不超過 300 行', async () => {
  const names = [
    'ui/app.js', 'ui/desktop.js', 'ui/io-http.js',
    ...(await readdir(path.join(root, 'ui/logic'))).map(n => `ui/logic/${n}`),
    ...(await readdir(path.join(root, 'ui/view'))).map(n => `ui/view/${n}`),
  ].filter(n => n.endsWith('.js'));
  for (const f of names) {
    const lines = (await read(f)).split('\n').length;
    assert.ok(lines <= 300, `${f} 有 ${lines} 行`);
  }
});

// ---- C-210 到 C-215 不掉字：暫存的清單、小框的 id、停打計時、取消與確定、存不到（純 Node，計時器用假的）----

// 假計時器：記下每次排的時間，測試自己決定哪一個到了
function fakeTimer() {
  const timers = [];
  const cleared = [];
  // fire：瀏覽器不會觸發已清掉的計時器，這裡也一樣（清掉的就不動）
  const fire = id => { const t = timers.find(x => x.id === id); if (t && !cleared.includes(id)) t.fn(); };
  return {
    timers,
    cleared,
    fire,
    firePending: ms => { const t = timers.filter(x => x.ms === ms && !cleared.includes(x.id)).at(-1); if (t) fire(t.id); return Boolean(t); },
    set: (fn, ms) => { timers.push({ fn, ms, id: timers.length + 1 }); return timers.length; },
    clear: id => { if (id) cleared.push(id); },
  };
}
const draftFile = marks => {
  reset([file('a.html', 1, marks)]);
  const f = s.files[0];
  Object.assign(f, { index: 0, version: 0, savedVersion: 0, rev: 1 });
  return f;
};

test('C-210 暫存的清單：新的加在後面、改舊的換掉，都是複本（f.marks 不動）；空字是原清單；超過 2000 字存前 2000 字；改了字才去掉「已送出」', () => {
  const f = draftFile([{ id: 'm1', page: 1, box: null, itemId: null, label: '整頁', comment: '舊', input: 'typed', sent: true }]);
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm9' };
  const added = draftMarks(f, ' 新 ');
  assert.deepEqual(added.map(m => m.comment), ['舊', '新'], '新的加在後面');
  assert.equal(added[1].id, 'm9', '用開框時給的 id');
  assert.equal(f.marks.length, 1, '畫面清單不動');
  assert.equal(draftMarks(f, '   '), f.marks, '空字：原清單');
  assert.equal([...draftMarks(f, '字'.repeat(2500))[1].comment].length, 2000, '超過上限存前 2000 字');

  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: 0, id: null };
  assert.equal(draftMarks(f, '舊')[0].sent, true, '字沒變：還是已送出');
  const changed = draftMarks(f, '改了');
  assert.equal(changed[0].comment, '改了');
  assert.equal(changed[0].id, 'm1', '改舊的沿用 id');
  assert.equal(changed[0].sent, undefined, '字變了：不再算已送出');
  assert.equal(f.marks[0].comment, '舊', '原清單不動');
});

test('C-211 小框的 id 在開框時給：暫存與確定同一個；沒給 id 時第一次用到才補，之後不換', () => {
  const f = draftFile([]);
  s.editor = { target: { box, itemId: null, label: '段落' }, index: null, id: 'm7' };
  assert.equal(draftMarks(f, '甲')[0].id, 'm7');
  assert.equal(commitEditor('甲', 'typed'), true);
  assert.equal(f.marks[0].id, 'm7', '確定：同一個 id');

  const g = draftFile([]);
  s.editor = { target: { box, itemId: null, label: '段落' }, index: null };
  const guess = draftMarks(g, '乙')[0].id;
  assert.ok(guess, '沒給 id 也要有');
  commitEditor('乙', 'typed');
  assert.equal(g.marks[0].id, guess, '之後確定用的還是同一個');
});

test('C-212 打字暫存：停 1 秒存一次、一直打最多 2 秒存一次，存的是暫存那則、畫面清單不動；沒開 saveWhileTyping 不排計時器', async () => {
  const f = draftFile([]);
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm1' };
  const timer = fakeTimer();
  const saved = [];
  const sync = createSync({
    saveDraft: async (index, marks, rev) => { saved.push(marks); return { rev: rev + 1 }; },
    notify: () => {}, timer, snapshot: g => draftMarks(g, '打到一半'), saveWhileTyping: true,
  });
  sync.typing(f);
  assert.deepEqual(timer.timers.map(t => t.ms), [1000, 2000], '停 1 秒；一直打最多 2 秒');
  sync.typing(f);
  assert.deepEqual(timer.timers.slice(2).map(t => t.ms), [1000], '還在打：停打計時器重來，最長計時器不再排');
  assert.deepEqual(timer.cleared, [1], '舊的停打計時器收掉');
  const pending = (timer.timers[2].fn(), f.saving);
  await pending;
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].map(m => m.comment), ['打到一半'], '存的是暫存那則');
  assert.equal(f.marks.length, 0, '畫面清單不動');

  const quiet = fakeTimer();
  createSync({ saveDraft: async () => ({ rev: 2 }), notify: () => {}, timer: quiet }).typing(f);
  assert.equal(quiet.timers.length, 0, '沒開 saveWhileTyping：不排計時器');
});

test('C-213 取消：停打存過暫存才把原清單再存一次；確定（dirty）收掉還在等的暫存計時器；沒存過暫存的取消不多存', async () => {
  const f = draftFile([]);
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm1' };
  const timer = fakeTimer();
  const saved = [];
  const sync = createSync({
    saveDraft: async (index, marks, rev) => { saved.push(marks.length); return { rev: rev + 1 }; },
    notify: () => {}, timer, snapshot: g => draftMarks(g, '打到一半'), saveWhileTyping: true,
  });
  sync.typing(f);
  const pending = (timer.timers[0].fn(), f.saving);
  await pending;
  assert.deepEqual(saved, [1], '停打存了暫存');
  s.editor = null;
  sync.abandon(f);
  const again = f.saving;
  await again;
  assert.deepEqual(saved, [1, 0], '取消：原清單（0 則）再存一次');

  sync.abandon(f);
  assert.equal(saved.length, 2, '已經存回原清單：不再多存');

  sync.typing(f);
  s.editor = null;
  sync.dirty(f);
  assert.ok(timer.cleared.includes(timer.timers.at(-1).id) && timer.cleared.includes(timer.timers.at(-2).id), '確定：停打與最長的計時器都收掉');
  await f.saving;
});

test('C-214 暫存存不到或衝突：小框的字與畫面清單都不動，不掉字', async () => {
  const f = draftFile([]);
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm1' };
  const timer = fakeTimer();
  const fail = code => Object.assign(new Error(code), { code });
  let next = 'internal';
  const sync = createSync({
    saveDraft: async () => { throw fail(next); },
    notify: () => {}, timer, snapshot: g => draftMarks(g, '別掉'), saveWhileTyping: true,
  });
  sync.typing(f);
  const first = (timer.timers[0].fn(), f.saving);
  await first;
  assert.equal(f.failing, true, '存不到：排重試');
  assert.equal(timer.timers.at(-1).ms, 1500);
  assert.equal(f.marks.length, 0);
  assert.ok(s.editor, '小框還開著');

  next = 'stale_page';
  const second = (timer.timers.at(-1).fn(), f.saving);
  await second;
  assert.equal(f.conflict, 'stale_page', '衝突：停下');
  assert.equal(f.marks.length, 0, '畫面清單不動');
  assert.ok(s.editor, '小框還開著，字還在');
});

test('C-215 deps 不再有 dirty：view 與 app 都走 deps.sync.dirty', async () => {
  for (const f of [...VIEW, 'ui/app.js']) {
    assert.doesNotMatch(stripComments(await read(f)), /deps\.dirty\b/, `${f} 還在呼叫 deps.dirty`);
  }
  assert.doesNotMatch(stripComments(await read('ui/view/deps.js')), /\bdirty\b/, 'deps 不再帶 dirty');
});

// ---- C-223 到 C-225 追加：沒開暫存時送出的永遠是畫面清單；送出的是暫存與否由存檔迴圈記下；超限的截斷複本取消後還原 ----

test('C-223 沒開 saveWhileTyping 也沒開 commitOnHidden：存檔（含重試）送的清單永遠是畫面上的清單，未確定的字不外送；開了同一情境會外送（對照）', async () => {
  const fail = code => Object.assign(new Error(code), { code });
  for (const drafting of [false, true]) {
    const f = draftFile([]);
    const timer = fakeTimer();
    const sent = [];
    let next = 'internal';
    const sync = createSync({
      saveDraft: async (index, marks, rev) => {
        sent.push(marks.map(m => m.comment));
        if (next) { const code = next; next = null; throw fail(code); }
        return { rev: rev + 1 };
      },
      notify: () => {}, timer, snapshot: g => snapshotOf(g, '未確定', drafting),
    });
    sync.dirty(f);                       // 第一次存失敗，排重試
    await f.saving;
    assert.equal(f.failing, true);
    s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm1' };   // 小框開著、字還沒確定
    timer.timers.at(-1).fn();            // 重試
    await f.saving;
    if (drafting) assert.deepEqual(sent.at(-1), ['未確定'], '對照：開了暫存，重試會送出未確定的字');
    else assert.deepEqual(sent.flat(), [], '沒開：重試送的是畫面清單（空），沒有未確定的字');
    s.editor = null;
  }
});

test('C-224 存檔迴圈記下這次送的是不是暫存：重試送出暫存後取消，原清單再存一次；送的是畫面清單就不多存', async () => {
  const fail = code => Object.assign(new Error(code), { code });
  const f = draftFile([]);
  const timer = fakeTimer();
  const saved = [];
  let next = 'internal';
  const sync = createSync({
    saveDraft: async (index, marks, rev) => {
      if (next) { const code = next; next = null; throw fail(code); }
      saved.push(marks.length);
      return { rev: rev + 1 };
    },
    notify: () => {}, timer, snapshot: g => snapshotOf(g, '打到一半', true),
  });
  sync.dirty(f);                         // 小框沒開：送出畫面清單，失敗排重試
  await f.saving;
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm1' };
  timer.timers.at(-1).fn();              // 重試時小框開著：送出暫存那則
  await f.saving;
  assert.deepEqual(saved, [1], '重試送的是暫存');
  assert.equal(f.drafted, true, '記下：這次送的不是畫面清單');
  s.editor = null;
  sync.abandon(f);                       // 取消
  await f.saving;
  assert.deepEqual(saved, [1, 0], '取消：原清單再存一次');
  assert.equal(f.drafted, false);
  sync.abandon(f);
  assert.deepEqual(saved, [1, 0], '最後送的是畫面清單：不多存');
});

test('C-225 超過上限存的是截到 2000 字的複本；之後取消，原清單再存一次', async () => {
  const f = draftFile([]);
  const timer = fakeTimer();
  const saved = [];
  const sync = createSync({
    saveDraft: async (index, marks, rev) => { saved.push(marks.map(m => [...m.comment].length)); return { rev: rev + 1 }; },
    notify: () => {}, timer, snapshot: g => snapshotOf(g, '字'.repeat(2001), true),
  });
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm1' };
  sync.dirty(f);                         // 轉背景或 flush 超過上限：存截斷的複本，框留著
  await f.saving;
  assert.deepEqual(saved, [[2000]], '存的是 2000 字的複本');
  assert.equal(s.editor !== null, true, '框留著');
  s.editor = null;
  sync.abandon(f);
  await f.saving;
  assert.deepEqual(saved, [[2000], []], '取消：原清單（0 則）再存一次');
});

// ---- C-227 追加 2：取消無條件收掉停打計時器（還沒暫存過也收）；取消後開下一框、跨檔，舊計時器都不提前存 ----

test('C-227 取消：停打計時器一律收掉；還沒暫存過就不存；取消後開下一框，舊計時器不提前暫存；跨檔也一樣', async () => {
  reset([file('a.html', 1), file('b.html', 1)]);
  const [f, g] = s.files;
  Object.assign(f, { index: 0, version: 0, savedVersion: 0, rev: 1, marks: [] });
  Object.assign(g, { index: 1, version: 0, savedVersion: 0, rev: 1, marks: [] });
  let box = '';
  const timer = fakeTimer();
  const saved = [];
  const sync = createSync({
    saveDraft: async (index, marks, rev) => { saved.push({ index, comments: marks.map(m => m.comment) }); return { rev: rev + 1 }; },
    notify: () => {}, timer, snapshot: h => snapshotOf(h, box, true), saveWhileTyping: true,
  });

  // A：打了字（計時器排著），還沒暫存過就取消：計時器收掉，觸發也不存
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm1' };
  box = '甲';
  sync.typing(f);
  assert.equal(timer.timers.length, 2, '停打與最長的計時器都排了');
  s.editor = null; box = '';
  sync.abandon(f);
  assert.deepEqual(timer.cleared, [1, 2], '取消：兩個計時器都收掉');
  timer.fire(1); timer.fire(2);
  assert.deepEqual(saved, [], '沒暫存過就取消：不存，舊計時器也不動');

  // B：取消後馬上開下一框（同一檔），舊計時器不會把新框的字提前存
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm2' };
  box = '第二';
  timer.fire(1); timer.fire(2);
  assert.deepEqual(saved, [], '新框的字還沒打完時，舊計時器不存');

  // C：跨檔：A 檔的計時器還在時換到 B 檔開框，A 檔的舊計時器不存到 A，B 檔照自己的計時器存
  sync.typing(f);                       // 讓 A 檔的計時器排著（取消後又打）
  s.editor = null; box = '';
  sync.abandon(f);                      // 在 A 檔取消
  s.fileIndex = 1;
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm3' };
  box = '第三';
  sync.typing(g);
  timer.fire(3); timer.fire(4);         // A 檔的計時器（上面取消時收掉了）
  assert.deepEqual(saved, [], 'A 檔舊計時器不動');
  timer.firePending(1000);              // B 檔的停打計時器
  await g.saving;
  assert.deepEqual(saved, [{ index: 1, comments: ['第三'] }], '只有 B 檔照自己的計時器存了暫存');
});

// ---- C-231 追加 3：空字（清空）收計時器；還沒暫存過就不存；暫存在途時清空，最後送的是原清單 ----

test('C-231 清空：第一次暫存前不存、沒有待觸發的計時器；暫存在途時清空，最後送的是原清單', async () => {
  reset([file('a.html', 1)]);
  const f = s.files[0];
  Object.assign(f, { index: 0, version: 0, savedVersion: 0, rev: 1, marks: [] });
  let box = '';
  const timer = fakeTimer();
  const saved = [];
  const sync = createSync({
    saveDraft: async (index, marks, rev) => { saved.push(marks.length); return { rev: rev + 1 }; },
    notify: () => {}, timer, snapshot: g => snapshotOf(g, box, true), saveWhileTyping: true,
  });
  const pendingTimers = () => timer.timers.filter(t => !timer.cleared.includes(t.id));

  // A：打了字、還沒暫存就清空：收計時器，不存
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm1' };
  box = '甲';
  sync.typing(f);
  box = '';
  sync.abandon(f);                       // 視圖在空字時呼叫
  assert.deepEqual(saved, [], '第一次暫存前清空：0 次存檔');
  assert.deepEqual(pendingTimers(), [], '沒有待觸發的計時器');

  // B：暫存在途時清空：在途的那次回來後，最後送的是原清單（0 則）
  const sent = [];
  const release = [];
  const sync2 = createSync({
    saveDraft: (index, marks, rev) => new Promise(resolve => { sent.push(marks.length); release.push(() => resolve({ rev: rev + 1 })); }),
    notify: () => {}, timer: fakeTimer(), snapshot: g => snapshotOf(g, box, true), saveWhileTyping: true,
  });
  s.editor = { target: { box: null, itemId: null, label: '整頁' }, index: null, id: 'm2' };
  box = '乙';
  sync2.typing(f);
  // 讓暫存在途：直接送一次暫存（和計時器到了一樣）
  sync2.dirty(f);
  assert.deepEqual(sent, [1], '暫存在途');
  box = '';
  sync2.abandon(f);                      // 清空：已在途，要再存回原清單
  release[0]();
  await new Promise(resolve => setImmediate(resolve));   // 讓在途的那次回來、接著送第二次（不是等時間）
  assert.equal(release.length, 2, '接著送第二次');
  release[1]();
  await f.saving;
  assert.deepEqual(sent, [1, 0], '最後送的是原清單');
});

test('C-275/C-276/C-278/C-279/C-280 logic：markSent、canSend、markUnavailable、resendAll、tileLoading', async () => {
  const f1 = file('a.html', 2, [
    { page: 1, box: null, itemId: null, label: '整頁', comment: '一', input: 'typed' },
    { page: 2, box: null, itemId: null, label: '整頁', comment: '二', input: 'typed' },
  ]);
  f1.pages[0].unavailable = '這頁不能圈';
  const f2 = file('b.html', 1, [
    { page: 1, box: null, itemId: null, label: '整頁', comment: '三', input: 'typed' },
  ]);
  reset([f1, f2]);

  assert.equal(markUnavailable(f1, f1.marks[0]), true);
  assert.equal(markUnavailable(f1, f1.marks[1]), false);
  assert.equal(unsentCount(), 2, '不可圈頁不計入 unsentCount');

  markSent([{ f: 0, i: 1 }]);
  assert.equal(f1.marks[0].sent, undefined, '不可圈頁就算不在 left 也不標 sent');
  assert.equal(f1.marks[1].sent, undefined, '在 left 的不標 sent');
  assert.equal(f2.marks[0].sent, true, '不在 left 的標 sent');

  reset([f1]);
  f1.marks[0].sent = true;
  f1.marks[1].sent = true;
  resendAll();
  assert.equal(f1.marks[0].sent, true, '不可圈頁的 resendAll 要跳過');
  assert.equal(f1.marks[1].sent, undefined, '可圈頁的 resendAll 要清掉 sent');

  f1.marks[1].sent = true;
  assert.equal(unsentCount(), 0);
  assert.equal(canSend(''), false, '只剩不可圈頁有未送意見時不能送');

  delete f1.marks[1].sent;
  s.sentLocked = '已鎖';
  assert.equal(canSend(''), false, 'sentLocked 時不能送');
  assert.deepEqual(statusCode(''), { code: 'locked', message: '已鎖' });
  s.sentLocked = '';

  s.docNotice = '測試說明';
  const sync = createSync({
    saveDraft: async (_i, _m, rev) => ({ rev: rev + 1 }),
    notify: () => {}, timer: fakeTimer(), snapshot: g => g.marks, saveWhileTyping: false,
  });
  await sync.save(f1);
  assert.equal(s.docNotice, '測試說明', 'saveDraft 成功不清掉 docNotice');

  assert.ok(QUIET_CODES.includes('tile_loading'), 'tile_loading 在 QUIET_CODES');
  s.tileLoading = true;
  assert.deepEqual(statusCode(''), { code: 'tile_loading' });
  s.notice = { code: 'submit_failed', message: 'fail' };
  assert.equal(statusCode('').code, 'notice', 'notice 優先於 tile_loading');
  s.notice = null;
  s.tileLoading = false;
});


test('C-290 共用入口、安全通道與 CSP', async () => {
  for (const f of ['ui/io-shell.js', 'ui/phone.js', 'ui/phone.html']) assert.ok(SHARED.includes(f), f);
  const src = stripComments(await read('ui/io-shell.js'));
  assert.equal((src.match(/\bfetchImpl\s*\(/g) || []).length, 1);
  assert.match(src, /fetchImpl\(\s*['"]images\/['"]\s*\+/);
  assert.equal((src.match(/\bfetch\b/g) || []).length, 1);
  const html = await read('ui/phone.html');
  assert.match(html, /default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(html, /(?:src|href)=["'](?:https?:|\/\/)/i);
});
test('C-291 殼接頭與入口依賴及行數', async () => {
  assert.deepEqual(importsOf(await read('ui/io-shell.js')), []);
  assert.deepEqual(importsOf(await read('ui/phone.js')).sort(), ['./app.js', './io-shell.js']);
  for (const f of [...LOGIC, ...VIEW, 'ui/app.js']) for (const dep of importsOf(await read(f))) {
    assert.ok(!['ui/io-shell.js', 'ui/phone.js'].includes(resolveFrom(f, dep)), f);
  }
  for (const f of ['ui/io-shell.js', 'ui/phone.js', 'ui/phone.html']) assert.ok((await read(f)).split('\n').length <= 300, f);
});
test('C-292 兩個入口的 body 一致', async () => {
  const body = s => s.match(/<body>([\s\S]*?)<\/body>/i)[1].trim();
  assert.equal(body(await read('ui/phone.html')), body(await read('ui/index.html')));
});

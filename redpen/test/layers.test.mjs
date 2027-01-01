// 圈選畫面的層次與共用檔（DESIGN 第 13 節 C-168～C-175）。只用 Node，不開瀏覽器，不碰網路。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 網路在這個檔裡一律是錯的：logic 不該碰 fetch（測試前就換掉，之後任何呼叫都會丟錯）
globalThis.fetch = () => { throw new Error('logic 不該呼叫 fetch'); };
const { s, statusCode, commitEditor, undoLast, stepTarget, restRange, startPosition, giveIds, unsaved, canSend } = await import('../ui/logic/state.js');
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
  if (file === 'ui/io-http.js') return 'io';
  if (file === 'ui/desktop.js') return 'entry';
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
  ['innerHTML', /innerHTML/],
  ['insertAdjacentHTML', /insertAdjacentHTML/],
];
const URL_RE = /https?:\/\/|wss?:\/\//;

test('C-171 共用檔不含 fetch、eval、Function(（含 new）、動態 import(、innerHTML、insertAdjacentHTML、外部網址（http、https、ws、wss）', async () => {
  for (const f of SHARED) {
    const src = await read(f);
    for (const [name, re] of BANNED) assert.doesNotMatch(stripComments(src), re, `${f} 含 ${name}`);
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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createShellIo } from '../ui/io-shell.js';

const mark = (id = 'a', extra = {}) => ({ id, page: 1, itemId: null, box: [1, 2, 3, 4], label: '框', comment: '文字', input: 'typed', ...extra });
const image = (n, extra = {}) => ({ n, width: 1000, height: 1000, marks: [], ...extra });
function setup(images = [image(1), image(2)], result = 16000) {
  let seq = 0; const messages = [], timers = new Map(), paths = [];
  const host = { postMessage: s => messages.push(JSON.parse(s)) };
  const timer = { set(fn, ms) { const id = ++seq; timers.set(id, { fn, ms }); return id; }, clear: id => timers.delete(id) };
  const io = createShellIo(host, { timer, makeRid: () => `r${++seq}`, fetchImpl: async path => { paths.push(path); return { ok: true, blob: async () => 'blob' }; } });
  const deliver = data => host.onmessage({ data: typeof data === 'string' ? data : JSON.stringify(data) });
  const reply = (msg, extra = {}) => deliver({ v: 1, type: 'receipt', rid: msg.rid, ok: true, ...extra });
  const fire = ms => { const t = [...timers.values()].find(t => t.ms === ms); assert.ok(t, `timer ${ms}`); t.fn(); };
  async function load() { const p = io.load(), hello = messages.at(-1); await deliver({ v: 1, type: 'init', rid: hello.rid, session: 'session', input: { images }, limits: { result }, notice: '注意' }); return p; }
  return { io, host, messages, deliver, reply, fire, load, paths };
}
const turn = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test('C-283 hello、init、圖片、取消與空操作', async () => {
  const x = setup([image(1), image(2, { width: undefined })]);
  const doc = await x.load();
  assert.equal(x.messages[0].handlesBack, true); assert.equal(x.messages[0].handlesClose, true);
  assert.equal(doc.notice, '注意'); assert.equal(doc.files[1].pages[0].unavailable, '讀不到圖片尺寸');
  assert.equal(await x.io.tile(0, 0, 0), 'blob'); assert.deepEqual(x.paths, ['images/1']);
  const n = x.messages.length; x.io.close(); x.io.resume(); assert.equal(x.messages.length, n);
  const p = x.io.cancel(); assert.deepEqual(x.messages.at(-1).data, { cancelled: true, files: [] }); await x.reply(x.messages.at(-1)); await p;
  await assert.rejects(createShellIo(undefined).load());
  const y = setup(); const waiting = y.io.load(); y.fire(10000); await assert.rejects(waiting, { code: 'timeout' });
  const z = setup([]); await assert.rejects(z.load(), { code: 'bad_request' });
});
test('C-284 整份 state、回執配對、逾時及失敗不送結果', async () => {
  const x = setup(); await x.load();
  const p = x.io.saveDraft(0, [mark()], 0); await turn(); const first = x.messages.at(-1);
  assert.equal(first.data.files.length, 2); assert.equal(first.data.files[0].marks[0].sent, false);
  x.fire(5000); await assert.rejects(p, { code: 'timeout' });
  const second = x.io.saveDraft(1, [mark('b')], 0); await turn(); const current = x.messages.at(-1); assert.notEqual(current.rid, first.rid);
  await x.reply(first); let done = false; second.then(() => { done = true; }); await turn(); assert.equal(done, false);
  await x.reply(current); await second;
  const third = x.io.saveDraft(0, [mark('c')], 1); await turn(); await x.reply(x.messages.at(-1), { ok: false, code: 'stale' }); await assert.rejects(third, { code: 'taken_over' });
  const submission = x.io.submit(); await turn(); await x.reply(x.messages.at(-1), { ok: false, code: 'bad_message' }); await assert.rejects(submission, { code: 'bad_request' });
  assert.equal(x.messages.filter(m => m.type === 'result').length, 0);
});
test('C-284 在途改動合併最新的整份', async () => {
  const x = setup([image(1), image(2), image(3)]); await x.load(); const p = x.io.saveDraft(0, [mark('a')], 0); await turn();
  const q = x.io.saveDraft(1, [mark('b')], 0); const r = x.io.saveDraft(2, [mark('c')], 0); await x.reply(x.messages.at(-1)); await p; await turn();
  assert.equal(x.messages.at(-1).data.files[1].marks[0].id, 'b');
  assert.equal(x.messages.at(-1).data.files[2].marks[0].id, 'c');
  await x.reply(x.messages.at(-1)); await q; await turn(); await x.reply(x.messages.at(-1)); await r;
});
test('C-285 向量、座標、字元與缺尺寸頁原框', async () => {
  const vectors = JSON.parse(await readFile(new URL('./mark-vectors.json', import.meta.url)));
  for (const vector of vectors.marks) {
    const x = setup([image(1, vectors.image), image(2, { width: undefined, marks: [mark('old', { box: [300, 500, 120, 80] })] })]); await x.load();
    const p = x.io.saveDraft(0, [vector.mark], 0); await turn();
    if (vector.invalid) { await assert.rejects(p, { code: 'bad_request' }); continue; }
    const data = x.messages.at(-1).data; assert.deepEqual(data.files[1].marks[0].box, [300, 500, 120, 80]);
    for (const [key, value] of Object.entries(vector.expected)) assert.deepEqual(data.files[0].marks[0][key], value);
    await x.reply(x.messages.at(-1)); await p;
  }
  const x = setup(); await x.load();
  await assert.rejects(x.io.saveDraft(0, [mark('same'), mark('same')], 0), { code: 'bad_request' });
});
test('C-286 限量、不可用頁、重按 rid、locked', async () => {
  const x = setup([image(1), image(2, { width: undefined, marks: [mark('b')] })], 300); await x.load();
  const p = x.io.saveDraft(0, [mark('a')], 0); await turn(); await x.reply(x.messages.at(-1)); await p;
  assert.deepEqual(x.io.overflow([[mark('a')], [mark('b')]]), [{ f: 1, i: 0 }]);
  assert.deepEqual(x.io.overflow([[mark('large', { comment: 'x'.repeat(500) })], []]), [{ f: 0, i: 0 }]);
  const submit = x.io.submit([], () => { throw new Error('render'); }); await turn(); const result = x.messages.at(-1);
  assert.equal(result.type, 'result'); assert.equal(result.data.files[0].marks[0].id, 'a'); assert.equal(result.data.files[1].marks.length, 0);
  x.fire(10000); await assert.rejects(submit, { code: 'timeout' });
  const retry = x.io.submit(); await turn(); assert.equal(x.messages.at(-1).rid, result.rid); await x.reply(x.messages.at(-1)); assert.deepEqual(await retry, { state: 'queued', left: [{ f: 1, i: 0 }] });
  const locked = x.io.submit(); await turn(); await x.reply(x.messages.at(-1), { ok: false, code: 'locked' }); await assert.rejects(locked, { code: 'locked', message: '這次已經送過一則，重新打開再送' });
});
test('C-287 ask 等 flush，例外與未知訊息安全處理', async () => {
  const x = setup(); await x.load();
  await x.deliver({ v: 1, type: 'ask', rid: 'early', what: 'back' }); assert.equal(x.messages.at(-1).handled, false);
  let release; x.io.attachHandle({ back() { throw new Error('back'); }, flush() { return new Promise(r => { release = r; }); } });
  await x.deliver({ v: 1, type: 'ask', rid: 'back', what: 'back' }); assert.equal(x.messages.at(-1).handled, false);
  const n = x.messages.length; const p = x.deliver({ v: 1, type: 'ask', rid: 'close', what: 'close' }); await turn(); assert.equal(x.messages.length, n); release(); await p; assert.equal(x.messages.at(-1).handled, true);
  x.io.attachHandle({ back: () => true, flush: async () => { throw new Error('flush'); } });
  await x.deliver({ v: 1, type: 'ask', rid: 'bad', what: 'close' }); assert.equal(x.messages.at(-1).handled, true);
  const count = x.messages.length; await x.deliver('{'); await x.deliver({ v: 1, type: 'ask', session: 'wrong', what: 'back' }); await x.deliver({ v: 1, type: 'unknown' }); assert.equal(x.messages.length, count);
});
test('C-283 取消逾時重按保留 rid', async () => {
  const x = setup(); await x.load(); const p = x.io.cancel(); const rid = x.messages.at(-1).rid; x.fire(10000); await assert.rejects(p);
  const q = x.io.cancel(); assert.equal(x.messages.at(-1).rid, rid); await x.reply(x.messages.at(-1)); await q;
});

test('C-286 result 恰好達上限全部送，少一字留下一則', async () => {
  const m = mark('a', { sent: false });
  const length = [...JSON.stringify({ cancelled: false, files: [{ n: 1, marks: [m] }] })].length;
  for (const delta of [0, -1]) {
    const x = setup([image(1)], length + delta); await x.load();
    const save = x.io.saveDraft(0, [m], 0); await turn(); await x.reply(x.messages.at(-1)); await save;
    const submit = x.io.submit(); await turn(); const result = x.messages.at(-1);
    assert.equal(result.data.files[0].marks.length, delta === 0 ? 1 : 0);
    await x.reply(result); assert.deepEqual((await submit).left, delta === 0 ? [] : [{ f: 0, i: 0 }]);
  }
});
test('C-283 忽略版本不符的 receipt 與 ask', async () => {
  const x = setup(); await x.load(); let called = 0;
  x.io.attachHandle({ back() { called++; return true; } });
  const save = x.io.saveDraft(0, [mark()], 0); await turn(); const pending = x.messages.at(-1);
  let done = false; save.then(() => { done = true; });
  await x.reply(pending, { v: 2 }); await turn(); assert.equal(done, false);
  const count = x.messages.length;
  await x.deliver({ v: 2, type: 'ask', rid: 'wrong-version', what: 'back' });
  assert.equal(called, 0); assert.equal(x.messages.length, count);
  await x.reply(pending); await save;
});

test('C-295 requestKeyboard 送出正確格式且不進 pending', async () => {
  const x = setup(); await x.load();
  const before = x.messages.length;
  x.io.requestKeyboard();
  assert.equal(x.messages.length, before + 1);
  const msg = x.messages.at(-1);
  assert.equal(msg.v, 1);
  assert.equal(msg.type, 'keyboard');
  assert.ok(typeof msg.rid === 'string' && msg.rid.length > 0);
  assert.equal(msg.session, 'session');
  assert.equal(msg.action, 'show');
  // 另一個 saveDraft 照常配對自己的 rid，不受 keyboard 影響
  const save = x.io.saveDraft(0, [mark()], 0); await turn();
  const saveMsg = x.messages.at(-1);
  assert.notEqual(saveMsg.rid, msg.rid);
  await x.reply(saveMsg); await save;
});

test('C-296 keyboard receipt（ok:true/false）靜默忽略；postMessage 拋錯或無 session 不丟錯', async () => {
  // 無 session 時不送、不丟錯
  const noSession = setup();
  assert.doesNotThrow(() => noSession.io.requestKeyboard());
  assert.equal(noSession.messages.length, 0);

  // 已 load 後收到 ok:true / ok:false receipt 均靜默忽略
  const x = setup(); await x.load();
  x.io.requestKeyboard();
  const kbMsg = x.messages.at(-1);
  const count = x.messages.length;
  await x.reply(kbMsg, { ok: true });
  await x.reply(kbMsg, { ok: false, code: 'bad_message' });
  assert.equal(x.messages.length, count);

  // postMessage 拋錯時不丟錯
  x.host.postMessage = () => { throw new Error('bridge error'); };
  assert.doesNotThrow(() => x.io.requestKeyboard());
});

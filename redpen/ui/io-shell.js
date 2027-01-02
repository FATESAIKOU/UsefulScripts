// 訊息通道的傳輸；畫面只透過 RedpenIo 使用。
const fail = (code, message) => Object.assign(new Error(message), { code });
const copy = value => JSON.parse(JSON.stringify(value));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const trim = (s, max) => [...s.trim()].slice(0, max).join('').trimEnd();

function normalize(mark, page) {
  if (page.unavailable) return { ...copy(mark), sent: Boolean(mark.sent) };
  const m = copy(mark);
  if (typeof m.id !== 'string' || !m.id || m.page !== 1 || m.itemId !== null ||
      typeof m.label !== 'string' || typeof m.comment !== 'string' ||
      !['typed', 'phrase'].includes(m.input)) throw fail('bad_request', '意見格式不正確');
  m.label = trim(m.label, 40);
  m.comment = trim(m.comment, 2000);
  if (!m.label || !m.comment) throw fail('bad_request', '名稱與意見不可空白');
  if (m.box !== null) {
    if (!Array.isArray(m.box) || m.box.length !== 4 || !m.box.every(Number.isFinite)) throw fail('bad_request', '框的位置不正確');
    const [x, y, w, h] = m.box;
    const x0 = clamp(Math.floor(x), 0, page.width - 1);
    const y0 = clamp(Math.floor(y), 0, page.height - 1);
    const x1 = clamp(Math.ceil(x + w), x0 + 1, page.width);
    const y1 = clamp(Math.ceil(y + h), y0 + 1, page.height);
    m.box = [x0, y0, x1 - x0, y1 - y0];
  }
  m.sent = Boolean(m.sent);
  return m;
}

export function createShellIo(host, opts = {}) {
  const timer = opts.timer || { set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) };
  const makeRid = opts.makeRid || (() => crypto.randomUUID());
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  let session, limits, files, handle, pending = new Map(), latestState = '', lastResult = null;
  let chain = Promise.resolve(), cancelRid;
  function send(type, data, ms, rid = makeRid()) {
    return new Promise((resolve, reject) => {
      const id = timer.set(() => { pending.delete(rid); reject(fail('timeout', type === 'result' ? '沒確認到是否已收下，再按一次不會重複' : '等待回執逾時')); }, ms);
      pending.set(rid, { resolve, reject, id, type });
      try { host.postMessage(JSON.stringify({ v: 1, type, rid, ...(type === 'hello' ? data : { session, data }) })); }
      catch (error) { pending.delete(rid); timer.clear(id); reject(error); }
    });
  }
  if (host) host.onmessage = async ev => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (!msg || msg.v !== 1 || (msg.session !== undefined && session !== undefined && msg.session !== session)) return;
    if (msg.type === 'ask') {
      let handled = false;
      try {
        if (msg.what === 'back') handled = Boolean(handle?.back());
        if (msg.what === 'close') { try { await handle?.flush(); } finally { handled = true; } }
      } catch { /* 關閉仍回 handled；返回失敗則不處理 */ }
      host.postMessage(JSON.stringify({ v: 1, type: 'answer', rid: msg.rid, handled }));
      return;
    }
    const p = pending.get(msg.rid);
    if (!p || (p.type === 'hello' ? msg.type !== 'init' : msg.type !== 'receipt')) return;
    pending.delete(msg.rid); timer.clear(p.id);
    if (msg.type === 'init' || msg.ok) p.resolve(msg);
    else {
      const code = msg.code === 'stale' ? 'taken_over' : ['too_large', 'bad_message'].includes(msg.code) && p.type === 'state' ? 'bad_request' : msg.code || 'failed';
      const message = code === 'locked' ? '這次已經送過一則，重新打開再送' : code === 'too_large' ? '意見太多，一則訊息裝不下；請刪掉或改短幾則再送' : msg.message || '操作失敗';
      p.reject(fail(code, message));
    }
  };
  function stateData() {
    return { files: files.map(f => {
      const seen = new Set();
      const marks = f.marks.map(m => normalize(m, f.pages[0]));
      for (const m of marks) {
        if (!f.pages[0].unavailable && seen.has(m.id)) throw fail('bad_request', '意見編號重複');
        seen.add(m.id);
      }
      return { n: f.n, marks };
    }) };
  }
  async function saveState() {
    const data = stateData();
    await send('state', data, 5000);
    latestState = JSON.stringify(data);
  }
  function serial(fn) {
    const next = chain.then(fn);
    chain = next.catch(() => {});
    return next;
  }
  function resultFor(marksByFile) {
    const data = { cancelled: false, files: files.map(f => ({ n: f.n, marks: [] })) };
    const left = [];
    for (const [f, marks] of marksByFile.entries()) for (const [i, m] of marks.entries()) {
      if (m.sent || !m.id) continue;
      if (files[f].pages[0].unavailable) { left.push({ f, i }); continue; }
      const normalized = normalize(m, files[f].pages[0]);
      data.files[f].marks.push(normalized);
      if ([...JSON.stringify(data)].length > limits.result) { data.files[f].marks.pop(); left.push({ f, i }); }
    }
    return { data, left };
  }
  return {
    attachHandle(h) { handle = h; },
    async load() {
      if (!host) throw fail('unavailable', '沒有訊息通道');
      const init = await send('hello', { handlesBack: true, handlesClose: true }, 10000);
      if (typeof init.session !== 'string' || !init.session || !init.limits || !Number.isFinite(init.limits.result) || !Array.isArray(init.input?.images) || !init.input.images.length) throw fail('bad_request', '資料格式不正確');
      session = init.session; limits = init.limits;
      const ns = new Set();
      files = init.input.images.map(image => {
        if (!Number.isSafeInteger(image.n) || image.n < 1 || ns.has(image.n) || !Array.isArray(image.marks)) throw fail('bad_request', '圖片資料不正確');
        ns.add(image.n);
        const available = Number.isSafeInteger(image.width) && image.width > 0 && Number.isSafeInteger(image.height) && image.height > 0;
        const width = available ? image.width : 1, height = available ? image.height : 1;
        return { n: image.n, name: `圖 ${image.n}`, kind: 'image', warnings: [], rev: 0, restored: false, marks: copy(image.marks), pages: [{ width, height, items: [], tiles: [{ y: 0, height }], ...(!available ? { unavailable: '讀不到圖片尺寸' } : {}) }] };
      });
      return { files: copy(files), notice: init.notice };
    },
    async tile(f) {
      try {
        const response = await fetchImpl('images/' + files[f].n);
        if (!response.ok) throw new Error('圖片載入失敗');
        return await response.blob();
      } catch (error) { throw fail('tile_failed', error.message); }
    },
    saveDraft(f, marks, baseRev) {
      files[f].marks = copy(marks);
      return serial(async () => { await saveState(); return { rev: baseRev + 1 }; });
    },
    overflow(marksByFile) { return resultFor(marksByFile).left; },
    submit() {
      return serial(async () => {
        if (latestState !== JSON.stringify(stateData())) await saveState();
        const { data, left } = resultFor(files.map(f => f.marks));
        const key = JSON.stringify(data);
        if (!lastResult || lastResult.key !== key) lastResult = { key, rid: makeRid() };
        await send('result', data, 10000, lastResult.rid);
        return { state: 'queued', left };
      });
    },
    async cancel() {
      cancelRid ||= makeRid();
      try { await send('result', { cancelled: true, files: [] }, 10000, cancelRid); }
      catch (error) { throw fail(error.code, `沒取消成功：${error.message}`); }
    },
    close() {}, resume() {},
    requestKeyboard() {
      if (!host || !session) return;
      try { host.postMessage(JSON.stringify({ v: 1, type: 'keyboard', rid: makeRid(), session, action: 'show' })); }
      catch { /* 叫出鍵盤失敗不擋小框開啟 */ }
    },
  };
}

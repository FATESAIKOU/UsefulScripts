import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { PNG, pngSize, json, request, startRedpen } from './helpers.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const mark = (over = {}) => ({ page: 1, box: [0, 0, 1, 1], itemId: null, label: '位置', comment: '意見', input: 'typed', ...over });

// 第一個行程：三個檔，服務、草稿、計畫、送出的契約都在這裡走完。
describe('redpen 服務與送出（一個行程）', () => {
  let rp;
  let token;
  const api = (method, route, value, headers = {}) => request(rp.port, method, route, {
    body: value === undefined ? undefined : Buffer.isBuffer(value) ? value : json(value),
    headers: { origin: rp.base, 'content-type': 'application/json', ...(token ? { 'x-redpen-token': token } : {}), ...headers },
  });
  const doc = async () => JSON.parse((await api('GET', '/api/doc')).body);

  before(async () => {
    rp = await startRedpen([['a.png', PNG], ['b.png', PNG], ['c.png', PNG]]);
  });
  after(async () => { await rp?.close(); });

  test('C-29 只在 127.0.0.1 上聽', () => {
    const url = new URL(`${rp.base}/#c=${rp.code}`);
    assert.equal(url.hostname, '127.0.0.1');
    if (!existsSync('/proc/net/tcp')) return; // 非 Linux 無法讀監聽表，不假裝驗過
    const hexPort = rp.port.toString(16).toUpperCase().padStart(4, '0');
    const rows = readFileSync('/proc/net/tcp', 'utf8').split('\n').slice(1).map(line => line.trim().split(/\s+/));
    const listening = rows.filter(f => f[1] && f[1].endsWith(`:${hexPort}`) && f[3] === '0A');
    assert.ok(listening.length >= 1, '找不到這個埠的 LISTEN 行');
    for (const row of listening) assert.equal(row[1], `0100007F:${hexPort}`);
  });

  test('C-30 無 token、錯 Host、外來或缺 Origin、碼用第二次 → 401／403，沒有 CORS 標頭', async () => {
    const noToken = await request(rp.port, 'GET', '/api/doc');
    assert.equal(noToken.status, 401);
    assert.equal(JSON.parse(noToken.body).error, 'unauthorized');
    const badHost = await request(rp.port, 'GET', '/', { headers: { host: 'evil.example' } });
    assert.equal(badHost.status, 403);
    const session = { 'content-type': 'application/json' };
    const body = json({ code: rp.code });
    assert.equal((await request(rp.port, 'POST', '/api/session', { body, headers: { ...session, origin: 'http://evil.example' } })).status, 403);
    assert.equal((await request(rp.port, 'POST', '/api/session', { body, headers: session })).status, 403);
    assert.equal((await request(rp.port, 'POST', '/api/session', { body, headers: { ...session, origin: rp.base, host: 'evil.example' } })).status, 403);
    const ok = await request(rp.port, 'POST', '/api/session', { body, headers: { ...session, origin: rp.base } });
    assert.equal(ok.status, 200);
    token = JSON.parse(ok.body).token;
    assert.equal((await request(rp.port, 'POST', '/api/session', { body, headers: { ...session, origin: rp.base } })).status, 403);
    const put = { 'x-redpen-token': token, 'content-type': 'application/json' };
    const draftBody = json({ baseRev: 1, marks: [] });
    assert.equal((await request(rp.port, 'PUT', '/api/draft/0', { body: draftBody, headers: { ...put, origin: 'http://evil.example' } })).status, 403);
    assert.equal((await request(rp.port, 'PUT', '/api/draft/0', { body: draftBody, headers: put })).status, 403);
    const read = await api('GET', '/api/doc');
    assert.equal(read.status, 200);
    for (const response of [noToken, badHost, ok, read]) assert.equal(response.headers['access-control-allow-origin'], undefined);
  });

  test('C-32 整份驗證失敗不寫；baseRev 不符 → 409；多的欄位丟掉', async () => {
    const before = await doc();
    const rev = before.files[0].rev;
    const bad = [
      { page: 2 }, { page: 0 }, { box: [0, 0, 2, 1] }, { box: [0, 0, 0, 1] }, { box: ['x', 0, 1, 1] },
      { box: [0, 0, 1] }, { itemId: 'missing' }, { label: '' }, { label: 'a'.repeat(41) },
      { comment: '   ' }, { comment: 'a'.repeat(2001) }, { input: 'other' }, { sent: 'yes' },
    ];
    for (const change of bad) {
      const response = await api('PUT', '/api/draft/0', { baseRev: rev, marks: [mark(), mark(change)] });
      assert.equal(response.status, 400, `應拒絕 ${JSON.stringify(change)}`);
      assert.equal(JSON.parse(response.body).error, 'bad_request');
    }
    assert.equal((await api('PUT', '/api/draft/0', { baseRev: rev, marks: {} })).status, 400);
    const after = await doc();
    assert.equal(after.files[0].rev, rev);
    assert.deepEqual(after.files[0].marks, []);
    const stale = await api('PUT', '/api/draft/0', { baseRev: rev + 7, marks: [mark()] });
    assert.equal(stale.status, 409);
    assert.equal(JSON.parse(stale.body).error, 'stale_page');
    const saved = await api('PUT', '/api/draft/0', { baseRev: rev, marks: [mark({ extra: 'drop' })] });
    assert.equal(saved.status, 200);
    assert.equal((await api('PUT', '/api/draft/1', { baseRev: (await doc()).files[1].rev, marks: [mark({ comment: 'b 的意見' })] })).status, 200);
    const stored = (await doc()).files[0].marks[0];
    assert.equal('extra' in stored, false);
    assert.equal(stored.comment, '意見');
  });

  test('C-33 截圖名、PNG、尺寸、大小與缺圖的拒絕', async () => {
    const d = await doc();
    const planned = await api('POST', '/api/plan', { revs: d.files.map(f => f.rev) });
    assert.equal(planned.status, 200);
    const plan = JSON.parse(planned.body);
    const [aShot] = plan.files[0].shots;
    const [bShot] = plan.files[1].shots;
    assert.equal((await api('POST', '/api/submit', { planId: plan.planId })).status, 409, '缺圖送出應 409');
    assert.equal(JSON.parse((await api('POST', '/api/submit', { planId: plan.planId })).body).error, 'missing_shot');
    const upload = (name, data, id = plan.planId) => api('PUT', `/api/shot/${id}/${name}`, data, { 'content-type': 'image/png' });
    assert.equal((await upload('..%2Fx.png', PNG)).status, 400, '路徑字元');
    assert.equal((await upload('f09-p009-09.png', PNG)).status, 400, '不在計畫內的名稱');
    assert.equal((await upload(aShot.name, Buffer.from('not png'))).status, 400, '不是 PNG');
    assert.equal((await upload(aShot.name, pngSize(2, 1))).status, 400, '尺寸不符');
    assert.equal((await upload(aShot.name, Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]))).status, 204, '2MB 以內要收');
    const huge = Buffer.alloc(20 * 1024 * 1024 + 1);
    assert.equal((await upload(aShot.name, huge)).status, 413, '超過 20MB');
    assert.equal((await upload(aShot.name, PNG)).status, 204);
    assert.equal((await upload(bShot.name, PNG)).status, 204);
  });

  test('C-48 plan 之後的 PUT 讓舊 planId 的上傳與送出 → 409；新計畫的 marks 是新的', async () => {
    const d = await doc();
    const old = JSON.parse((await api('POST', '/api/plan', { revs: d.files.map(f => f.rev) })).body);
    const edit = await api('PUT', '/api/draft/0', { baseRev: d.files[0].rev, marks: [mark({ comment: '改過' })] });
    assert.equal(edit.status, 200);
    const stale = await api('PUT', `/api/shot/${old.planId}/${old.files[0].shots[0].name}`, PNG, { 'content-type': 'image/png' });
    assert.equal(stale.status, 409);
    assert.equal(JSON.parse(stale.body).error, 'stale_plan');
    const submit = await api('POST', '/api/submit', { planId: old.planId });
    assert.equal(submit.status, 409);
    assert.equal(JSON.parse(submit.body).error, 'stale_plan');
    const fresh = JSON.parse((await api('POST', '/api/plan', { revs: (await doc()).files.map(f => f.rev) })).body);
    assert.deepEqual(fresh.files[0].marks.map(m => m.comment), ['改過']);
    assert.equal((await api('PUT', `/api/shot/${fresh.planId}/${fresh.files[0].shots[0].name}`, PNG, { 'content-type': 'image/png' })).status, 204);
    assert.equal((await api('PUT', `/api/shot/${fresh.planId}/${fresh.files[1].shots[0].name}`, PNG, { 'content-type': 'image/png' })).status, 204);
    rp.plan = fresh;
  });

  test('C-34 C-38 檔序照參數、沒意見也列、sha256 是快照、圈期間改檔或刪檔 → changed', async () => {
    const originals = [PNG, PNG, PNG].map(hash);
    await writeFile(rp.inputs[1], Buffer.from('changed bytes'));
    await rm(rp.inputs[2]);
    const submit = await api('POST', '/api/submit', { planId: rp.plan.planId });
    assert.equal(submit.status, 204, submit.body.toString());
    assert.equal(await rp.exit, 0, rp.stderr());
    const result = JSON.parse(rp.stdout());
    assert.deepEqual(result.files.map(f => f.path), rp.inputs);
    assert.deepEqual(result.files.map(f => f.sha256), originals);
    assert.deepEqual(result.files.map(f => f.changed), [false, true, true]);
    assert.deepEqual(result.files[2].comments, []);
    assert.deepEqual(result.files[2].screenshots, []);
    assert.deepEqual(result.files[0].comments.map(c => c.comment), rp.plan.files[0].marks.map(m => m.comment));
    assert.equal(rp.stdout(), await readFile(`${result.dir}/feedback.json`, 'utf8'));
  });
});

// 第二個行程：停在發布後（post_publish），凍結的規則。
describe('redpen 發布後凍結（REDPEN_TEST_HOLD=post_publish）', () => {
  let rp;
  let token;
  const api = (method, route, value, headers = {}) => request(rp.port, method, route, {
    body: value === undefined ? undefined : Buffer.isBuffer(value) ? value : json(value),
    headers: { origin: rp.base, 'content-type': 'application/json', 'x-redpen-token': token, ...headers },
  });

  before(async () => {
    rp = await startRedpen([['a.png', PNG]], { env: { REDPEN_TEST_HOLD: 'post_publish' } });
    const session = await request(rp.port, 'POST', '/api/session', { body: json({ code: rp.code }), headers: { origin: rp.base, 'content-type': 'application/json' } });
    token = JSON.parse(session.body).token;
  });
  after(async () => { await rp?.close(); });

  test('C-60 發布後停住：同 planId submit → 204；其他寫入與別的 planId → 409 published；檔案位元組不變', async () => {
    const d = JSON.parse((await api('GET', '/api/doc')).body);
    const draft = await api('PUT', '/api/draft/0', { baseRev: d.files[0].rev, marks: [mark()] });
    assert.equal(draft.status, 200);
    const plan = JSON.parse((await api('POST', '/api/plan', { revs: [JSON.parse(draft.body).rev] })).body);
    assert.equal((await api('PUT', `/api/shot/${plan.planId}/${plan.files[0].shots[0].name}`, PNG, { 'content-type': 'image/png' })).status, 204);
    assert.equal((await api('POST', '/api/submit', { planId: plan.planId })).status, 204);
    await rp.waitFor(/redpen: hold post_publish/);
    const dir = rp.stderr().match(/redpen: dir (\S+)/)[1];
    const before = {
      feedback: await readFile(`${dir}/feedback.json`, 'utf8'),
      shot: await readFile(`${dir}/${plan.files[0].shots[0].name}`),
    };
    assert.equal((await api('POST', '/api/submit', { planId: plan.planId })).status, 204);
    const frozen = [
      ['PUT', '/api/draft/0', json({ baseRev: 1, marks: [] })],
      ['POST', '/api/plan', json({ revs: [1] })],
      ['PUT', `/api/shot/${plan.planId}/${plan.files[0].shots[0].name}`, PNG],
      ['POST', '/api/cancel', json({})],
      ['POST', '/api/submit', json({ planId: 'other-plan' })],
    ];
    for (const [method, route, data] of frozen) {
      const response = await api(method, route, data, method === 'PUT' && route.includes('/api/shot/') ? { 'content-type': 'image/png' } : {});
      assert.equal(response.status, 409, `${method} ${route}`);
      assert.equal(JSON.parse(response.body).error, 'published');
    }
    assert.equal(await readFile(`${dir}/feedback.json`, 'utf8'), before.feedback);
    assert.deepEqual(await readFile(`${dir}/${plan.files[0].shots[0].name}`), before.shot);
    rp.child.stdin.end();
    assert.equal(await rp.exit, 0, rp.stderr());
    assert.equal(rp.stdout(), before.feedback);
  });
});

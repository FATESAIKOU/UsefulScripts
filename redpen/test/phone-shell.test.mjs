import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { openBrowser, openPage } from './browser.mjs';
import { grayPng } from './fake-server.mjs';
const browser = await openBrowser();
after(() => browser.close());
const root = new URL('../', import.meta.url);
const png = grayPng(100, 100, 210);
const server = http.createServer(async (req, res) => {
  try {
    if (req.url.startsWith('/ui/images/')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(png); }
    const pathname = decodeURIComponent(req.url.split('?')[0]);
    if (!/^\/(?:ui|core)\/[a-zA-Z0-9_./-]+$/.test(pathname) || pathname.includes('..')) throw Error('path');
    const data = await readFile(new URL('.' + pathname, root));
    res.writeHead(200, { 'content-type': pathname.endsWith('.js') ? 'text/javascript' : pathname.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
after(() => new Promise(resolve => server.close(resolve)));
const base = `http://127.0.0.1:${server.address().port}`;
const payload = '<img src=x onerror=globalThis.injected=true>';
async function scene(notice = false) {
  const p = await openPage(browser, `${base}/ui/phone.html`);
  await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 3 });
  const init = { v: 1, type: 'init', session: 's1', limits: { state: 1000000, result: 16000 }, notice: notice ? payload : '', input: { images: [
    { n: 1, width: 100, height: 100, marks: [{ id: 'old', page: 1, itemId: null, box: [1, 2, 3, 4], label: payload, comment: payload, input: 'typed', sent: true }] },
    { n: 2, marks: [{ id: 'other', page: 1, itemId: null, box: null, label: payload, comment: payload, input: 'typed' }] },
  ] } };
  const script = `window.messages=[]; window.appHost={postMessage(s){const m=JSON.parse(s); messages.push(m); if(m.type==='hello') queueMicrotask(()=>this.onmessage({data:JSON.stringify({...${JSON.stringify(init)},rid:m.rid})})); else if(m.type==='state'||m.type==='result') queueMicrotask(()=>this.onmessage({data:JSON.stringify({v:1,type:'receipt',rid:m.rid,ok:true})}));},onmessage:null};`;
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: script });
  await p.send('Page.navigate', { url: `${base}/ui/phone.html` });
  await p.waitFor("document.querySelectorAll('#files button').length > 0");
  await p.evaluate("document.querySelector('#files button').click()");
  await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
  return p;
}
test('C-288 文字不產生元素或執行腳本', async () => {
  const p = await scene(true); try {
    await p.evaluate("document.querySelector('#files button:last-child')?.click()");
    await p.evaluate(`Promise.all([import('/ui/logic/state.js'), import('/ui/view/screen.js')]).then(([state,screen]) => {state.s.files[1].pages[0].unavailable=${JSON.stringify(payload)}; screen.refresh();})`);
    assert.equal(await p.evaluate("document.querySelectorAll('img').length"), 0);
    assert.equal(await p.evaluate('Boolean(window.injected)'), false);
    assert.deepEqual(await p.evaluate('messages.map(m=>m.type)'), ['hello']);
    assert.match(await p.evaluate("document.querySelector('#doc-notice').textContent"), /<img/);
  } finally { await p.close(); }
});
test('C-289 打字暫存與取消還原，已送意見保留', async () => {
  const p = await scene(); try {
    await p.evaluate("document.querySelector('#whole').click()");
    await p.waitFor("!document.querySelector('#editor').hidden");
    await p.evaluate("document.querySelector('#comment').focus()"); await p.type('暫存測試');
    await p.waitFor("messages.some(m=>m.type==='state' && m.data.files[0].marks.some(x=>x.comment==='暫存測試'))", 10000);
    await p.evaluate("document.querySelector('#close').click()");
    await p.waitFor("messages.filter(m=>m.type==='state').at(-1).data.files[0].marks.length===1", 10000);
    const last = await p.evaluate("messages.filter(m=>m.type==='state').at(-1).data.files[0].marks");
    assert.equal(last[0].sent, true); assert.equal(last[0].id, 'old');
    await p.evaluate("document.querySelector('#whole').click()");
    await p.waitFor("!document.querySelector('#editor').hidden");
    await p.evaluate("document.querySelector('#comment').focus()"); await p.type('轉背景');
    await p.evaluate("Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true}); document.dispatchEvent(new Event('visibilitychange'))");
    assert.equal(await p.evaluate("document.querySelector('#editor').hidden"), true);
    await p.waitFor("messages.some(m=>m.type==='state' && m.data.files[0].marks.some(x=>x.comment==='轉背景'))", 10000);
  } finally { await p.close(); }
});

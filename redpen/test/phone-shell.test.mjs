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
const hits = []; let hold50 = false, release50, fail60 = false;
const server = http.createServer(async (req, res) => {
  try {
    if (req.url.startsWith('/ui/images/')) { hits.push(req.url); if (req.url.endsWith('/50') && hold50) await new Promise(resolve => { release50 = resolve; }); if (req.url.endsWith('/60') && fail60) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': 'image/png' }); return res.end(png); }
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


test('C-293/C-294 百張按需載入、重試、存檔與頁碼版面', async () => {
  hits.length = 0; hold50 = true; fail60 = true;
  const p = await openPage(browser, `${base}/ui/phone.html`);
  try {
    await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 3 });
    const init = { v: 1, type: 'init', session: 's1', limits: { state: 1000000, result: 16000 }, input: { images: Array.from({length: 100}, (_, i) => ({n: i + 1, width: 100, height: 100, marks: []})) } };
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.messages=[];window.appHost={postMessage(s){const m=JSON.parse(s);messages.push(m);if(m.type==='hello')queueMicrotask(()=>this.onmessage({data:JSON.stringify({...${JSON.stringify(init)},rid:m.rid})}));else if(m.type==='state'||m.type==='result')queueMicrotask(()=>this.onmessage({data:JSON.stringify({v:1,type:'receipt',rid:m.rid,ok:true})}));},onmessage:null};` });
    await p.send('Page.navigate', { url: `${base}/ui/phone.html` });
    await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    assert.deepEqual(hits, ['/ui/images/1']);
    await p.evaluate("document.querySelector('#page-number').click()");
    await p.waitFor("document.querySelectorAll('#files button').length === 100");
    assert.deepEqual(hits, ['/ui/images/1']);
    await p.evaluate("document.querySelectorAll('#files button')[49].click()");
    await p.waitFor("document.querySelector('#status').textContent.includes('載入中')");
    assert.deepEqual(hits, ['/ui/images/1', '/ui/images/50']);
    hold50 = false; release50();
    await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined && !document.querySelector('#status').textContent.includes('載入中')");
    await p.evaluate("document.querySelector('#page-number').click();document.querySelectorAll('#files button')[59].click()");
    await p.waitFor("document.querySelector('#status').textContent.includes('圖片載入失敗') && !document.querySelector('#retry').hidden");
    fail60 = false; await p.evaluate("document.querySelector('#retry').click()");
    await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined && document.querySelector('#retry').hidden");
    assert.equal(hits.filter(x => x.endsWith('/60')).length, 2);
    await p.evaluate("document.querySelector('#page-number').click();document.querySelectorAll('#files button')[99].click()");
    await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await p.evaluate("document.querySelector('#whole').click()"); await p.waitFor("!document.querySelector('#editor').hidden");
    await p.evaluate("document.querySelector('#comment').focus()"); await p.type('最後一張'); await p.press('Enter');
    await p.waitFor("messages.some(m=>m.type==='state' && m.data.files.length===100 && m.data.files[99].marks.some(x=>x.comment==='最後一張'))");
    for (const [width, height] of [[390,844],[360,844],[320,844],[844,390]]) {
      await p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
      for (const page of [1, 100]) {
        if (page === 1) await p.evaluate("document.querySelector('#page-number').click();document.querySelectorAll('#files button')[0].click()");
        else await p.evaluate("document.querySelector('#page-number').click();document.querySelectorAll('#files button')[99].click()");
        const layout = await p.evaluate(`(()=>{const q=s=>document.querySelector(s), rect=e=>{const r=e.getBoundingClientRect ? e.getBoundingClientRect() : e;return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};const n=q('#page-number'),range=document.createRange();range.selectNodeContents(n);const lines=[...range.getClientRects()].map(rect), textRect=rect(range.getBoundingClientRect());const arrow=s=>{const e=q(s),r=e.getBoundingClientRect(),center=(r.left+r.right)/2,half=parseFloat(getComputedStyle(e,'::after').fontSize)*0.3;return {left:center-half,right:center+half}};return {text:n.textContent,fontSize:getComputedStyle(n).fontSize,whiteSpace:getComputedStyle(n).whiteSpace,lines,textRect,pager:rect(q('.pager')),prev:arrow('#previous'),next:arrow('#next'),controls:['#whole','#undo','#send'].map(s=>rect(q(s))),width:innerWidth,height:innerHeight}})()`);
        assert.equal(layout.text.trim(), `${page} / 100`); assert.equal(layout.whiteSpace, 'nowrap'); assert.equal(layout.lines.length, 1);
        if (width === 390) assert.equal(layout.fontSize, '15px');
        const t = layout.textRect; assert.ok(t.left >= layout.pager.left && t.right <= layout.pager.right);
        assert.ok(t.left >= layout.prev.right + 2 && t.right <= layout.next.left - 2);
        for (const c of layout.controls) assert.ok(c.left >= 0 && c.right <= layout.width && c.top >= 0 && c.bottom <= layout.height);
        const controls = [layout.pager, ...layout.controls];
        for (let i=0;i<controls.length;i++) for (let j=i+1;j<controls.length;j++) { const a=controls[i], b=controls[j]; assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top); }
      }
    }
    assert.deepEqual(p.errors, []);
  } finally { if (hold50 && release50) release50(); hold50 = false; fail60 = false; await p.close(); }
});

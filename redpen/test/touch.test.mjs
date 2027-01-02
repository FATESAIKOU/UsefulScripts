import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fakeServer } from './fake-server.mjs';
import { openBrowser, openPage } from './browser.mjs';
const browser = await openBrowser();
after(() => browser.close());
async function scene(query = 'touch&wide') {
  const server = await fakeServer({ count: 1 });
  let page;
  try {
    page = await openPage(browser, `${server.url.split('#')[0]}fake-io.html?${query}`);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
  } catch (error) {
    await page?.close();
    await server.close();   // 開頁失敗也要收，不然整檔結束不了
    throw error;
  }
  return { page, async close() { await page.close(); await server.close(); } };
}
const tp = (id, x, y) => ({ id, x, y, radiusX: 1, radiusY: 1, force: 1 });
async function send(page, type, points) { await page.send('Input.dispatchTouchEvent', { type, touchPoints: points }); }
async function shot(page, name) {
  if (!process.env.REDPEN_SHOTS_140) return;
  await mkdir(process.env.REDPEN_SHOTS_140, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(`${process.env.REDPEN_SHOTS_140}/${name}.png`, Buffer.from(data, 'base64'));
}
async function rect(page) { return page.evaluate(`(() => { const r = document.querySelector('#canvas').getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height}; })()`); }
test('C-243 CDP 單指點與拉框，放手位置及圖座標正確', async () => {
  const s = await scene(), p = s.page;
  try {
    let r = await rect(p); let x = r.x + r.w * .3, y = r.y + r.h * .3;
    await send(p, 'touchStart', [tp(1,x,y)]); await send(p, 'touchEnd', []);
    await p.waitFor("!document.querySelector('#editor').hidden");
    await p.evaluate("document.querySelector('#close').click()");
    r = await rect(p); x = r.x + r.w * .3; y = r.y + r.h * .3;
    await send(p, 'touchStart', [tp(1,x,y)]);
    await send(p, 'touchMove', [tp(1,x+30,y+30)]); await send(p, 'touchEnd', []);
    await p.waitFor("!document.querySelector('#editor').hidden");
    const box = await p.evaluate("import('/logic/state.js').then(m => m.s.editor.target.box)");
    assert.ok(box && Math.abs(box[0]-480)<5 && Math.abs(box[1]-270)<5 && Math.abs(box[2]-30*1600/r.w)<5, JSON.stringify(box));
  } finally { await s.close(); }
});
test('C-244 CDP 雙指縮放不收輸入框，縮放後可以圈', async () => {
  const s = await scene(), p = s.page;
  try {
    let r = await rect(p), x = r.x+r.w/2, y = r.y+r.h/2;
    await send(p,'touchStart',[tp(1,x,y)]); await send(p,'touchEnd',[]);
    await p.waitFor("!document.querySelector('#editor').hidden"); await p.type('保留');
    await p.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    r = await rect(p); x = r.x+r.w/2; y = Math.max(80,r.y+r.h/2);
    await send(p,'touchStart',[tp(1,x-20,y)]); await send(p,'touchStart',[tp(1,x-20,y),tp(2,x+20,y)]);
    await send(p,'touchMove',[tp(1,x-40,y-10),tp(2,x+40,y-10)]);
    await send(p,'touchEnd',[tp(1,x-40,y-10)]); await send(p,'touchEnd',[]);
    await p.waitFor(`document.querySelector('#canvas').getBoundingClientRect().width > ${r.w*1.8}`);
    assert.equal(await p.evaluate("document.querySelector('#comment').value"),'保留');
    assert.equal(await p.evaluate("document.querySelector('#editor').hidden"),false);
    await p.evaluate("document.querySelector('#close').click()");
    r = await rect(p); x = Math.max(100,r.x+r.w/2); y = Math.max(100,r.y+r.h/2);
    await send(p,'touchStart',[tp(3,x,y)]); await send(p,'touchEnd',[]);
    await p.waitFor("!document.querySelector('#editor').hidden");
    const box = await p.evaluate("import('/logic/state.js').then(m => m.s.editor.target.box)");
    const radius=30*1600/r.w;
    assert.ok(Math.abs(box[0]-Math.max(0,(x-r.x)*1600/r.w-radius))<5,JSON.stringify(box));
    assert.ok(Math.abs(box[1]-Math.max(0,(y-r.y)*900/r.h-radius))<5,JSON.stringify(box));
  } finally { await s.close(); }
});
test('C-245 鍵盤縮小可視高度不改倍率，框頂在圖區下 16，關框回原位', async () => {
  const s=await scene(),p=s.page;
  try {
    const r=await rect(p), x=r.x+r.w*.7,y=r.y+r.h*.7;
    const before=await p.evaluate("document.querySelector('#stage').scrollTop");
    await send(p,'touchStart',[tp(1,x,y)]); await send(p,'touchEnd',[]); await p.waitFor("!document.querySelector('#editor').hidden");
    await p.send('Emulation.setDeviceMetricsOverride',{width:390,height:500,deviceScaleFactor:1,mobile:true});
    await p.evaluate(`Promise.all([import('/logic/state.js'),import('/view/canvas.js')]).then(([s,c])=>{window.__state=s.s;window.__canvas=c})`);
    const aligned=`window.__state.editor && Math.abs(window.__canvas.clientBox(window.__state.editor.target.box).top-document.querySelector('#stage').getBoundingClientRect().top-16)<3`;
    await p.waitFor(aligned); assert.ok(Math.abs((await rect(p)).w-r.w)<.1);
    await p.evaluate("document.querySelector('#close').click()"); assert.ok(Math.abs(await p.evaluate("document.querySelector('#stage').scrollTop")-before)<1);
    await p.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    const again=await rect(p); await send(p,'touchStart',[tp(2,again.x+again.w*.7,again.y+again.h*.7)]); await send(p,'touchEnd',[]);
    await p.waitFor("!document.querySelector('#editor').hidden");
    await p.send('Emulation.setDeviceMetricsOverride',{width:390,height:200,deviceScaleFactor:1,mobile:true});
    await p.waitFor("document.documentElement.hasAttribute('data-short')"); await p.waitFor(aligned);
    assert.ok(Math.abs((await rect(p)).w-r.w)<.1);
    const v=await p.evaluate(`Promise.all([import('/logic/state.js'),import('/view/canvas.js')]).then(([s,c])=>({top:c.clientBox(s.s.editor.target.box).top,editor:document.querySelector('#editor').getBoundingClientRect().top}))`);
    assert.ok(v.top<v.editor,JSON.stringify(v));
  } finally {await s.close();}
});

test('C-246 長圖開啟時填寬且停在頂端', async () => {
  const s = await scene('touch&wide&long'), p = s.page;
  try {
    const result = await p.evaluate(`(() => {const c = document.querySelector('#canvas').getBoundingClientRect(), st = document.querySelector('#stage'); return {width:c.width, available:st.clientWidth, top:st.scrollTop};})()`);
    assert.ok(result.width >= result.available - 30);
    assert.equal(result.top, 0);
    await shot(p, 'long');
  } finally { await s.close(); }
  // 窄的長圖（100×400）也要填寬：寬圖（1600 寬）按寬度縮，縮放值與「不放大」相同，驗不出填寬
  const n = await scene('touch&long'), q = n.page;
  try {
    const narrow = await q.evaluate(`(() => {const c = document.querySelector('#canvas').getBoundingClientRect(); return {width:c.width, available:document.querySelector('#stage').clientWidth};})()`);
    assert.ok(narrow.width >= narrow.available - 30, `窄的長圖沒有填寬：${JSON.stringify(narrow)}`);
  } finally { await n.close(); }
});

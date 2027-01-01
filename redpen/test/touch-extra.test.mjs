import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer } from './fake-server.mjs';
import { openBrowser, openPage } from './browser.mjs';
const browser = await openBrowser();
after(() => browser.close());
async function scene() {
  const server = await fakeServer({ count: 1 });
  const p = await openPage(browser, `${server.url.split('#')[0]}fake-io.html?touch&wide&multi`);
  await p.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await p.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:3});
  await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
  await p.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  return {p, async close() {await p.close(); await server.close();}};
}
const tp = (id,x,y) => ({id,x,y,radiusX:1,radiusY:1,force:1});
const send = (p,type,points) => p.send('Input.dispatchTouchEvent',{type,touchPoints:points});
const frames = p => p.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
const rects = p => p.evaluate(`(() => {const a = e => {const r=document.querySelector(e).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}}; const s=document.querySelector('#stage');return {c:a('#canvas'),s:a('#stage'),top:s.scrollTop,left:s.scrollLeft,sh:s.scrollHeight,ch:s.clientHeight};})()`);
async function pinch(p, x, y) {
  await send(p,'touchStart',[tp(1,x-30,y)]);
  await send(p,'touchStart',[tp(1,x-30,y),tp(2,x+30,y)]);
  await send(p,'touchMove',[tp(1,x-60,y-20),tp(2,x+60,y-20)]);
  await send(p,'touchEnd',[tp(1,x-60,y-20)]); await send(p,'touchEnd',[]); await frames(p);
}
// 雙指水平平移（兩指距離不變）：畫布寬於視窗才有水平捲動；垂直方向在縮放後會重新置中，平移無效
async function pan(p, x, y, dx) {
  await send(p,'touchStart',[tp(1,x-30,y)]);
  await send(p,'touchStart',[tp(1,x-30,y),tp(2,x+30,y)]);
  await send(p,'touchMove',[tp(1,x-30+dx,y),tp(2,x+30+dx,y)]);
  await send(p,'touchEnd',[tp(1,x-30+dx,y)]); await send(p,'touchEnd',[]); await frames(p);
}
test('C-249 圖區灰底的手指也能縮放，單指灰底不圈選', async () => {
  const s=await scene(),p=s.p; try {
    const a=await rects(p), y=a.s.y+10, x=a.s.x+70;
    assert.ok(y < a.c.y);
    assert.equal(await p.evaluate("getComputedStyle(document.querySelector('#page-notes')).touchAction"),'auto');
    await send(p,'touchStart',[tp(1,x,y)]); await send(p,'touchEnd',[]); await frames(p);
    assert.equal(await p.evaluate("document.querySelector('#editor').hidden"),true);
    const ix=a.c.x+a.c.w/2, iy=a.c.y+a.c.h/2;
    await send(p,'touchStart',[tp(1,ix,iy)]); await send(p,'touchStart',[tp(1,ix,iy),tp(2,x,y)]);
    await send(p,'touchMove',[tp(1,ix+50,iy+50),tp(2,x-50,y)]); await send(p,'touchEnd',[]);
    await p.waitFor(`document.querySelector('#canvas').getBoundingClientRect().width > ${a.c.w*1.2}`);
    assert.equal(await p.evaluate("document.querySelector('#editor').hidden"),true);
    await p.evaluate("document.querySelector('#next').click()");
    await p.waitFor("document.querySelector('#canvas').dataset.drawn === '0/1'"); await frames(p);
    const b=await rects(p); await pinch(p,x+50,y); const c=await rects(p);
    assert.ok(c.c.w>b.c.w*1.8,JSON.stringify({b,c}));
  } finally {await s.close();}
});
test('C-250 加入或換指後，畫面不跳且仍可縮放', async () => {
  const s=await scene(),p=s.p; try {
    const a=await rects(p), x=a.c.x+a.c.w/2,y=a.c.y+a.c.h/2;
    await send(p,'touchStart',[tp(1,x-30,y)]); await send(p,'touchStart',[tp(1,x-30,y),tp(2,x+30,y)]);
    await send(p,'touchMove',[tp(1,x-60,y),tp(2,x+60,y)]); await frames(p);
    const before=await rects(p);
    await send(p,'touchEnd',[tp(2,x+60,y)]); await frames(p);
    await send(p,'touchStart',[tp(1,x-60,y),tp(2,x+60,y)]); await frames(p);
    let check=await rects(p); assert.ok(Math.abs(check.c.w-before.c.w)<1 && Math.abs(check.c.x-before.c.x)<1 && Math.abs(check.c.y-before.c.y)<1,JSON.stringify({before,check}));
    await send(p,'touchStart',[tp(1,x-60,y),tp(2,x+60,y),tp(3,x+80,y+20)]); await frames(p);
    await send(p,'touchEnd',[tp(3,x+80,y+20)]); await frames(p);
    check=await rects(p); assert.ok(Math.abs(check.c.w-before.c.w)<1 && Math.abs(check.c.x-before.c.x)<1 && Math.abs(check.c.y-before.c.y)<1,JSON.stringify({before,check}));
    await send(p,'touchStart',[tp(1,x-60,y),tp(2,x+60,y),tp(3,x+80,y+20)]); await frames(p);
    await send(p,'touchEnd',[tp(1,x-60,y)]); await frames(p);
    const after=await rects(p); assert.ok(Math.abs(after.c.w-before.c.w)<1 && Math.abs(after.c.x-before.c.x)<1 && Math.abs(after.c.y-before.c.y)<1,JSON.stringify({before,after}));
    await send(p,'touchMove',[tp(2,x+60,y),tp(3,x+90,y+30)]); await frames(p);
    const next=await rects(p); assert.ok(next.c.w>after.c.w,JSON.stringify({before,after,next}));
    await send(p,'touchEnd',[tp(2,x+60,y)]); await send(p,'touchEnd',[]);
  } finally {await s.close();}
});
test('C-251 鍵盤已開時換框仍把新框頂捲到圖區下 16', async () => {
  const s=await scene(),p=s.p; try {
    let r=await rects(p),x=r.c.x+r.c.w/2,y=r.c.y+r.c.h*.7;
    await send(p,'touchStart',[tp(1,x,y)]); await send(p,'touchEnd',[]); await p.waitFor("!document.querySelector('#editor').hidden");
    await p.send('Emulation.setDeviceMetricsOverride',{width:390,height:544,deviceScaleFactor:1,mobile:true}); await frames(p);
    const oldId=await p.evaluate("import('/logic/state.js').then(m=>m.s.editor.id)");
    r=await rects(p); x=r.c.x+r.c.w*.65; y=Math.max(r.s.y+60,Math.min(r.s.y+r.s.h-30,r.c.y+r.c.h*.7));
    await send(p,'touchStart',[tp(2,x,y)]); await send(p,'touchEnd',[]); await frames(p);
    await p.waitFor("!document.querySelector('#editor').hidden");
    const v=await p.evaluate(`Promise.all([import('/logic/state.js'),import('/view/canvas.js')]).then(([s,c])=>({id:s.s.editor.id,top:c.clientBox(s.s.editor.target.box).top,stage:document.querySelector('#stage').getBoundingClientRect().top}))`);
    assert.notEqual(v.id,oldId); assert.ok(Math.abs(v.top-v.stage-16)<2,JSON.stringify(v));
  } finally {await s.close();}
});
test('C-252 平常置中、無多餘捲動空間，關框回原位置', async () => {
  const s=await scene(),p=s.p; try {
    const a=await rects(p); assert.ok(Math.abs((a.c.y+a.c.h/2)-(a.s.y+a.s.h/2))<2,JSON.stringify(a)); assert.ok(a.sh-a.ch<2);
    await p.evaluate("document.querySelector('#whole').click()"); await frames(p);
    const whole=await rects(p); assert.ok(Math.abs(a.c.y-whole.c.y)<2,JSON.stringify({a,whole}));
    await p.evaluate("document.querySelector('#close').click()"); await frames(p);
    await send(p,'touchStart',[tp(1,a.c.x+a.c.w/2,a.c.y+a.c.h/2)]); await send(p,'touchEnd',[]); await p.waitFor("!document.querySelector('#editor').hidden");
    await p.evaluate("document.querySelector('#close').click()"); await frames(p);
    const b=await rects(p); assert.ok(Math.abs(a.c.y-b.c.y)<2,JSON.stringify({a,b})); assert.ok(b.sh-b.ch<2);
  } finally {await s.close();}
});
test('C-253 小框開著後手動縮放，關框保留新的位置', async () => {
  const s=await scene(),p=s.p; try {
    let a=await rects(p); await send(p,'touchStart',[tp(1,a.c.x+a.c.w/2,a.c.y+a.c.h/2)]); await send(p,'touchEnd',[]); await p.waitFor("!document.querySelector('#editor').hidden"); await frames(p);
    // 錨點放在視窗中央，縮放後再雙指平移，讓捲動離開頂端；只縮放時畫面貼在頂端，驗不出東西
    a=await rects(p); await pinch(p,a.s.x+a.s.w/2,a.s.y+a.s.h/2); assert.ok((await rects(p)).c.w>a.c.w*1.8);
    await pan(p,a.s.x+a.s.w/2,a.s.y+a.s.h/2,-120); const b=await rects(p);
    assert.notEqual(b.left, a.left, '平移沒有改水平捲動量，這條測試驗不出東西');
    await p.evaluate("document.querySelector('#close').click()"); await frames(p); const c=await rects(p);
    assert.ok(Math.abs(c.c.x-b.c.x)<2 && Math.abs(c.c.y-b.c.y)<2,JSON.stringify({b,c}));
  } finally {await s.close();}
});
test('C-254 忙碌、確認框、抽屜時不動；取消與換頁後手勢可重新開始', async () => {
  const s=await scene(),p=s.p; try {
    const a=await rects(p),x=a.c.x+a.c.w/2,y=a.c.y+a.c.h/2;
    for (const prop of ['busy','confirming','drawer']) {
      await p.evaluate(`import('/logic/state.js').then(m=>m.s.${prop}=${prop === 'busy' ? 'true' : "'x'"})`);
      await pinch(p,x,y); assert.ok(Math.abs((await rects(p)).c.w-a.c.w)<1);
      await p.evaluate(`import('/logic/state.js').then(m=>m.s.${prop}=${prop === 'busy' ? 'false' : "''"})`);
    }
    // 排好的縮放在下一畫格前進入忙碌：該畫格不可套用倍率。
    await frames(p);
    await p.evaluate(`(() => {const raf=window.requestAnimationFrame,caf=window.cancelAnimationFrame,q=new Map();let id=0;window.__rafRestore=()=>{window.requestAnimationFrame=raf;window.cancelAnimationFrame=caf};window.__rafStep=()=>{const batch=[...q.values()];q.clear();batch.forEach(fn=>fn(performance.now()))};window.requestAnimationFrame=fn=>{q.set(++id,fn);return -id};window.cancelAnimationFrame=n=>n<0?q.delete(-n):caf(n);})()`);
    await send(p,'touchStart',[tp(8,x-20,y)]); await send(p,'touchStart',[tp(8,x-20,y),tp(9,x+20,y)]);
    await send(p,'touchMove',[tp(8,x-40,y),tp(9,x+40,y)]);
    await p.evaluate('window.__rafStep()');
    await p.evaluate("import('/logic/state.js').then(m=>m.s.busy=true)");
    await p.evaluate('window.__rafStep()');
    assert.ok(Math.abs((await rects(p)).c.w-a.c.w)<1);
    await p.evaluate("import('/logic/state.js').then(m=>m.s.busy=false)");
    await p.evaluate('window.__rafStep(); window.__rafRestore()'); await send(p,'touchEnd',[]); await frames(p);
    await send(p,'touchStart',[tp(1,x,y)]); await send(p,'touchMove',[tp(1,x+20,y+20)]); await send(p,'touchCancel',[]); await frames(p);
    await send(p,'touchStart',[tp(2,x,y)]); await send(p,'touchEnd',[]); await p.waitFor("!document.querySelector('#editor').hidden");
    await p.evaluate("document.querySelector('#close').click()");
    await send(p,'touchStart',[tp(3,x,y)]); await p.evaluate("document.querySelector('#next').click()"); await frames(p);
    await send(p,'touchEnd',[]); await frames(p); assert.equal(await p.evaluate("document.querySelector('#editor').hidden"),true);
  } finally {await s.close();}
});
test('C-256 縮放重畫每畫格最多一次且保留最後位置', async () => {
  const s=await scene(),p=s.p; try {
    await p.evaluate(`(() => { window.__draws={}; window.__frame=0; const tick=()=>{window.__frame++;requestAnimationFrame(tick)}; requestAnimationFrame(tick); const old=CanvasRenderingContext2D.prototype.drawImage; CanvasRenderingContext2D.prototype.drawImage=function(...args){if(this.canvas.id==='canvas') window.__draws[window.__frame]=(window.__draws[window.__frame]||0)+1; return old.apply(this,args)}; })()`);
    const r=await rects(p),x=r.c.x+r.c.w/2,y=r.c.y+r.c.h/2;
    await send(p,'touchStart',[tp(1,x-20,y)]); await send(p,'touchStart',[tp(1,x-20,y),tp(2,x+20,y)]);
    await send(p,'touchMove',[tp(1,x-40,y),tp(2,x+40,y)]);
    await send(p,'touchMove',[tp(1,x-60,y),tp(2,x+60,y)]);
    await send(p,'touchEnd',[tp(1,x-60,y)]); await send(p,'touchEnd',[]);
    await p.waitFor(`document.querySelector('#canvas').getBoundingClientRect().width > ${r.c.w*2.9}`); await frames(p);
    const counts=await p.evaluate('Object.values(window.__draws)');
    assert.ok(counts.length>0 && Math.max(...counts)===1,JSON.stringify(counts));
  } finally {await s.close();}
});

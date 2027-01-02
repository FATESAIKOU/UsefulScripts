import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer } from './fake-server.mjs';
import { openBrowser, openPage } from './browser.mjs';
const browser = await openBrowser();
after(() => browser.close());
async function scene(query = 'touch&wide&multi') {
  const server = await fakeServer({ count: 1 });
  let p;
  try {
    p = await openPage(browser, `${server.url.split('#')[0]}fake-io.html?${query}`);
    await p.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
    await p.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:3});
    try {
      await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    } catch (error) {
      let state;
      try {
        state = await p.evaluate(`(async () => {
          const s = (await import('/logic/state.js')).s;
          const raf = await Promise.race([
            new Promise(resolve => requestAnimationFrame(() => resolve(true))),
            new Promise(resolve => setTimeout(() => resolve(false), 2000)),
          ]);
          return { files: s.files.length, notice: s.notice, tileLoading: s.tileLoading,
            visibilityState: document.visibilityState, raf };
        })()`);
      } catch (diagnosticError) {
        state = { diagnosticError: diagnosticError.message };
      }
      throw new Error(`${error.message}; page=${JSON.stringify(state)}; errors=${JSON.stringify(p.errors)}`, { cause: error });
    }
    await p.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  } catch (error) {
    await p?.close();
    await server.close();   // 開頁失敗也要收，不然整檔結束不了
    throw error;
  }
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
async function pan(p, x, y, dx, dy = 0) {
  await send(p,'touchStart',[tp(1,x-30,y)]);
  await send(p,'touchStart',[tp(1,x-30,y),tp(2,x+30,y)]);
  await send(p,'touchMove',[tp(1,x-30+dx,y+dy),tp(2,x+30+dx,y+dy)]);
  await send(p,'touchEnd',[tp(1,x-30+dx,y+dy)]); await send(p,'touchEnd',[]); await frames(p);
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
test('C-253 小框開著後手動縮放與平移：水平關框後保留，垂直小框開著時能移、關框後回到自然範圍', async () => {
  const s=await scene(),p=s.p; try {
    let a=await rects(p); await send(p,'touchStart',[tp(1,a.c.x+a.c.w/2,a.c.y+a.c.h/2)]); await send(p,'touchEnd',[]); await p.waitFor("!document.querySelector('#editor').hidden"); await frames(p);
    // 錨點放在視窗中央，縮放後再雙指平移，讓捲動離開頂端；只縮放時畫面貼在頂端，驗不出東西
    a=await rects(p); await pinch(p,a.s.x+a.s.w/2,a.s.y+a.s.h/2); assert.ok((await rects(p)).c.w>a.c.w*1.8);
    await pan(p,a.s.x+a.s.w/2,a.s.y+a.s.h/2,-120); const b=await rects(p);
    assert.notEqual(b.left, a.left, '平移沒有改水平捲動量，這條測試驗不出東西');
    // 小框開著時垂直平移要照走（不夾回置中）
    await pan(p,a.s.x+a.s.w/2,a.s.y+a.s.h/2,0,-100); const v=await rects(p);
    assert.ok(Math.abs((b.c.y-v.c.y)-100)<3, JSON.stringify({b,v}));
    await p.evaluate("document.querySelector('#close').click()"); await frames(p); const c=await rects(p);
    // 關框：水平保留；垂直回到自然範圍（圖蓋住整個圖區，沒有空隙）
    assert.ok(Math.abs(c.c.x-v.c.x)<2, JSON.stringify({v,c}));
    assert.ok(c.c.y<=c.s.y+1 && c.c.y+c.c.h>=c.s.y+c.s.h-1, JSON.stringify({v,c}));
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
test('C-258 抽屜開著時還按著的手指、沒畫好時按下的手指不圈；全部放開後一般的點恢復', async () => {
  const s=await scene(),p=s.p; try {
    const a=await rects(p),x=a.c.x+a.c.w/2,y=a.c.y+a.c.h/2;
    // 手指還按著時抽屜開了（重置）：之後再按下的一指不圈
    await send(p,'touchStart',[tp(1,x,y)]);
    await p.evaluate("import('/logic/state.js').then(m=>m.s.drawer='x')");
    await send(p,'touchMove',[tp(1,x+5,y)]); await frames(p);   // 抽屜開著時的移動：重置，還按著的手指變成不圈
    await p.evaluate("import('/logic/state.js').then(m=>m.s.drawer='')"); await frames(p);
    await send(p,'touchStart',[tp(1,x+5,y),tp(2,x+40,y)]); await send(p,'touchEnd',[tp(1,x+5,y)]); await send(p,'touchEnd',[]); await frames(p);
    assert.equal(await p.evaluate("document.querySelector('#editor').hidden"),true,'抽屜關掉後才按下的手指圈出了框');
    // 圖沒畫好時按下的一指不圈（清掉畫好的標記，按下，再畫好）
    await p.evaluate("document.querySelector('#canvas').removeAttribute('data-drawn')");
    await send(p,'touchStart',[tp(4,x,y)]);
    await p.evaluate("import('/view/canvas.js').then(c => c.scheduleDraw())"); await frames(p);
    await send(p,'touchStart',[tp(4,x,y),tp(5,x+40,y)]); await send(p,'touchEnd',[tp(4,x,y)]); await send(p,'touchEnd',[]); await frames(p);
    assert.equal(await p.evaluate("document.querySelector('#editor').hidden"),true,'沒畫好時按下的手指放開後圈出了框');
    // 全部放開後，一般的點要能開小框
    await send(p,'touchStart',[tp(6,x,y)]); await send(p,'touchEnd',[]);
    await p.waitFor("!document.querySelector('#editor').hidden");
  } finally {await s.close();}
});
test('C-261 小框有字時單指點別處，字存成一則（清單多一則、內容相同）', async () => {
  const s=await scene(),p=s.p; try {
    const a=await rects(p);
    await send(p,'touchStart',[tp(1,a.c.x+a.c.w*.3,a.c.y+a.c.h*.3)]); await send(p,'touchEnd',[]); await p.waitFor("!document.querySelector('#editor').hidden"); await frames(p);
    await p.type('別丟掉');
    const before=await p.evaluate("document.querySelectorAll('#list .note').length");
    const b=await rects(p);   // 小框開著後版面會變，第二下用開框後的位置
    await send(p,'touchStart',[tp(2,b.c.x+b.c.w*.7,b.c.y+b.c.h*.7)]); await send(p,'touchEnd',[]); await frames(p);
    assert.equal(await p.evaluate("document.querySelectorAll('#list .note').length"),before+1,'點別處時打到一半的字沒存成一則');
    assert.equal(await p.evaluate("[...document.querySelectorAll('#list .note')].some(n => n.textContent.includes('別丟掉'))"),true);
  } finally {await s.close();}
});
test('C-262 還沒載好（沒有檔）時碰圖區不丟錯', async () => {
  const s=await scene(),p=s.p; try {
    await p.evaluate("import('/logic/state.js').then(m=>{ m.s.files = []; })");
    const before=p.errors.length;
    await send(p,'touchStart',[tp(1,100,200)]); await send(p,'touchMove',[tp(1,120,220)]); await send(p,'touchEnd',[]); await frames(p);
    await send(p,'touchStart',[tp(2,100,200)]); await send(p,'touchEnd',[]); await frames(p);
    assert.deepEqual(p.errors.slice(before),[]);
  } finally {await s.close();}
});
test('C-263 放手當下小框的輸入框就拿到焦點（同一個事件內，不等畫格）', async () => {
  const s=await scene(),p=s.p; try {
    const a=await rects(p);
    await p.evaluate("document.addEventListener('pointerup', () => { window.__focusAtUp = document.activeElement?.id ?? ''; })");
    await send(p,'touchStart',[tp(1,a.c.x+a.c.w/2,a.c.y+a.c.h/2)]); await send(p,'touchEnd',[]);
    assert.equal(await p.evaluate('window.__focusAtUp'),'comment','放手的事件裡輸入框還沒拿到焦點');
    // 點與拉框後，觸控事件全部送完再等兩個畫格，焦點仍在輸入框
    await frames(p); await frames(p);
    assert.equal(await p.evaluate("document.activeElement?.id ?? ''"),'comment','點後焦點不在輸入框');
    await send(p,'touchStart',[tp(1,a.c.x+20,a.c.y+20)]); await send(p,'touchMove',[tp(1,a.c.x+140,a.c.y+100)]); await send(p,'touchEnd',[]);
    await frames(p); await frames(p);
    assert.equal(await p.evaluate("document.activeElement?.id ?? ''"),'comment','拉框後焦點不在輸入框');
  } finally {await s.close();}
});
test('C-265 從清單點另一頁的意見：小框的 --touch-top 是那一頁的位置', async () => {
  const s=await scene('touch&wide&multi&tall'),p=s.p; try {
    await p.evaluate("[...document.querySelectorAll('button.say')].find(b => b.textContent.includes('第二頁的意見')).click()");
    await p.waitFor("!document.querySelector('#editor').hidden"); await frames(p);
    const atOpen=parseFloat(await p.evaluate("document.querySelector('#stage').style.getPropertyValue('--touch-top')"));
    await p.evaluate("document.querySelector('#close').click()"); await frames(p);
    const natural=await p.evaluate("document.querySelector('#sheet').offsetTop");
    assert.ok(Math.abs(atOpen-natural)<1,JSON.stringify({atOpen,natural}));
  } finally {await s.close();}
});
test('C-270 同一頁從清單點遠處的意見，關框回到點之前的捲動位置', async () => {
  const s=await scene('touch&wide&multi&long&farmark'),p=s.p; try {
    await p.evaluate("document.querySelector('#stage').scrollTop = 120"); await frames(p);
    const before=await p.evaluate("document.querySelector('#stage').scrollTop");
    assert.ok(before > 0, '沒有可捲動的空間，這條測試驗不出東西');
    await p.evaluate("[...document.querySelectorAll('button.say')].find(b => b.textContent.includes('遠處的意見')).click()");
    await p.waitFor("!document.querySelector('#editor').hidden"); await frames(p);
    await p.evaluate("document.querySelector('#close').click()"); await frames(p);
    const after=await p.evaluate("document.querySelector('#stage').scrollTop");
    assert.ok(Math.abs(after-before)<1, JSON.stringify({before,after}));
  } finally {await s.close();}
});
test('C-271 放手前排著的移動先套用：第二指放手當下倍率已是移動後的（畫格凍結時也一樣）', async () => {
  const s=await scene(),p=s.p; try {
    const a=await rects(p), x=a.s.x+a.s.w/2, y=a.s.y+a.s.h/2;
    // 凍結畫格：移動只能排著，要等放手當下才套用
    await p.evaluate("(() => { window.requestAnimationFrame = () => 1; window.cancelAnimationFrame = () => {}; })()");
    const before=(await rects(p)).c.w;
    await send(p,'touchStart',[tp(1,x-30,y)]);
    await send(p,'touchStart',[tp(1,x-30,y),tp(2,x+30,y)]);
    await send(p,'touchMove',[tp(1,x-60,y-20),tp(2,x+60,y-20)]);
    assert.equal((await rects(p)).c.w,before,'移動還沒排完就變了，這條測試驗不出東西');
    await send(p,'touchEnd',[tp(1,x-60,y-20)]);   // 放第二指：排著的移動要先套用
    const after=(await rects(p)).c.w;
    assert.ok(after>before*1.8,JSON.stringify({before,after}));
  } finally {await s.close();}
});


test('C-274 觸控＋長圖顯示「兩指可上下捲」，移動途中不收、全部放開後才收；小框開著隱藏、關框再出現；非觸控不顯示', async () => {
  const s = await scene('touch&long');
  const p = s.p;
  try {
    const hint = () => p.evaluate("({ hidden: document.querySelector('#pan-hint').hidden, text: document.querySelector('#pan-hint').textContent, stageTop: document.querySelector('main#stage').getBoundingClientRect().top })");
    const first = await hint();
    assert.equal(first.hidden, false, '觸控＋長圖應顯示提示');
    assert.equal(first.text, '兩指可上下捲');
    // 小框開著時不顯示，關框後再出現
    await p.evaluate("document.querySelector('#whole').click()");
    await p.waitFor("!document.querySelector('#editor').hidden");
    assert.equal((await hint()).hidden, true, '小框開著時應隱藏提示');
    await p.evaluate("document.querySelector('#close').click()");
    await p.waitFor("document.querySelector('#editor').hidden");
    assert.equal((await hint()).hidden, false, '還沒兩指移動過，關框後應再出現');
    // 兩指移動途中：提示與圖區上緣都沒變
    const a = await rects(p);
    const x = a.s.x + a.s.w / 2, y = a.s.y + a.s.h / 2;
    await send(p, 'touchStart', [tp(1, x - 30, y)]);
    await send(p, 'touchStart', [tp(1, x - 30, y), tp(2, x + 30, y)]);
    await send(p, 'touchMove', [tp(1, x - 30, y - 20), tp(2, x + 30, y - 20)]);
    await frames(p);
    const mid = await hint();
    assert.equal(mid.hidden, false, '兩指移動途中不該收起提示');
    assert.equal(mid.stageTop, first.stageTop, '兩指移動途中圖區上緣不該跳動');
    // 只放開一指仍不收，全部離開後才收起
    await send(p, 'touchEnd', [tp(2, x + 30, y - 20)]);
    await frames(p);
    assert.equal((await hint()).hidden, false, '只放開一指時不該收起提示');
    await send(p, 'touchEnd', []);
    await frames(p);
    assert.equal((await hint()).hidden, true, '全部手指離開後應收起提示');
    assert.equal(p.errors.length, 0, p.errors.join('\n'));
  } finally { await s.close(); }

  // 非觸控不顯示
  const s2 = await scene('long');
  const p2 = s2.p;
  try {
    assert.equal(await p2.evaluate("document.querySelector('#pan-hint').hidden"), true, '非觸控不應顯示提示');
  } finally { await s2.close(); }

  // 兩指移動途中被打斷（開抽屜），全部放開後再單指點一下：提示仍留著（不會在此時收起）
  const s3 = await scene('touch&long');
  const p3 = s3.p;
  try {
    const a = await rects(p3);
    const x = a.s.x + a.s.w / 2, y = a.s.y + a.s.h / 2;
    await send(p3, 'touchStart', [tp(1, x - 30, y)]);
    await send(p3, 'touchStart', [tp(1, x - 30, y), tp(2, x + 30, y)]);
    await send(p3, 'touchMove', [tp(1, x - 30, y - 20), tp(2, x + 30, y - 20)]);
    await frames(p3);
    await p3.evaluate("document.querySelector('#open-notes').click()");
    await p3.waitFor("document.documentElement.dataset.drawer === 'notes'");
    await send(p3, 'touchEnd', []);
    await frames(p3);
    await p3.evaluate("document.querySelector('#drawer-close').click()");
    await p3.waitFor("document.documentElement.dataset.drawer === ''");
    // 再單指點圖區灰底一下（不開小框、不移動），提示仍不該收起
    await send(p3, 'touchStart', [tp(3, a.s.x + 5, a.s.y + 5)]);
    await send(p3, 'touchEnd', []);
    await frames(p3);
    assert.equal(await p3.evaluate("document.querySelector('#pan-hint').hidden"), false, '兩指移動被打斷後，單指點一下不該收起提示');
  } finally { await s3.close(); }
});

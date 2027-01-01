import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer } from './fake-server.mjs';
import { openBrowser, openPage } from './browser.mjs';
const browser = await openBrowser();
after(() => browser.close());
const tp = (id,x,y) => ({ id,x,y,radiusX:1,radiusY:1,force:1 });
test('C-247 觸控紅框線寬隨縮放維持螢幕像素', async () => {
  const server = await fakeServer({ count: 1 });
  const p = await openPage(browser, `${server.url.split('#')[0]}fake-io.html?touch&wide`);
  try {
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    await p.evaluate(`(() => { window.__strokes = []; const old = CanvasRenderingContext2D.prototype.fillRect; CanvasRenderingContext2D.prototype.fillRect = function(x,y,w,h) { if (this.fillStyle === '#d9351f') window.__strokes.push([w,h]); return old.call(this,x,y,w,h); }; })()`);
    const r = await p.evaluate(`(() => {const r=document.querySelector('#canvas').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};})()`);
    const x=r.x+r.w/2,y=r.y+r.h/2;
    const send = (type, points) => p.send('Input.dispatchTouchEvent', {type,touchPoints:points});
    // 拉一個框（點一下的意見沒有框，存成一則後畫不出紅框）
    await send('touchStart',[tp(1,x-60,y-40)]); await send('touchMove',[tp(1,x+60,y+40)]); await send('touchEnd',[]);
    await p.waitFor("!document.querySelector('#editor').hidden");
    await p.type('測試'); await p.press('Enter');
    await p.waitFor('window.__strokes.length >= 4');
    const before = await p.evaluate('window.__strokes[0][1]');
    await p.evaluate('window.__strokes = []');
    await send('touchStart',[tp(1,x-20,y)]);
    await send('touchStart',[tp(1,x-20,y),tp(2,x+20,y)]);
    await send('touchMove',[tp(1,x-40,y),tp(2,x+40,y)]);
    await send('touchEnd',[tp(1,x-40,y)]); await send('touchEnd',[]);
    await p.waitFor('window.__strokes.length >= 4');
    const result = await p.evaluate(`(() => {const w=document.querySelector('#canvas').getBoundingClientRect().width; return {width:w, line:window.__strokes.at(-4)[1]};})()`);
    assert.ok(result.width > r.w * 1.8);
    assert.ok(Math.abs(result.line * result.width / r.w - before) < .2, JSON.stringify({before,result}));
  } finally { await p.close(); await server.close(); }
});
test('C-248 換頁與旋轉將倍率恢復開啟值', async () => {
  const server = await fakeServer({ count: 1 });
  const p = await openPage(browser, `${server.url.split('#')[0]}fake-io.html?touch&wide&multi`);
  try {
    const metrics = (width,height,angle) => p.send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:true,screenOrientation:{type:angle ? 'landscapePrimary' : 'portraitPrimary',angle}});
    await metrics(390,844,0);
    await p.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
    await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
    const rect = () => p.evaluate(`(() => {const r=document.querySelector('#canvas').getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height};})()`);
    const pinch = async () => {
      const r = await rect(), x=r.x+r.w/2,y=r.y+r.h/2;
      const send = (type, points) => p.send('Input.dispatchTouchEvent',{type,touchPoints:points});
      await send('touchStart',[tp(1,x-20,y)]);
      await send('touchStart',[tp(1,x-20,y),tp(2,x+20,y)]);
      await send('touchMove',[tp(1,x-40,y),tp(2,x+40,y)]);
      await send('touchEnd',[tp(1,x-40,y)]); await send('touchEnd',[]);
    };
    const initial = (await rect()).w;
    await pinch(); assert.ok((await rect()).w > initial * 1.8);
    await p.evaluate("document.querySelector('#next').click()");
    await p.waitFor(`Math.abs(document.querySelector('#canvas').getBoundingClientRect().width - ${initial}) < 1`);
    await p.waitFor("document.querySelector('#canvas').dataset.drawn === '0/1'");
    await pinch(); assert.ok((await rect()).w > initial * 1.8);
    await metrics(844,390,90);
    await p.waitFor(`(() => {const st=document.querySelector('#stage'), w=document.querySelector('#canvas').getBoundingClientRect().width; return Math.abs(w - 1600*Math.min(1,(st.clientWidth-32)/1600,(st.clientHeight-48)/900))<2;})()`);
  } finally { await p.close(); await server.close(); }
});
// 觸控的頁面：直拿或橫拿（angle 90）；回傳的 metrics 可改視窗大小（鍵盤、旋轉）
async function touchPage(query, w, h, angle = 0) {
  const server = await fakeServer({ count: 1 });
  const p = await openPage(browser, `${server.url.split('#')[0]}fake-io.html?${query}`);
  const metrics = (width, height, a = 0) => p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true, screenOrientation: { type: a ? 'landscapePrimary' : 'portraitPrimary', angle: a } });
  await metrics(w, h, angle);
  await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await p.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
  const frames = (n = 3) => p.evaluate(`new Promise(r => { let k = ${n}; const f = () => --k ? requestAnimationFrame(f) : r(); requestAnimationFrame(f); })`);
  const rect = () => p.evaluate(`(() => {const r=document.querySelector('#canvas').getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height};})()`);
  const send = (type, points) => p.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  const pinch = async () => {
    const r = await rect(), x = r.x + r.w / 2, y = r.y + r.h / 2;
    await send('touchStart', [tp(1, x - 20, y)]);
    await send('touchStart', [tp(1, x - 20, y), tp(2, x + 20, y)]);
    await send('touchMove', [tp(1, x - 40, y), tp(2, x + 40, y)]);
    await send('touchEnd', [tp(1, x - 40, y)]); await send('touchEnd', []);
    await frames();
  };
  const tap = async () => {
    const r = await rect();
    await send('touchStart', [tp(7, r.x + r.w / 2, r.y + r.h / 2)]); await send('touchEnd', []);
    await p.waitFor("!document.querySelector('#editor').hidden"); await frames();
  };
  return { p, metrics, frames, rect, pinch, tap, evaluate: p.evaluate.bind(p), async close() { await p.close(); await server.close(); } };
}
test('C-259 小框開著（鍵盤在）換方向，開啟倍率不用被壓矮的高算；關框後是正確的開啟倍率', async () => {
  const t = await touchPage('touch&wide&multi', 844, 390, 90);   // 橫拿、鍵盤收起：參考值
  try {
    const ref = (await t.rect()).w;
    await t.metrics(390, 844, 0); await t.frames();
    const portrait = (await t.rect()).w;
    await t.tap();
    await t.metrics(844, 180, 90); await t.frames(4);   // 鍵盤出現並橫拿：可用高只剩 180
    const keyboard = (await t.rect()).w;
    assert.ok(keyboard >= portrait - 1, `鍵盤在時圖縮小了：${portrait} → ${keyboard}`);
    await t.metrics(844, 390, 90);                      // 鍵盤收起
    await t.evaluate("document.querySelector('#close').click()"); await t.frames(4);
    const closed = (await t.rect()).w;
    assert.ok(Math.abs(closed - ref) < 1, JSON.stringify({ ref, closed }));
  } finally { await t.close(); }
});
test('C-260 使用者縮放過後，鍵盤與關框都不改他的倍率', async () => {
  // 小框開著時換方向（鍵盤在，開啟倍率先不算），再由使用者捏合縮放；關框後不能被重算成開啟倍率
  const t = await touchPage('touch&wide&multi', 390, 844, 0);
  try {
    await t.tap();
    await t.metrics(844, 390, 90); await t.frames(4);
    const initial = (await t.rect()).w;
    await t.pinch(); const zoomed = (await t.rect()).w;
    assert.ok(zoomed > initial * 1.8);
    await t.evaluate("document.querySelector('#close').click()"); await t.frames(4);
    assert.ok(Math.abs((await t.rect()).w - zoomed) < 1, '關框後使用者的倍率被改了');
  } finally { await t.close(); }
});
test('C-264 只有寬度改變、方向沒變時不重設倍率', async () => {
  const t = await touchPage('touch&wide&multi', 390, 844, 0);
  try {
    await t.pinch(); const zoomed = (await t.rect()).w;
    await t.metrics(380, 844, 0); await t.frames(4);
    assert.ok(Math.abs((await t.rect()).w - zoomed) < 1, '只有寬度變，倍率卻被重設了');
  } finally { await t.close(); }
});
test('C-266 提示列高變了，開啟倍率用實際的提示列高：重算的圖高與新開的同樣內容頁一樣', async () => {
  // 第 2 頁較高、直拿時由高度決定倍率；頁不動、提示列從無變多行，重算那一格要先量新的提示列高，圖高才對
  const go = async t => { await t.evaluate("document.querySelector('#next').click()"); await t.evaluate("document.querySelector('#page-number').textContent.startsWith('2')") ; await t.frames(4); };
  const sheetH = t => t.evaluate("Math.round(document.querySelector('#sheet').getBoundingClientRect().height)");
  const fresh = await touchPage('touch&wide&multi&tall&warn', 390, 844, 0);
  await go(fresh); const want = await sheetH(fresh); await fresh.close();
  const t = await touchPage('touch&wide&multi&tall', 390, 844, 0);
  try {
    await go(t);
    assert.equal(await t.evaluate("document.querySelector('#band').offsetHeight"), 0, '沒有警告時提示列應該不顯示');
    await t.evaluate("import('/logic/state.js').then(m => { m.s.files[0].warnings = ['external_blocked', 'clipped_width', 'layout_moved', 'no_text_layer', 'marks_moved']; })");
    await t.evaluate("import('/view/canvas.js').then(c => { c.resetZoom(); c.scheduleDraw(); })"); await t.frames(4);
    assert.ok(await t.evaluate("document.querySelector('#band').offsetHeight") > 60, '警告換了，提示列應該變多行');
    const got = await sheetH(t);
    assert.ok(Math.abs(got - want) < 2, `重算的圖高 ${got}，同樣內容的新頁是 ${want}`);
  } finally { await t.close(); }
});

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
    await send('touchStart',[tp(1,x,y)]); await send('touchEnd',[]);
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

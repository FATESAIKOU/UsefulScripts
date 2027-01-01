import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fakeServer } from './fake-server.mjs';
import { openBrowser, openPage } from './browser.mjs';
const browser = await openBrowser();
after(() => browser.close());
async function scene(query = 'touch') {
  const server = await fakeServer({ count: 1 });
  const page = await openPage(browser, `${server.url.split('#')[0]}fake-io.html?${query}`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await page.waitFor("document.querySelector('#canvas').dataset.drawn !== undefined");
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
    let r = await rect(p); const x = r.x + r.w * .3, y = r.y + r.h * .3;
    await send(p, 'touchStart', [tp(1,x,y)]); await send(p, 'touchEnd', []);
    await p.waitFor("!document.querySelector('#editor').hidden");
    assert.equal(await p.evaluate("document.querySelector('#target').textContent.length > 0"), true);
    await p.evaluate("document.querySelector('#close').click()");
    await send(p, 'touchStart', [tp(1,x,y)]);
    await send(p, 'touchMove', [tp(1,x+30,y+30)]); await send(p, 'touchEnd', []);
    const box = await p.evaluate("import('/logic/state.js').then(m => m.s.editor.target.box)");
    assert.ok(box && Math.abs(box[0]-30) < 3 && Math.abs(box[1]-30) < 3 && Math.abs(box[2]-30) < 3, JSON.stringify(box));
  } finally { await s.close(); }
});
test('C-244 CDP 雙指縮放不收輸入框，縮放後可以圈', async () => {
  const s = await scene(), p = s.page;
  try {
    let r = await rect(p); const x = r.x+r.w/2, y = r.y+r.h/2;
    await send(p, 'touchStart', [tp(1,x,y)]); await send(p, 'touchEnd', []);
    await p.waitFor("!document.querySelector('#editor').hidden"); await p.type('保留');
    await send(p, 'touchStart', [tp(1,x-20,y)]);
    await send(p, 'touchStart', [tp(1,x-20,y),tp(2,x+20,y)]);
    await send(p, 'touchMove', [tp(1,x-40,y-10),tp(2,x+40,y-10)]);
    await send(p, 'touchEnd', [tp(1,x-40,y-10)]); await send(p, 'touchEnd', []);
    assert.equal(await p.evaluate("document.querySelector('#comment').value"), '保留');
    assert.equal(await p.evaluate("document.querySelector('#editor').hidden"), false);
    const enlarged = await rect(p);
    assert.ok(enlarged.w > r.w * 1.8);
    assert.ok(Math.abs(enlarged.x + enlarged.w / 2 - x) < 2);
    assert.ok(Math.abs(enlarged.y + enlarged.h / 2 - (y - 10)) < 2);
    await p.evaluate("document.querySelector('#close').click()");
    r = await rect(p); const x2 = Math.max(50,r.x+100), y2 = Math.max(100,r.y+100);
    await send(p, 'touchStart', [tp(3,x2,y2)]); await send(p, 'touchEnd', []);
    await p.waitFor("!document.querySelector('#editor').hidden");
    const box = await p.evaluate("import('/logic/state.js').then(m => m.s.editor.target.box)");
    const radius = 30 * 100 / r.w;
    assert.ok(Math.abs(box[0] - Math.max(0, (x2 - r.x) * 100 / r.w - radius)) < 2, JSON.stringify(box));
    assert.ok(Math.abs(box[1] - Math.max(0, (y2 - r.y) * 100 / r.h - radius)) < 2, JSON.stringify(box));
    await shot(p, 'zoom-box');
  } finally { await s.close(); }
});

test('C-245 鍵盤縮小可視高度不改倍率，框頂在圖區下 16，關框回原位', async () => {
  const s = await scene(), p = s.page;
  try {
    const r = await rect(p), x = r.x + 70, y = r.y + 70;
    await send(p, 'touchStart', [tp(1,x,y)]); await send(p, 'touchEnd', []);
    await p.waitFor("!document.querySelector('#editor').hidden");
    const before = await p.evaluate("document.querySelector('#stage').scrollTop");
    await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 500, deviceScaleFactor: 1, mobile: true });
    await p.waitFor(`Math.abs(document.querySelector('#canvas').getBoundingClientRect().top + 40 - document.querySelector('#stage').getBoundingClientRect().top - 16) < 3`);
    assert.ok(Math.abs((await rect(p)).w - r.w) < .1);
    await shot(p, 'keyboard');
    await p.evaluate("document.querySelector('#close').click()");
    assert.ok(Math.abs(await p.evaluate("document.querySelector('#stage').scrollTop") - before) < 1);
    await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const again = await rect(p);
    await send(p, 'touchStart', [tp(2,again.x+70,again.y+70)]); await send(p, 'touchEnd', []);
    await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 200, deviceScaleFactor: 1, mobile: true });
    await p.waitFor("document.documentElement.hasAttribute('data-short')");
    assert.ok(Math.abs((await rect(p)).w - r.w) < .1);
    const view = await p.evaluate(`(() => {const c=document.querySelector('#canvas').getBoundingClientRect(), st=document.querySelector('#stage').getBoundingClientRect(), e=document.querySelector('#editor').getBoundingClientRect(); return {top:c.top+40-st.top,bottom:c.top+40,editor:e.top};})()`);
    assert.ok(Math.abs(view.top - 16) < 3 && view.bottom < view.editor, JSON.stringify(view));
  } finally { await s.close(); }
});

test('C-246 長圖開啟時填寬且停在頂端', async () => {
  const s = await scene('touch&long'), p = s.page;
  try {
    const result = await p.evaluate(`(() => {const c = document.querySelector('#canvas').getBoundingClientRect(), st = document.querySelector('#stage'); return {width:c.width, available:st.clientWidth, top:st.scrollTop};})()`);
    assert.ok(result.width >= result.available - 30);
    assert.equal(result.top, 0);
    await shot(p, 'long');
  } finally { await s.close(); }
});

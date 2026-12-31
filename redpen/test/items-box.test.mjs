// 元素框的形狀（C-19）：拍圖時量到的元素框要是 {x,y,w,h}，多餘或缺少的欄位、非有限數都擋。假的 browser 物件，不開 Chrome。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { renderPage } from '../lib/render/page.mjs';

const PNG = Buffer.from(deflateSync(Buffer.from([0]))).toString('base64');
// 元素清單的回傳值由 items 給；其他量測的回傳與 render-fix1 的假 browser 相同
function fakeBrowser(items) {
  const listeners = new Set();
  const emit = event => { for (const l of [...listeners]) l(event); };
  const evaluateValue = expression => {
    if (expression.includes('scrollTo')) return undefined;
    if (expression.includes('scrollWidth')) return { width: 1000, height: 10000 };
    if (expression.includes('CSS.escape')) return items;
    return [[0, 0]];
  };
  return {
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async send(method, params = {}) {
      if (method === 'Target.createTarget') return { targetId: 't' };
      if (method === 'Target.attachToTarget') return { sessionId: 's' };
      if (method === 'Page.navigate') { setImmediate(() => emit({ method: 'Page.loadEventFired', sessionId: 's', params: {} })); return {}; }
      if (method === 'Runtime.evaluate') return { result: { value: evaluateValue(params.expression) } };
      if (method === 'Page.captureScreenshot') return { data: PNG };
      if (method === 'Target.closeTarget') return {};
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      return {};
    },
  };
}

const item = box => [{ id: '#x', box, parent: null, text: 'x', line: null }];
const render = items => renderPage(fakeBrowser(items), { main: { name: 'p.html', bytes: Buffer.from('<p>x</p>'), type: 'text/html' }, folder: null });

test('C-19 元素框是 {x,y,w,h} → 照常拍完，框原樣進結果', async () => {
  const page = await render(item({ x: 2, y: 4, w: 6, h: 8 }));
  assert.deepEqual(page.pages[0].items[0].box, { x: 2, y: 4, w: 6, h: 8 });
});

test('C-19 元素框不合形狀（陣列、缺欄位、多欄位、非有限數、字串）→ 拋「拍圖時元素的資料不合規則」', async () => {
  const bad = [
    [2, 4, 6, 8],
    { x: 2, y: 4, w: 6 },
    { x: 2, y: 4, w: 6, h: 8, z: 1 },
    { x: 2, y: 4, w: 6, h: NaN },
    { x: 2, y: 4, w: 6, h: Infinity },
    { x: '2', y: 4, w: 6, h: 8 },
    null,
  ];
  for (const box of bad) {
    await assert.rejects(render(item(box)), /拍圖時元素的資料不合規則/, JSON.stringify(box));
  }
});

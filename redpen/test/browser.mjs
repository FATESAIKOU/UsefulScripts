import { launch } from '../lib/chrome.mjs';

// 每一個等待都有時限：卡住時丟出看得懂的錯誤，不讓整組測試掛住
const CDP_TIMEOUT = 20000;
const LAUNCH_TIMEOUT = 30000;
const CLOSE_TIMEOUT = 5000;

export function withTimeout(promise, ms, label) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`逾時（${ms / 1000} 秒）：${label}`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// 測試用的無頭 Chrome：滑鼠、鍵盤、輸入法都走 CDP 的輸入事件，不直接呼叫頁面的函式。
export function openBrowser() {
  // 開不起來時講清楚是哪個 Chrome（CHROME 的值），不只丟出管道的底層錯誤
  const started = launch(['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
    .catch(error => { throw new Error(`測試瀏覽器開不起來（CHROME=${process.env.CHROME || '預設'}）：${error.message}`, { cause: error }); });
  return withTimeout(started, LAUNCH_TIMEOUT, 'Chrome 啟動');
}

const KEYS = {
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Escape: 27, Enter: 13,
};

function keyInfo(key) {
  if (key in KEYS) return { code: key, windowsVirtualKeyCode: KEYS[key] };
  if (/^\d$/.test(key)) return { code: `Digit${key}`, windowsVirtualKeyCode: 48 + Number(key), text: key };
  const upper = key.toUpperCase();
  return { code: `Key${upper}`, windowsVirtualKeyCode: upper.charCodeAt(0), text: key };
}

export async function openPage(browser, url) {
  const rawSend = (method, params = {}, sessionId) => withTimeout(browser.send(method, params, sessionId), CDP_TIMEOUT, `CDP ${method}`);
  const { targetId } = await rawSend('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await rawSend('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => rawSend(method, params, sessionId);
  const errors = [];
  browser.on(event => {
    if (event.sessionId === sessionId && event.method === 'Runtime.exceptionThrown') {
      errors.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  const loaded = new Promise(resolve => {
    const off = browser.on(event => {
      if (event.sessionId === sessionId && event.method === 'Page.loadEventFired') { off(); resolve(); }
    });
  });
  // 離開提醒（beforeunload）會跳出對話框：自動接受，不然會擋住關分頁與之後的操作
  browser.on(event => {
    if (event.sessionId === sessionId && event.method === 'Page.javascriptDialogOpening') {
      rawSend('Page.handleJavaScriptDialog', { accept: true }, sessionId).catch(() => {});
    }
  });
  await send('Page.navigate', { url });
  await withTimeout(loaded, CDP_TIMEOUT, '頁面載入（load 事件）');

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }

  // 等條件成立：每 10 毫秒看一次狀態，5 秒內沒成立就失敗
  async function waitFor(expression, timeout = 5000) {
    return evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        let ok = false;
        try { ok = Boolean(${expression}); } catch { ok = false; }
        if (ok) { clearInterval(timer); resolve(true); }
        else if (Date.now() - start > ${timeout}) { clearInterval(timer); reject(new Error('逾時：' + ${JSON.stringify(expression)})); }
      }, 10);
    })`);
  }

  async function press(key, { modifiers = 0, keyCode, repeat = false } = {}) {
    const info = keyInfo(key);
    const base = {
      key, code: info.code, windowsVirtualKeyCode: keyCode ?? info.windowsVirtualKeyCode, modifiers,
    };
    const text = key === 'Enter' ? '\r' : (modifiers ? undefined : info.text);
    // repeat：按住不放產生的重複鍵（keydown 的 repeat 旗標為 true）
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, text, unmodifiedText: text, autoRepeat: repeat });
    if (!repeat) await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  async function type(text) {
    await send('Input.insertText', { text });
  }

  async function mouse(type, x, y, buttons = 1) {
    await send('Input.dispatchMouseEvent', {
      type, x, y,
      button: type === 'mouseMoved' && buttons === 0 ? 'none' : 'left',
      buttons: type === 'mouseReleased' ? 0 : buttons,
      clickCount: type === 'mouseMoved' ? 0 : 1,
    });
  }

  // 以畫布的比例座標換成視窗座標（0,0 是左上，1,1 是右下）
  async function canvasXY(fx, fy) {
    const [left, top, width, height] = await evaluate(`(() => {
      const r = document.querySelector('#canvas').getBoundingClientRect();
      return [r.left, r.top, r.width, r.height];
    })()`);
    return [left + width * fx, top + height * fy];
  }

  async function click(fx, fy) {
    const [x, y] = await canvasXY(fx, fy);
    await mouse('mouseMoved', x, y, 0);
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
  }

  async function drag(from, to) {
    const [x0, y0] = await canvasXY(...from);
    const [x1, y1] = await canvasXY(...to);
    await mouse('mouseMoved', x0, y0, 0);
    await mouse('mousePressed', x0, y0);
    await mouse('mouseMoved', (x0 + x1) / 2, (y0 + y1) / 2);
    await mouse('mouseMoved', x1, y1);
    await mouse('mouseReleased', x1, y1);
  }

  // 讀畫布上的一個像素（畫布的原始尺寸座標）
  async function pixel(x, y) {
    return evaluate(`(() => {
      const c = document.querySelector('#canvas');
      return [...c.getContext('2d').getImageData(${x}, ${y}, 1, 1).data];
    })()`);
  }

  return {
    evaluate, waitFor, press, type, mouse, click, drag, canvasXY, pixel, errors,
    async close() {
      await withTimeout(browser.send('Target.closeTarget', { targetId }), CLOSE_TIMEOUT, '關閉分頁').catch(() => {});
    },
    send, sessionId,
  };
}

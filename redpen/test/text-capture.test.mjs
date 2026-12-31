// 純文字的分塊拍圖（C-114）：每一塊先把視窗高度設成該塊的高，捲到該塊，再拍（不帶 captureBeyondViewport）。會開真的無頭 Chrome，請在 flock 內跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch } from '../lib/chrome.mjs';
import { render } from '../lib/render/index.mjs';
import { snapshot } from '../lib/store.mjs';

// 記錄 browser.send 的呼叫，供檢查拍圖的參數
function recording(browser, calls) {
  const send = browser.send.bind(browser);
  return Object.assign(Object.create(browser), {
    send(method, params, sessionId) {
      calls.push({ method, params });
      return send(method, params, sessionId);
    },
  });
}

test('C-114 純文字每一塊：先設視窗高度，拍圖不帶 captureBeyondViewport，每張 PNG 寬 2560、高＝那一塊', async () => {
  const d = mkdtempSync(path.join(tmpdir(), 'redpen-textcap-'));
  try {
    // 900 行約 37800 像素 → 5 塊
    const file = path.join(d, 'long.txt');
    writeFileSync(file, Array.from({ length: 900 }, (_, i) => `第 ${i + 1} 行 abc`).join('\n'));
    const browser = await launch();
    const calls = [];
    try {
      const result = await render(recording(browser, calls), snapshot(file), '.txt');
      const tiles = result.pages[0].tiles;
      assert.ok(tiles.length >= 4, `實際 ${tiles.length} 塊`);
      const captures = calls.filter(c => c.method === 'Page.captureScreenshot');
      assert.equal(captures.length, tiles.length);
      for (const c of captures) assert.equal(c.params.captureBeyondViewport, undefined, '文字檔不帶 captureBeyondViewport');
      // 每一次拍之前，視窗高度都設成那一塊的 CSS 高
      tiles.forEach((tile, i) => {
        const before = calls.filter((c, k) => c.method === 'Emulation.setDeviceMetricsOverride' && calls.indexOf(captures[i]) > k);
        const last = before[before.length - 1];
        assert.ok(last, `第 ${i + 1} 塊拍之前要先設視窗高度`);
        assert.equal(last.params.height, tile.height / 2, `第 ${i + 1} 塊的視窗高＝那一塊的 CSS 高`);
      });
      for (const tile of tiles) {
        const w = tile.png.readUInt32BE(16), h = tile.png.readUInt32BE(20);
        assert.equal(w, 2560);
        assert.equal(h, tile.height);
      }
    } finally { await browser.close(); }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

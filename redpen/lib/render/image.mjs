import { readFileSync } from 'node:fs';

// 單邊上限：畫面的畫布在 65535 px 以上會整片空白（Linux 實測）；Mac 沒量過，見 DESIGN 第 8 節。
export const MAX_SIDE = 65535;
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const typeOf = extension => {
  const type = TYPES[extension.toLowerCase()];
  if (!type) throw new Error('目前只支援 PNG、JPEG、WebP、GIF 圖片');
  return type;
};
const coreModule = () => `data:text/javascript;base64,${readFileSync(new URL('../../core/core.js', import.meta.url)).toString('base64')}`;

// 在一個分頁裡開圖（同 renderImage 的解碼），回傳這張圖在 Chrome 裡的實際寬高。
async function withImage(browser, bytes, extension, body) {
  const type = typeOf(extension);
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  try {
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const url = `data:${type};base64,${bytes.toString('base64')}`;
    return await body(sessionId, url);
  } finally {
    await browser.send('Target.closeTarget', { targetId }).catch(() => {});
  }
}

/** Decode image dimensions in Chrome, including EXIF orientation. */
export async function renderImage(browser, bytes, extension) {
  return withImage(browser, bytes, extension, async (sessionId, url) => {
    const expression = `(async () => { const image = new Image(); image.src = ${JSON.stringify(url)}; await image.decode(); return { width: image.naturalWidth, height: image.naturalHeight }; })()`;
    const result = await browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (result.exceptionDetails || !result.result.value?.width || !result.result.value?.height) throw new Error('圖片無法解碼');
    const { width, height } = result.result.value;
    if (width > MAX_SIDE || height > MAX_SIDE) throw new Error(`寬或高超過 65535 px（${width}×${height}），畫面畫不出來`);
    return { kind: 'image', type: typeOf(extension), warnings: [], pages: [{ width, height, tiles: [{ png: bytes, y: 0, height }], items: [] }] };
  });
}

/**
 * 手機回覆的截圖：同一個分頁解碼、核對寬高（不符就拋錯），用 core.drawShot 畫紅框。
 * 回傳順序同 shots 的 Buffer（PNG）。
 */
export async function renderShots(browser, bytes, extension, { width, height, shots, marks }) {
  if (shots.length === 0) return [];
  return withImage(browser, bytes, extension, async (sessionId, url) => {
    const expression = `(async () => {
      const image = new Image(); image.src = ${JSON.stringify(url)}; await image.decode();
      if (image.naturalWidth !== ${width} || image.naturalHeight !== ${height}) return { size: [image.naturalWidth, image.naturalHeight] };
      const { drawShot } = await import(${JSON.stringify(coreModule())});
      const tiles = [{ image, y: 0, height: image.naturalHeight }];
      return { images: ${JSON.stringify(shots)}.map(shot => {
        const canvas = document.createElement('canvas');
        canvas.width = shot.width; canvas.height = shot.height;
        drawShot(canvas.getContext('2d'), tiles, shot, ${JSON.stringify(marks)});
        return canvas.toDataURL('image/png').split(',')[1];
      }) };
    })()`;
    const result = await browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (result.exceptionDetails) throw new Error('圖片無法解碼');
    const value = result.result.value;
    if (value.size) throw new Error(`寬高與回覆不符（實際 ${value.size[0]}×${value.size[1]}）`);
    return value.images.map(data => Buffer.from(data, 'base64'));
  });
}

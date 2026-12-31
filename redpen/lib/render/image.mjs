/** Decode image dimensions in Chrome, including EXIF orientation. */
export async function renderImage(browser, bytes, extension) {
  const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
  const type = types[extension.toLowerCase()];
  if (!type) throw new Error('目前只支援 PNG、JPEG、WebP、GIF 圖片');
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  try {
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const url = `data:${type};base64,${bytes.toString('base64')}`;
    const expression = `(async () => { const image = new Image(); image.src = ${JSON.stringify(url)}; await image.decode(); return { width: image.naturalWidth, height: image.naturalHeight }; })()`;
    const result = await browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (result.exceptionDetails || !result.result.value?.width || !result.result.value?.height) throw new Error('圖片無法解碼');
    const { width, height } = result.result.value;
    return { kind: 'image', warnings: [], pages: [{ width, height, tiles: [{ png: bytes, y: 0, height }], items: [] }] };
  } finally {
    await browser.send('Target.closeTarget', { targetId }).catch(() => {});
  }
}

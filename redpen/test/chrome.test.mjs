import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from '../lib/chrome.mjs';

test('C-8 Chrome pipe opens a page, accepts input and closes', async () => {
  const browser = await launch();
  const profile = browser.profile;
  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    await browser.send('Runtime.evaluate', { expression: 'document.body.innerHTML = "<input autofocus>"' }, sessionId);
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 10, button: 'left', clickCount: 1 }, sessionId);
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10, y: 10, button: 'left', clickCount: 1 }, sessionId);
    await browser.send('Input.insertText', { text: 'hello' }, sessionId);
    const result = await browser.send('Runtime.evaluate', { expression: 'document.querySelector("input").value', returnByValue: true }, sessionId);
    assert.equal(result.result.value, 'hello');
  } finally {
    await browser.close();
  }
  const { access } = await import('node:fs/promises');
  await assert.rejects(access(profile));
});

// Service worker: opens/focuses app.html and obtains tab-capture stream ids.
// No network access of any kind.

const APP_URL = chrome.runtime.getURL('app.html');

async function getState() {
  return (await chrome.storage.session.get(['appTabId', 'target'])) ?? {};
}

chrome.action.onClicked.addListener(async (tab) => {
  const { appTabId } = await getState();

  // Clicking the icon on the app tab itself must not replace the recorded target.
  if (tab?.id !== undefined && tab.id !== appTabId && tab.url !== APP_URL) {
    await chrome.storage.session.set({
      target: { tabId: tab.id, title: tab.title ?? '' },
    });
  }

  if (appTabId !== undefined) {
    try {
      const appTab = await chrome.tabs.update(appTabId, { active: true });
      await chrome.windows.update(appTab.windowId, { focused: true });
      return;
    } catch {
      // The app tab was closed; open a new one.
    }
  }
  const created = await chrome.tabs.create({ url: APP_URL });
  await chrome.storage.session.set({ appTabId: created.id });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;

  if (message?.type === 'get-target') {
    getState().then(({ target }) => sendResponse({ target: target ?? null }));
    return true;
  }

  if (message?.type === 'get-tab-stream-id') {
    (async () => {
      const { target } = await getState();
      if (!target) {
        sendResponse({ error: 'no-target-tab' });
        return;
      }
      try {
        const streamId = await chrome.tabCapture.getMediaStreamId({
          targetTabId: target.tabId,
          consumerTabId: sender.tab?.id,
        });
        sendResponse({ streamId });
      } catch (err) {
        sendResponse({ error: String(err?.message ?? err) });
      }
    })();
    return true;
  }

  return false;
});

// Service worker: opens/focuses app.html when the toolbar icon is clicked.
// No network access of any kind.

const APP_URL = chrome.runtime.getURL('app.html');

async function getState() {
  return (await chrome.storage.session.get(['appTabId'])) ?? {};
}

chrome.action.onClicked.addListener(async () => {
  const { appTabId } = await getState();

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

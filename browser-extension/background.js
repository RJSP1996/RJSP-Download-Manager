const HOST_NAME = 'com.vektor.downloadmanager';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'vektor-send-link',
    title: 'Download with Vektor',
    contexts: ['link'],
  });
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === 'vektor-send-link' && info.linkUrl) {
    chrome.runtime.sendNativeMessage(HOST_NAME, { url: info.linkUrl }, () => {
      void chrome.runtime.lastError;
    });
  }
});

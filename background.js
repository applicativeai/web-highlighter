// Service worker: opens the dashboard and side panel, and takes you to a
// highlight (opening its page if needed, then scrolling to it).
importScripts('storage.js');

const DASHBOARD = chrome.runtime.getURL('dashboard.html');

// Toolbar icon: open the dashboard (reuse it if already open).
chrome.action.onClicked.addListener(() => openDashboard());

async function openDashboard() {
  const [tab] = await chrome.tabs.query({ url: DASHBOARD });
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: DASHBOARD });
  }
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  // Right-click on the toolbar icon: "Show this page's highlights".
  // (The callback reads lastError: the item may already exist after an update.)
  chrome.contextMenus.create({
    id: 'side-panel',
    title: "Show this page's highlights (side panel)",
    contexts: ['action'],
  }, () => void chrome.runtime.lastError);

  // After an install or update, load the new copy into tabs that are already open,
  // so they don't need a reload (lifecycle.js makes the old copy step aside).
  if (reason !== 'install' && reason !== 'update') return;
  const files = chrome.runtime.getManifest().content_scripts[0].js;
  for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] })) {
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files }).catch(() => {});
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'side-panel' && tab) chrome.sidePanel.open({ windowId: tab.windowId });
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'open-side-panel' && tab) chrome.sidePanel.open({ windowId: tab.windowId });
});

// Only the dashboard and side panel (extension pages) send these; content
// scripts on web pages may not, and only web page links are opened.
const fromExtensionPage = (sender) => !!sender.url?.startsWith(chrome.runtime.getURL(''));

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!fromExtensionPage(sender)) return;
  if (msg?.type === 'hl-open') {
    if (!/^(https?|file):/.test(msg.url)) return reply(false);
    openAndScroll(msg.url, msg.id).then(reply, () => reply(false));
    return true;
  }
  if (msg?.type === 'hl-dashboard') {
    openDashboard().then(() => reply(true), () => reply(false));
    return true;
  }
});

// Go to a highlight: use a tab already showing the page, else open one.
async function openAndScroll(url, id) {
  const key = HLStore.pageKey(url);
  const tabs = await chrome.tabs.query({});
  let tab = tabs.find((t) => t.url && HLStore.pageKey(t.url) === key);
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    tab = await chrome.tabs.create({ url });
  }
  // The page may still be loading: keep asking its content script for ~20s.
  for (let i = 0; i < 40; i++) {
    try {
      const ok = await chrome.tabs.sendMessage(tab.id, { type: 'hl-scroll', id });
      if (ok) return true;
    } catch {
      // content script not ready yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

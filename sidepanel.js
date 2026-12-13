// Side panel: the highlights and notes of the page in the current tab.

const { h, card, deleted, readingOrder, openHighlight, refreshWhenIdle } = HLItems;
const list = document.getElementById('list');
const title = document.getElementById('title');
const sub = document.getElementById('sub');

let tab = null;
let renders = 0; // a newer render makes an older, slower one drop its result

async function currentTab() {
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return t || null;
}

async function render() {
  const run = ++renders;
  const t = await currentTab();
  if (run !== renders) return;
  tab = t;
  if (!tab?.url) {
    title.textContent = 'This page';
    sub.textContent = '';
    list.replaceChildren(h('div', { class: 'empty' }, 'No page open.'));
    return;
  }
  const key = HLStore.pageKey(tab.url);
  const saved = await HLStore.getForUrl(tab.url);
  if (run !== renders) return;
  const ids = new Set(saved.map((it) => it.id));
  const items = [...saved, ...[...deleted.values()].filter((it) => it.pageKey === key && !ids.has(it.id))].sort(readingOrder);
  title.textContent = tab.title || tab.url;

  // Ask the page which highlights it could not find in its current text.
  let missing = new Set();
  try {
    const st = await chrome.tabs.sendMessage(tab.id, { type: 'hl-status' });
    missing = new Set(st?.missing || []);
  } catch {
    // no content script on this page (chrome:// pages, the Web Store, not reloaded yet)
  }
  if (run !== renders) return;

  const n = saved.length;
  sub.textContent = n ? `${n} highlight${n === 1 ? '' : 's'}` : '';
  list.replaceChildren();
  if (!items.length) {
    list.append(h('div', { class: 'empty' }, /^(https?|file):/.test(tab.url)
      ? 'No highlights on this page yet. Select text and pick a color.'
      : 'Highlights work on web pages only.'));
    return;
  }
  for (const it of items) list.append(card(it, { onOpen: openHighlight, missing: missing.has(it.id) }));
}

const refresh = refreshWhenIdle(render);

HLStore.onChange(refresh);
chrome.tabs.onActivated.addListener(refresh);
chrome.windows.onFocusChanged.addListener(refresh);
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id === tab?.id && (info.url || info.title || info.status === 'complete')) refresh();
});
document.getElementById('all').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'hl-dashboard' }));

render();

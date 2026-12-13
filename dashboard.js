// Dashboard: every highlight, grouped by page (most recently active page
// first), with search and Markdown / JSON export of what is listed.

const { h, card, deleted, fmtDate, readingOrder, copyButton, openHighlight, isTyping, refreshWhenIdle } = HLItems;
const { quoteMarkdown, noteMarkdown } = HLShared;
const list = document.getElementById('list');
const q = document.getElementById('q');
const count = document.getElementById('count');

let all = [];
let shown = []; // pages currently listed: [{ key, url, title, items }]

function groupByPage(items) {
  const pages = new Map();
  for (const it of items) {
    let p = pages.get(it.pageKey);
    if (!p) pages.set(it.pageKey, (p = { key: it.pageKey, url: it.url, title: it.title, items: [], latest: 0 }));
    p.items.push(it);
    const t = Math.max(it.created, it.updated || 0);
    if (t > p.latest) {
      p.latest = t;
      p.title = it.title || p.title;
      p.url = it.url;
    }
  }
  const out = [...pages.values()];
  for (const p of out) {
    p.items.sort(readingOrder);
    p.url = p.key; // link to the page itself, without any #fragment
  }
  out.sort((a, b) => b.latest - a.latest);
  return out;
}

// Every word must appear in the text, note, title or URL.
function matches(it, words) {
  const hay = `${it.text}\n${it.note}\n${it.title}\n${it.url}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

// Copy everything listed (respects the search) as Markdown (toMarkdown is below).
const copyAll = copyButton(() => toMarkdown(shown), 'Copy all highlights and notes listed below', 'Copy all');
copyAll.id = 'copyAllBtn';
document.getElementById('copyAll').replaceWith(copyAll);

function render() {
  const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
  // Keep just-deleted highlights in place so their Undo row stays put.
  const ids = new Set(all.map((it) => it.id));
  const pool = [...all, ...[...deleted.values()].filter((it) => !ids.has(it.id))];
  const items = words.length ? pool.filter((it) => matches(it, words)) : pool;
  shown = groupByPage(items);
  const n = items.filter((it) => !deleted.has(it.id)).length;
  count.textContent = words.length
    ? `${n} of ${all.length} highlight${all.length === 1 ? '' : 's'}`
    : `${n} highlight${n === 1 ? '' : 's'} on ${shown.length} page${shown.length === 1 ? '' : 's'}`;
  document.getElementById('md').disabled = document.getElementById('json').disabled = copyAll.disabled = !n;

  const scroll = window.scrollY;
  list.replaceChildren();
  if (!all.length) {
    list.append(h('div', { class: 'empty' }, 'No highlights yet. Select text on any web page and pick a color.'));
    return;
  }
  if (!n) {
    list.append(h('div', { class: 'empty' }, 'Nothing matches your search.'));
    return;
  }
  for (const p of shown) {
    list.append(
      h('section', { class: 'page' },
        h('h2', {}, h('a', { href: p.url, target: '_blank', rel: 'noopener' }, p.title || p.url)),
        h('div', { class: 'url' }, h('a', { href: p.url, target: '_blank', rel: 'noopener' }, p.url), ' · ', fmtDate(p.latest)),
        p.items.map((it) => card(it, { onOpen: openHighlight })),
      ),
    );
  }
  window.scrollTo(0, scroll);
}

async function load() {
  all = await HLStore.getAll();
  render();
}

// Re-render on changes from pages, but not while a note is being typed here.
HLStore.onChange(refreshWhenIdle(load));

q.addEventListener('input', render);
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== q && !isTyping()) {
    e.preventDefault();
    q.focus();
  }
});

// ---------- export ----------

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const stamp = () => new Date().toISOString().slice(0, 10);

function toMarkdown(pages) {
  const out = [`# Highlights`, '', `Exported ${new Date().toLocaleString()}`, ''];
  for (const p of pages) {
    out.push(`## ${(p.title || p.url).replace(/\n/g, ' ')}`, '', p.url, '');
    for (const it of p.items) {
      out.push(quoteMarkdown(it.text), '');
      if (it.note?.trim()) out.push(noteMarkdown(it.note), '');
    }
  }
  return out.join('\n');
}

document.getElementById('md').addEventListener('click', () => {
  download(`highlights-${stamp()}.md`, toMarkdown(shown), 'text/markdown');
});

document.getElementById('json').addEventListener('click', () => {
  const data = {
    exported: new Date().toISOString(),
    pages: shown.map((p) => ({
      url: p.url,
      title: p.title,
      highlights: p.items.map(({ id, text, note, color, url, title, created, updated, anchor }) => ({
        id, text, note, color, url, title,
        created: new Date(created).toISOString(),
        updated: new Date(updated).toISOString(),
        anchor,
      })),
    })),
  };
  download(`highlights-${stamp()}.json`, JSON.stringify(data, null, 2), 'application/json');
});

load();

// Storage layer. Every read and write of highlights goes through this file,
// so a later sync (for example to Notion) only has to hook in here.
//
// Data lives in chrome.storage.local, one key per highlight: "hl:<id>".
// A highlight looks like:
//   { id, url, pageKey, title, text, note, color,
//     anchor: { exact, prefix, suffix, start },
//     created, updated }
// pageKey is the URL without its #fragment; it is what we match pages on.
//
// This is a classic script (not a module) because content scripts cannot be
// modules. It defines one global, HLStore, in pages, content scripts and the
// service worker alike.

(() => {
  const PREFIX = 'hl:';
  const life = globalThis.__hlLife; // set by lifecycle.js in pages only
  const area = () => chrome.storage.local;

  // Same page = same URL without the #fragment.
  function pageKey(url) {
    try {
      const u = new URL(url);
      u.hash = '';
      return u.href;
    } catch {
      return String(url).split('#')[0];
    }
  }

  function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  async function getAll() {
    const all = await area().get(null);
    return Object.keys(all)
      .filter((k) => k.startsWith(PREFIX))
      .map((k) => all[k]);
  }

  async function getForUrl(url) {
    const key = pageKey(url);
    return (await getAll()).filter((h) => h.pageKey === key);
  }

  async function get(id) {
    const r = await area().get(PREFIX + id);
    return r[PREFIX + id] || null;
  }

  // Create a highlight. Fields not given get defaults.
  async function add(fields) {
    const now = Date.now();
    const h = {
      id: fields.id || newId(),
      url: fields.url,
      pageKey: pageKey(fields.url),
      title: fields.title || fields.url,
      text: fields.text || '',
      note: fields.note || '',
      color: fields.color || 'yellow',
      anchor: fields.anchor || null,
      created: fields.created || now,
      updated: fields.updated || now,
    };
    await area().set({ [PREFIX + h.id]: h });
    return h;
  }

  // Change some fields of a highlight (note, color, title...). Returns the new copy.
  // Updates run one after another so a quick note + color change can't overwrite each other.
  let queue = Promise.resolve();
  function update(id, patch) {
    const run = queue.then(async () => {
      const h = await get(id);
      if (!h) return null;
      const next = { ...h, ...patch, id: h.id, updated: Date.now() };
      await area().set({ [PREFIX + id]: next });
      return next;
    });
    queue = run.catch(() => {});
    return run;
  }

  async function remove(id) {
    await area().remove(PREFIX + id);
  }

  // Put back a highlight exactly as it was (used by Undo after a delete).
  async function restore(h) {
    await area().set({ [PREFIX + h.id]: h });
  }

  // Calls cb({ changed: [highlight], removed: [id] }) whenever highlights change,
  // from any tab, the dashboard or the side panel.
  function onChange(cb) {
    const listener = (changes, areaName) => {
      if (areaName !== 'local') return;
      const changed = [];
      const removed = [];
      for (const [k, v] of Object.entries(changes)) {
        if (!k.startsWith(PREFIX)) continue;
        if (v.newValue) changed.push(v.newValue);
        else removed.push(k.slice(PREFIX.length));
      }
      if (life && !life.alive()) return; // a newer copy took over this tab
      if (changed.length || removed.length) cb({ changed, removed });
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }

  // Small settings (not highlights), one key each: "pref:<name>".
  async function getPref(name, fallback) {
    const r = await area().get('pref:' + name);
    return r['pref:' + name] ?? fallback;
  }
  function setPref(name, value) {
    return area().set({ ['pref:' + name]: value });
  }
  // Calls cb(name, value) when a setting changes, from any tab. Returns a function that stops it.
  function onPref(cb) {
    const listener = (changes, areaName) => {
      if (areaName !== 'local' || (life && !life.alive())) return;
      for (const [k, v] of Object.entries(changes)) if (k.startsWith('pref:')) cb(k.slice(5), v.newValue);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }

  // Highlight colors: name -> background shown on the page.
  const COLORS = {
    yellow: '#fff1a8',
    green: '#c9f2c7',
    blue: '#cfe6ff',
    pink: '#ffd3e6',
    purple: '#e4d7ff',
    underline: 'transparent', // no fill: a subtle underline instead
  };

  globalThis.HLStore = { COLORS, pageKey, newId, getAll, getForUrl, get, add, update, remove, restore, onChange, getPref, setPref, onPref };
})();

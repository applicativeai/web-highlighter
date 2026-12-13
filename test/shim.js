// Minimal chrome.* stand-in so the content script runs in a plain page
// (handy in any browser without loading the extension). Data goes to localStorage.
(() => {
  const KEY = 'wh-shim-storage';
  const read = () => JSON.parse(localStorage.getItem(KEY) || '{}');
  const write = (d) => localStorage.setItem(KEY, JSON.stringify(d));
  const listeners = [];
  const fire = (changes) => setTimeout(() => listeners.forEach((l) => l(changes, 'local')));
  window.chrome = {
    storage: {
      local: {
        async get(keys) {
          const d = read();
          if (keys == null) return d;
          const ks = typeof keys === 'string' ? [keys] : keys;
          return Object.fromEntries(ks.filter((k) => k in d).map((k) => [k, d[k]]));
        },
        async set(obj) {
          const d = read(); const ch = {};
          for (const [k, v] of Object.entries(obj)) { ch[k] = { oldValue: d[k], newValue: v }; d[k] = v; }
          write(d); fire(ch);
        },
        async remove(k) {
          const d = read(); const ch = { [k]: { oldValue: d[k] } };
          delete d[k]; write(d); fire(ch);
        },
      },
      onChanged: { addListener: (l) => listeners.push(l), removeListener: () => {} },
    },
    runtime: { id: 'shim', onMessage: { addListener() {} } },
  };
})();

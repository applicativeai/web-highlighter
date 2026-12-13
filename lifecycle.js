// Loaded first on every page. Lets a freshly updated copy of the extension
// take over a tab from the old copy, so pages never need a reload after an
// update:
// - the new copy fires 'web-hl-takeover'; the old copy stops all its
//   listeners, observers and timers, restores the page and removes its UI;
// - if the old copy predates this file and does not respond, the new copy
//   stands down and asks for one page reload instead;
// - if the extension is gone (removed or reloaded with no new copy), the old
//   copy says "reload this page" the next time text is selected, instead of
//   failing silently.

(() => {
  const g = globalThis;
  // Originals, captured once even if an old copy shares this world.
  const O = (g.__hlOrig ||= {
    ael: EventTarget.prototype.addEventListener,
    st: g.setTimeout,
    si: g.setInterval,
    raf: g.requestAnimationFrame,
    MO: g.MutationObserver,
    RO: g.ResizeObserver,
    IO: g.IntersectionObserver,
  });

  g.__hlLegacy = false;
  // Tell any old copy to step aside (DOM events reach every script world).
  document.dispatchEvent(new CustomEvent('web-hl-takeover'));
  if (document.querySelector('web-hl-ui, web-hl-notes')) {
    // An old copy without this file is still running: don't fight it.
    g.__hlLegacy = true;
    toast('Web Highlighter was updated. Reload this page once to keep highlighting.');
    return;
  }

  document.documentElement.dataset.hlGen = Math.random().toString(36).slice(2, 8); // which copy is live (for tests)
  const ac = new AbortController();
  let dead = false;
  const cleanups = [];
  const observers = new Set();

  // Every listener this copy adds is tied to its abort signal.
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    if (dead) return;
    const o = typeof opts === 'object' && opts ? { ...opts } : { capture: !!opts };
    if (!o.signal) o.signal = ac.signal;
    return O.ael.call(this, type, fn, o);
  };
  const guard = (fn) => (typeof fn === 'function' ? (...a) => { if (!dead) fn(...a); } : fn);
  g.setTimeout = (fn, ...a) => O.st.call(g, guard(fn), ...a);
  g.setInterval = (fn, ...a) => O.si.call(g, guard(fn), ...a);
  g.requestAnimationFrame = (fn) => O.raf.call(g, guard(fn));
  // Observers are tracked while observing, so stop() can disconnect them
  // (and a disconnected one is not kept alive by the set).
  const track = (C) => C && class extends C {
    constructor(cb, ...a) {
      super(guard(cb), ...a);
    }
    observe(...a) {
      observers.add(this);
      return super.observe(...a);
    }
    disconnect() {
      observers.delete(this);
      return super.disconnect();
    }
  };
  g.MutationObserver = track(O.MO);
  g.ResizeObserver = track(O.RO);
  if (O.IO) g.IntersectionObserver = track(O.IO);

  function stop() {
    if (dead) return;
    for (const f of cleanups.splice(0)) {
      try { f(); } catch {}
    }
    dead = true;
    ac.abort();
    for (const o of observers) o.disconnect();
    observers.clear();
    // Remove this copy's UI and unwrap its highlights (the new copy repaints).
    for (const el of document.querySelectorAll('web-hl-ui, web-hl-notes')) el.remove();
    for (const el of document.querySelectorAll('web-hl')) {
      const p = el.parentNode;
      if (!p) continue;
      while (el.firstChild) p.insertBefore(el.firstChild, el);
      el.remove();
      p.normalize();
    }
  }
  O.ael.call(document, 'web-hl-takeover', stop, { once: true });

  // Extension gone with no new copy: say so on the next selection.
  let warned = false;
  O.ael.call(document, 'mouseup', () => {
    if (dead || warned || chrome.runtime?.id) return;
    if (!String(getSelection() || '').trim()) return;
    warned = true;
    toast('Web Highlighter was updated or turned off. Reload this page to keep highlighting.');
  }, { signal: ac.signal });

  g.__hlLife = {
    alive: () => !dead,
    onStop: (f) => cleanups.push(f),
  };

  function toast(msg) {
    const host = document.createElement('web-hl-toast');
    host.style.cssText = 'all: initial !important; position: fixed !important; z-index: 2147483647 !important; right: 16px !important; bottom: 16px !important;';
    const sh = host.attachShadow({ mode: 'open' });
    sh.innerHTML = `<style>
      div { font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: #1c1b22;
        background: #fff; border: 1px solid #e3e1ea; border-left: 4px solid #7c3aed; border-radius: 8px;
        box-shadow: 0 4px 16px rgba(20,16,40,.14); padding: 8px 10px; display: flex; gap: 10px; align-items: center; max-width: 360px; }
      button { font: inherit; border: 0; border-radius: 6px; padding: 3px 8px; cursor: pointer; }
      .r { background: #7c3aed; color: #fff; font-weight: 600; } .x { background: none; color: #8c8a97; }
    </style><div><span></span><button class="r">Reload</button><button class="x" title="Dismiss">✕</button></div>`;
    sh.querySelector('span').textContent = msg;
    sh.querySelector('.r').onclick = () => location.reload();
    sh.querySelector('.x').onclick = () => host.remove();
    document.documentElement.appendChild(host);
  }
})();

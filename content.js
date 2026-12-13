// On-page part: the floating toolbar, saving highlights, and painting them
// back when the page is opened again. Uses HLStore (storage.js) and
// HLAnchor (anchor.js), which load before this file.

(() => {
  // lifecycle.js decides: an old copy without takeover support is still running here,
  // or this copy is already running.
  if (globalThis.__hlLegacy || !globalThis.__hlLife) return;
  if (globalThis.__webHighlighter?.()) return;
  globalThis.__webHighlighter = globalThis.__hlLife.alive;

  const { COLORS } = HLStore;
  const placed = new Map(); // id -> highlight, for highlights painted on this page
  let pending = new Map(); // id -> highlight not found on the page (yet)
  let currentKey = HLStore.pageKey(location.href);
  let restored = Promise.resolve();

  // ---------- toolbar (shadow DOM, so page CSS cannot touch it) ----------

  const host = document.createElement('web-hl-ui');
  host.style.cssText =
    'all: initial !important; position: absolute !important; top: 0 !important; left: 0 !important;' +
    'width: 0 !important; height: 0 !important; z-index: 2147483647 !important;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .bar {
        position: absolute; display: none; flex-direction: column; gap: 6px;
        font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
        color: #1c1b22; background: #fff; border: 1px solid #e3e1ea; border-radius: 10px;
        box-shadow: 0 4px 16px rgba(20, 16, 40, .14); padding: 5px; color-scheme: light;
      }
      .bar.open { display: flex; }
      .row { display: flex; align-items: center; gap: 4px; }
      .dot {
        width: 20px; height: 20px; border-radius: 50%; border: 1px solid rgba(0,0,0,.12);
        cursor: pointer; padding: 0; margin: 0 1px;
      }
      .dot:hover { transform: scale(1.12); }
      .dot.on { outline: 2px solid #7c3aed; outline-offset: 1px; }
      .sep { width: 1px; height: 18px; background: #ebeaf0; margin: 0 3px; }
      button.txt {
        font: inherit; font-size: 12px; border: 0; background: none; color: #4b4957; cursor: pointer;
        padding: 3px 7px; border-radius: 6px; display: flex; align-items: center; gap: 4px; white-space: nowrap;
      }
      button.txt:hover { background: #f3f1f8; color: #1c1b22; }
      button.del:hover { color: #c43a31; }
      textarea {
        display: none; width: 260px; min-height: 64px; max-height: 50vh; overflow-y: auto; resize: none; font: inherit; box-sizing: border-box;
        border: 1px solid #e3e1ea; border-radius: 7px; padding: 6px 8px; outline: none;
        color: #1c1b22; background: #fff;
      }
      textarea:focus { border-color: #7c3aed; box-shadow: 0 0 0 3px #f1eafe; }
      .noteOpen textarea { display: block; }
      .saved { font-size: 11px; color: #8c8a97; padding: 0 4px; display: none; }
      .noteOpen .saved { display: block; }
      .undo { display: none; }
      .gone .row, .gone textarea, .gone .saved { display: none !important; }
      .gone .undo { display: flex; align-items: center; gap: 6px; padding: 2px 4px; font-size: 12px; color: #4b4957; }
      .undo button { color: #7c3aed; font-weight: 600; }
    </style>
    <div class="bar" part="bar">
      <div class="row">
        ${Object.entries(COLORS)
          .map(([name, bg]) =>
            name === 'underline'
              ? `<button class="dot" data-color="underline" title="Underline only (no color)" style="background:#fff;border:1px solid #c9c7d2;font:600 11px/1 system-ui;color:#4b4957;text-decoration:underline;text-underline-offset:2px">U</button>`
              : `<button class="dot" data-color="${name}" title="Highlight ${name}" style="background:${bg}"></button>`)
          .join('')}
        <span class="sep"></span>
        <button class="txt note" title="Add a note">✎ Note</button>
        <button class="txt del" title="Delete highlight">✕ Delete</button>
      </div>
      <textarea placeholder="Add a note… (saves as you type)"></textarea>
      <div class="saved"></div>
      <div class="undo">Highlight deleted <button class="txt undoBtn">Undo</button></div>
    </div>`;
  const bar = shadow.querySelector('.bar');
  const noteBox = shadow.querySelector('textarea');
  // Grow the note box with its text (up to 50vh, then it scrolls).
  const growNote = () => {
    noteBox.style.height = 'auto';
    noteBox.style.height = noteBox.scrollHeight + 2 + 'px';
  };
  const valueDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  Object.defineProperty(noteBox, 'value', {
    get() { return valueDesc.get.call(this); },
    set(v) { valueDesc.set.call(this, v); requestAnimationFrame(growNote); },
  });
  noteBox.addEventListener('input', growNote);
  noteBox.addEventListener('focus', growNote);
  const savedLabel = shadow.querySelector('.saved');
  const delBtn = shadow.querySelector('.del');

  // state of the toolbar
  let mode = null; // 'new' (a fresh selection) or 'edit' (an existing highlight)
  let selRange = null; // the selection, in 'new' mode
  let editId = null; // the highlight, in 'edit' mode
  let lastDeleted = null; // highlight deleted from the toolbar, for its Undo
  let undoTimer = null;
  let noteTimer = null;

  // Ring the toolbar's color dot for color (none for null).
  const markColor = (color) => {
    for (const d of shadow.querySelectorAll('.dot')) d.classList.toggle('on', d.dataset.color === color);
  };

  // the notes column (its own shadow DOM, see notes.js)
  let cardDeleted = null; // highlight deleted from a card, for its Undo
  let cardUndoTimer = null;
  const notes = HLNotes.create({
    placed: () => placed,
    edit: () => ({
      id: mode === 'edit' ? editId : null,
      noteOpen: mode === 'edit' && bar.classList.contains('open') && bar.classList.contains('noteOpen'),
      live: noteBox.value,
    }),
    save: saveNote,
    color: (id, color) => setColor(id, color),
    remove: (id) => del(id, true),
    undo: () => undoCardDelete(),
    // close the toolbar when a card is clicked, unless it is just this card's draft
    closeToolbar(id) {
      if (!mode || mode === 'deleted') return false;
      if (mode === 'edit' && editId === id && !bar.classList.contains('noteOpen')) return false;
      hide();
      return true;
    },
  });

  function mount() {
    if (!host.isConnected) document.documentElement.appendChild(host);
  }

  // Place the bar above the rectangle (viewport coords), or below if no room.
  // With the note box open it goes below, so it never covers the highlight.
  function place(rect, below = bar.classList.contains('noteOpen')) {
    mount();
    bar.classList.add('open');
    const bw = bar.offsetWidth;
    const bh = bar.offsetHeight;
    const vw = document.documentElement.clientWidth;
    let left = rect.left + rect.width / 2 - bw / 2;
    left = Math.max(6, Math.min(left, vw - bw - 6));
    let top = below ? rect.bottom + 8 : rect.top - bh - 8;
    if (!below && top < 6) top = rect.bottom + 8;
    // host is absolutely positioned at the document origin
    const origin = host.getBoundingClientRect();
    bar.style.left = left - origin.left + 'px';
    bar.style.top = top - origin.top + 'px';
  }

  function hide() {
    flushNote();
    bar.classList.remove('open', 'noteOpen', 'gone');
    mode = null;
    selRange = null;
    editId = null;
    notes.refresh();
  }

  function showForSelection(range) {
    hide();
    mode = 'new';
    selRange = range.cloneRange();
    delBtn.style.display = 'none';
    markColor(null);
    place(range.getBoundingClientRect());
  }

  function showForHighlight(id, rect, openNote = false) {
    const h = placed.get(id);
    if (!h || (!rect && !HLAnchor.marks(id).length)) return;
    hide();
    mode = 'edit';
    editId = id;
    delBtn.style.display = '';
    markColor(h.color);
    noteBox.value = h.note || '';
    savedLabel.textContent = h.note ? 'Saved' : '';
    bar.classList.toggle('noteOpen', openNote || !!h.note);
    place(rect || rectOf(HLAnchor.marks(id)));
    if (openNote) noteBox.focus();
  }

  // Keep the page selection alive while clicking the bar.
  bar.addEventListener('mousedown', (e) => {
    if (e.target !== noteBox) e.preventDefault();
  });

  bar.addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.classList.contains('dot')) {
      const color = btn.dataset.color;
      if (mode === 'new') await createFromSelection(color, false);
      else if (mode === 'edit') await setColor(editId, color);
    } else if (btn.classList.contains('note')) {
      if (mode === 'new') await createFromSelection('yellow', true);
      else if (mode === 'edit') {
        const cur = placed.get(editId);
        if (cur && document.activeElement !== host) noteBox.value = cur.note || '';
        bar.classList.add('noteOpen');
        const rect = rectOf(HLAnchor.marks(editId));
        if (rect) place(rect);
        noteBox.focus();
        notes.refresh();
      }
    } else if (btn.classList.contains('del')) {
      if (mode === 'edit') await del(editId);
    } else if (btn.classList.contains('undoBtn')) {
      await undoDelete();
    }
  });

  noteBox.addEventListener('input', () => {
    savedLabel.textContent = 'Saving…';
    clearTimeout(noteTimer);
    noteTimer = setTimeout(flushNote, 350);
    notes.refresh();
  });
  noteBox.addEventListener('blur', () => flushNote());
  noteBox.addEventListener('keydown', (e) => {
    e.stopPropagation(); // pages with keyboard shortcuts should not see note typing
    if (e.key === 'Escape') hide();
  });
  for (const t of ['keyup', 'keypress']) noteBox.addEventListener(t, (e) => e.stopPropagation());

  function flushNote() {
    clearTimeout(noteTimer);
    noteTimer = null;
    if (mode !== 'edit' || !editId) return;
    const h = placed.get(editId);
    if (!h || (h.note || '') === noteBox.value) {
      if (h && savedLabel.textContent === 'Saving…') savedLabel.textContent = 'Saved';
      return;
    }
    const id = editId;
    saveNote(id, noteBox.value).then(() => {
      if (editId === id) savedLabel.textContent = 'Saved';
    });
  }

  // Save a note typed in the toolbar box or in a card.
  function saveNote(id, note) {
    const h = placed.get(id);
    if (!h || (h.note || '') === note) return Promise.resolve();
    h.note = note;
    HLAnchor.restyle(id, h.color, note);
    notes.refresh();
    return HLStore.update(id, { note }).catch(gone);
  }

  // ---------- actions ----------

  async function createFromSelection(color, openNote) {
    const range = selRange;
    if (!range) return;
    const idx = HLAnchor.index();
    const anchor = HLAnchor.describe(range, idx);
    if (!anchor) return hide();
    const id = HLStore.newId();
    const els = HLAnchor.paint(idx, anchor.start, anchor.start + anchor.exact.length, id, color, '');
    window.getSelection().removeAllRanges();
    const h = {
      id,
      url: location.href,
      title: document.title || location.href,
      text: anchor.exact,
      note: '',
      color,
      anchor,
    };
    placed.set(id, { ...h, pageKey: HLStore.pageKey(location.href) });
    try {
      const saved = await HLStore.add(h);
      placed.set(id, saved);
    } catch (err) {
      HLAnchor.unpaint(id);
      placed.delete(id);
      return gone(err);
    }
    notes.refresh();
    if (els[0]) showForHighlight(id, rectOf(els), openNote);
  }

  async function setColor(id, color) {
    flushNote();
    const h = placed.get(id);
    if (!h) return;
    h.color = color;
    HLAnchor.restyle(id, color, h.note);
    if (editId === id) markColor(color);
    notes.refresh();
    await HLStore.update(id, { color }).catch(gone);
  }

  async function del(id, fromCard = false) {
    if (fromCard && editId === id) hide();
    flushNote();
    const y = fromCard ? notes.yOf(id) : null;
    const full = await HLStore.get(id).catch(() => null);
    const copy = full || placed.get(id);
    HLAnchor.unpaint(id);
    placed.delete(id);
    await HLStore.remove(id).catch(gone);
    if (fromCard) {
      // the column shows "Note deleted - Undo" where the card was
      cardDeleted = copy;
      notes.showUndo(id, y);
      clearTimeout(cardUndoTimer);
      cardUndoTimer = setTimeout(() => {
        cardDeleted = null;
        notes.showUndo(null);
      }, 6000);
      return;
    }
    lastDeleted = copy;
    notes.refresh();
    bar.classList.remove('noteOpen');
    bar.classList.add('gone');
    mode = 'deleted';
    editId = null;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => {
      if (mode === 'deleted') hide();
      lastDeleted = null;
    }, 6000);
  }

  async function undoCardDelete() {
    const h = cardDeleted;
    cardDeleted = null;
    clearTimeout(cardUndoTimer);
    notes.showUndo(null);
    if (!h) return;
    await HLStore.restore(h).catch(gone);
    tryPlace(h);
  }

  async function undoDelete() {
    const h = lastDeleted;
    lastDeleted = null;
    clearTimeout(undoTimer);
    hide();
    if (!h) return;
    await HLStore.restore(h).catch(gone);
    tryPlace(h);
    if (placed.has(h.id)) showForHighlight(h.id);
    notes.refresh();
  }

  // One rectangle around all pieces of a highlight (viewport coords); null if it has none.
  function rectOf(els) {
    if (!els.length) return null;
    const rs = els.flatMap((e) => [...e.getClientRects()]).filter((r) => r.width || r.height);
    if (!rs.length) return els[0].getBoundingClientRect();
    const left = Math.min(...rs.map((r) => r.left));
    const top = Math.min(...rs.map((r) => r.top));
    const right = Math.max(...rs.map((r) => r.right));
    const bottom = Math.max(...rs.map((r) => r.bottom));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  // Log a failure without stopping: usually the extension was reloaded or removed,
  // so this script can no longer save.
  function gone(err) {
    console.warn('[Web Highlighter]', err);
  }

  // ---------- painting saved highlights ----------

  // For debugging: document.querySelector('web-hl-notes').dataset shows these counts.
  function stat() {
    notes.host.dataset.placed = placed.size;
    notes.host.dataset.pending = pending.size;
  }

  function tryPlace(h) {
    if (placed.has(h.id)) return true;
    let hit = null;
    try {
      hit = HLAnchor.locate(h.anchor);
      if (hit) HLAnchor.paint(hit.idx, hit.s, hit.e, h.id, h.color, h.note);
    } catch (err) {
      gone(err); // one bad highlight must not stop the others
      hit = null;
    }
    if (!hit) {
      pending.set(h.id, h);
      stat();
      return false;
    }
    placed.set(h.id, h);
    pending.delete(h.id);
    stat();
    notes.refresh();
    return true;
  }

  // Some pages show a different copy of the same text at different window widths (a footnote
  // becomes a sidenote). If a highlight is now in a hidden copy, move it to the visible one.
  function rehome() {
    for (const [id, h] of [...placed]) {
      const ms = HLAnchor.marks(id);
      if (!ms.length || ms.some((m) => m.getClientRects().length)) continue;
      const hit = HLAnchor.locate(h.anchor);
      if (!hit || !hit.visible) continue;
      HLAnchor.unpaint(id);
      placed.delete(id);
      tryPlace(h);
    }
  }
  let rehomeTimer = null;
  const rehomeSoon = (ms = 300) => {
    clearTimeout(rehomeTimer);
    rehomeTimer = setTimeout(rehome, ms);
  };
  addEventListener('resize', () => rehomeSoon());
  addEventListener('load', () => rehomeSoon(500));

  async function restore() {
    const list = await HLStore.getForUrl(location.href);
    list.sort((a, b) => (a.anchor?.start || 0) - (b.anchor?.start || 0));
    for (const h of list) tryPlace(h);
    stat();
    rehomeSoon(800);
    if (pending.size) watchForLateContent();
  }

  // Content that loads late (lazy articles, single-page apps): retry for 30s.
  let observer = null;
  function watchForLateContent() {
    if (observer) return;
    let t = null;
    const stopAt = Date.now() + 30000;
    observer = new MutationObserver(() => {
      if (Date.now() > stopAt || !pending.size) {
        observer.disconnect();
        observer = null;
        return;
      }
      clearTimeout(t);
      t = setTimeout(() => {
        for (const h of [...pending.values()]) tryPlace(h);
      }, 600);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function clearPage() {
    for (const id of placed.keys()) HLAnchor.unpaint(id);
    placed.clear();
    pending = new Map();
    hide();
    notes.refresh();
  }

  // Keep in step with changes from the dashboard, side panel or other tabs.
  HLStore.onChange(({ changed, removed }) => {
    for (const id of removed) {
      if (placed.has(id)) {
        HLAnchor.unpaint(id);
        placed.delete(id);
        if (editId === id) hide();
      }
      pending.delete(id);
    }
    for (const h of changed) {
      if (h.pageKey !== currentKey) continue;
      if (placed.has(h.id)) {
        const mine = placed.get(h.id);
        placed.set(h.id, h);
        if (mine.color !== h.color || (mine.note || '') !== (h.note || '')) HLAnchor.restyle(h.id, h.color, h.note);
        if (editId === h.id && document.activeElement !== host) {
          noteBox.value = h.note || '';
          markColor(h.color);
        }
      } else {
        tryPlace(h);
      }
    }
    notes.refresh();
  });

  // Single-page apps change the URL without reloading.
  setInterval(() => {
    const key = HLStore.pageKey(location.href);
    if (key === currentKey) return;
    currentKey = key;
    clearPage();
    restored = restore().catch(gone);
  }, 1000);

  // ---------- selection and clicks ----------

  function inEditable(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return !!el?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
  }

  function fromUs(e) {
    const path = e.composedPath();
    return path.includes(host) || path.includes(notes.host);
  }

  function checkSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!sel.toString().trim()) return false;
    if (inEditable(range.commonAncestorContainer) || inEditable(sel.anchorNode)) return false;
    showForSelection(range);
    return true;
  }

  document.addEventListener('mouseup', (e) => {
    if (fromUs(e) || e.button !== 0) return;
    setTimeout(() => {
      if (checkSelection()) return;
      const mark = e.target.closest?.(HLAnchor.MARK);
      // A highlight inside a link: the link keeps working, edit from the side panel.
      if (mark && !mark.closest('a[href]')) {
        showForHighlight(mark.dataset.hlId);
      }
    }, 0);
  }, true);

  document.addEventListener('keyup', (e) => {
    if (fromUs(e)) return;
    if (e.shiftKey || e.key === 'Shift') checkSelection();
  }, true);

  document.addEventListener('mousedown', (e) => {
    if (fromUs(e)) return;
    notes.outside();
    if (mode === 'deleted') return;
    if (mode) hide();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      notes.outside();
      if (mode) hide();
    }
  }, true);

  // hovering a highlight lights up its card
  document.addEventListener('mouseover', (e) => {
    const mark = e.target.closest?.(HLAnchor.MARK);
    notes.hover(mark ? mark.dataset.hlId : null);
  }, true);

  // ---------- messages from the dashboard / side panel ----------

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'hl-scroll') {
      restored.then(() => reply(scrollToHighlight(msg.id)));
      return true;
    }
    if (msg?.type === 'hl-status') {
      restored.then(() => reply({ placed: [...placed.keys()], missing: [...pending.keys()] }));
      return true;
    }
  });

  function scrollToHighlight(id) {
    let els = HLAnchor.marks(id);
    if (!els.length && pending.has(id)) {
      tryPlace(pending.get(id));
      els = HLAnchor.marks(id);
    }
    if (!els.length) return false;
    els[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
    for (const el of els) {
      el.animate(
        [{ boxShadow: '0 0 0 3px rgba(124,58,237,.7)' }, { boxShadow: '0 0 0 3px rgba(124,58,237,0)' }],
        { duration: 1600, iterations: 1, easing: 'ease-out' },
      );
    }
    return true;
  }

  // ---------- start ----------

  restored = restore().catch(gone);
})();

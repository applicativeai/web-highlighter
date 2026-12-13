// One highlight as a card, shared by the dashboard and the side panel.
// The note autosaves as you type; color and delete are one click; a delete
// can be undone for 6 seconds.

(() => {
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null) el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid);
    return el;
  };

  function fmtDate(t) {
    const d = new Date(t);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
  }

  // Copy icon button: copies getText() and shows a check for a moment.
  function copyButton(getText, title, label = '') {
    const b = h('button', { class: 'ghost copy', title, 'aria-label': title });
    const draw = (svg) => {
      b.innerHTML = svg;
      if (label) b.append(h('span', {}, label));
    };
    draw(HLShared.copyIcon(14));
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      HLShared.copyWithCheck(b, await getText(), draw, 14);
    });
    return b;
  }

  // Highlights deleted in the last few seconds, so lists can keep an Undo row.
  const deleted = new Map();

  function undoRow(copy) {
    return h('div', { class: 'undoRow', 'data-id': copy.id }, 'Highlight deleted ',
      h('button', {
        class: 'ghost',
        onclick: async () => {
          deleted.delete(copy.id);
          await HLStore.restore(copy);
        },
      }, 'Undo'));
  }

  // onOpen(item) is called when the highlight text is clicked.
  function card(item, { onOpen, missing = false } = {}) {
    if (deleted.has(item.id)) return undoRow(item);
    let timer = null;
    const note = h('textarea', { class: 'note', rows: 1, placeholder: 'Add a note…' });
    note.value = item.note || '';
    const status = h('span', { class: 'status' });
    const grow = () => {
      note.style.height = 'auto';
      note.style.height = note.scrollHeight + 2 + 'px';
    };
    const save = async () => {
      clearTimeout(timer);
      timer = null;
      if ((item.note || '') === note.value) return;
      item.note = note.value;
      await HLStore.update(item.id, { note: note.value });
      status.textContent = 'Saved';
    };
    note.addEventListener('input', () => {
      grow();
      status.textContent = 'Saving…';
      clearTimeout(timer);
      timer = setTimeout(save, 350);
    });
    note.addEventListener('blur', save);
    requestAnimationFrame(grow);

    const dots = Object.entries(HLStore.COLORS).map(([name, bg]) =>
      h('button', {
        class: 'dot' + (name === item.color ? ' on' : ''),
        title: name,
        style: name === 'underline' ? 'background:#fff;border:1px solid #c9c7d2;text-decoration:underline' : `background:${bg}`,
        onclick: async () => {
          item.color = name;
          for (const d of dots) d.classList.toggle('on', d.title === name);
          quote.style.borderLeftColor = darker(name);
          quote.style.background = bg;
          await HLStore.update(item.id, { color: name });
        },
      }),
    );

    const quote = h('div', { class: 'quote', title: 'Go to this highlight on the page', onclick: () => onOpen?.(item) }, item.text);
    quote.style.background = HLStore.COLORS[item.color] || HLStore.COLORS.yellow;
    quote.style.borderLeftColor = darker(item.color);

    const del = h('button', {
      class: 'ghost del',
      title: 'Delete highlight',
      onclick: async () => {
        await save();
        const copy = (await HLStore.get(item.id)) || item;
        deleted.set(item.id, copy);
        setTimeout(() => {
          deleted.delete(item.id);
          document.querySelector(`.undoRow[data-id="${CSS.escape(item.id)}"]`)?.remove();
        }, 6000);
        el.replaceWith(undoRow(copy));
        await HLStore.remove(item.id);
      },
    }, 'Delete');

    const el = h('div', { class: 'card', 'data-id': item.id },
      quote,
      note,
      h('div', { class: 'meta' },
        h('span', { class: 'dots' }, dots),
        h('span', { class: 'when' }, fmtDate(item.created)),
        missing ? h('span', { class: 'missing', title: 'This text was not found on the current version of the page' }, 'not found on page') : null,
        status,
        h('span', { class: 'grow' }),
        copyButton(() => HLShared.itemMarkdown(item, note.value), 'Copy this highlight and note'),
        del,
      ),
    );
    return el;
  }

  const DARK = { yellow: '#e8c400', green: '#4caf50', blue: '#3b8ced', pink: '#e45a9a', purple: '#7c3aed', underline: '#9b99a8' };
  const darker = (c) => DARK[c] || '#c9c7d2';

  // Highlights in the order they appear on the page.
  const readingOrder = (a, b) => (a.anchor?.start || 0) - (b.anchor?.start || 0) || a.created - b.created;

  // Go to a highlight on its page (background.js opens the page if needed).
  const openHighlight = (it) => chrome.runtime.sendMessage({ type: 'hl-open', url: it.url, id: it.id });

  // Lists re-render when highlights change, but not while a note is being typed:
  // then they wait until the note loses focus. Returns refresh().
  const isTyping = () => document.activeElement?.matches?.('textarea.note');
  function refreshWhenIdle(render) {
    let dirty = false;
    document.addEventListener('focusout', () => setTimeout(() => dirty && !isTyping() && refresh(), 0));
    function refresh() {
      dirty = true;
      if (isTyping()) return;
      dirty = false;
      render();
    }
    return refresh;
  }

  globalThis.HLItems = { h, card, deleted, fmtDate, readingOrder, copyButton, openHighlight, isTyping, refreshWhenIdle };
})();

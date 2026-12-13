// The notes column: note cards stacked at the right edge of the page, each
// lined up with its highlight (like comments in Google Docs). On narrow pages
// each card shrinks to a small marker that opens as an overlay card.
//
// No storage here. content.js hands in what is needed (see `api` below), and
// every write goes back through it to storage.js.
//
//   api.placed()            Map id -> highlight painted on this page
//   api.edit()              { id, noteOpen, live } the highlight the toolbar is on, and
//                           whether its note box is open (live = text typed in it)
//   api.save(id, text)      save a note
//   api.color(id, color)    change color
//   api.remove(id)          delete (the column then shows an Undo stub)
//   api.undo()              undo that delete
//   api.closeToolbar(id)    close the toolbar unless it is on id's draft

(() => {
  const GAP = 6; // space between stacked cards
  const GUTTER = 42; // right strip for the toggle
  const SIDE = 54; // gutter + room for the resize handle and a little air beside the text
  const W_DEFAULT = 224;
  const W_MIN = 180;
  const W_MAX = 480;
  const MIN_PAGE = 700; // squeezing must leave at least this much page; otherwise markers
  const MINI = 24; // marker size
  const PREF = 'notesHidden';
  const WPREF = 'notesWidth';

  function create(api) {
    const { COLORS } = HLStore;
    const host = document.createElement('web-hl-notes');
    host.style.cssText =
      'all: initial !important; position: absolute !important; top: 0 !important; right: 0 !important;' +
      'width: 0 !important; height: 0 !important; overflow: visible !important; display: block !important;' +
      'pointer-events: none !important; z-index: 2147483646 !important;';
    const shadow = host.attachShadow({ mode: 'open' });
    const dotsHtml = Object.entries(COLORS)
      .map(([n, bg]) => `<button class="dot" data-color="${n}" title="${n}" style="background:${n === 'underline' ? '#fff' : bg}"></button>`)
      .join('');
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        .layer { position: absolute; top: 0; right: 0; width: 0; height: 0; }
        .card, .toggle, .stub {
          font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
          color: #1c1b22; color-scheme: light; pointer-events: auto; letter-spacing: normal; text-align: left;
        }
        .card {
          position: absolute; right: 42px; width: var(--pw, 224px); background: #fff; padding: 6px 8px 5px;
          border: 1px solid #e3e1ea; border-left: 4px solid var(--c, #e8c400); border-radius: 8px;
          box-shadow: 0 1px 4px rgba(20, 16, 40, .12);
        }
        .card.hot, .card.active, .card:focus-within {
          border-color: #7c3aed; border-left-color: var(--c, #7c3aed);
          box-shadow: 0 0 0 1px #7c3aed, 0 3px 12px rgba(124, 58, 237, .22);
        }
        .q { font-size: 11px; color: #8c8a97; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-bottom: 2px; }
        textarea {
          display: block; width: 100%; min-height: 20px; margin: 0; padding: 2px 0; border: 0; outline: none;
          resize: none; overflow: hidden; background: transparent; color: #1c1b22; font: inherit;
        }
        textarea::placeholder { color: #a3a1ad; }
        textarea[readonly] { cursor: pointer; }
        .ft { display: flex; align-items: center; gap: 4px; margin-top: 3px; }
        .dot { width: 12px; height: 12px; padding: 0; margin: 0; border-radius: 50%; border: 1px solid rgba(0,0,0,.18); cursor: pointer; }
        .dot.on { outline: 2px solid #7c3aed; outline-offset: 1px; }
        .grow { flex: 1; }
        .card.clamped textarea { -webkit-mask-image: linear-gradient(#000 60%, transparent); mask-image: linear-gradient(#000 60%, transparent); }
        .more { display: none; font: inherit; font-size: 11px; border: 0; background: none; color: #7c3aed; font-weight: 600; cursor: pointer; padding: 1px 4px; border-radius: 5px; }
        .more:hover { background: #f6f4f9; }
        .card.long .more { display: inline-block; }
        .cp { display: inline-flex; align-items: center; border: 0; background: none; color: #8c8a97; cursor: pointer; padding: 2px 4px; border-radius: 5px; }
        .cp:hover { background: #f6f4f9; color: #1c1b22; }
        .cp.done { color: #2e9a4d; }
        .cp svg { display: block; }
        .x, .undoBtn {
          font: inherit; font-size: 11px; border: 0; background: none; color: #8c8a97; cursor: pointer;
          padding: 1px 4px; border-radius: 5px;
        }
        .x:hover { color: #c43a31; background: #f6f4f9; }
        .undoBtn { color: #7c3aed; font-weight: 600; }
        .card.under { visibility: hidden; }
        .mini.under { visibility: visible; right: 40px; }
        .conn { position: absolute; pointer-events: none; overflow: visible; display: none; }
        .conn line { stroke: #b9b5c8; stroke-width: 1; stroke-dasharray: 3 3; opacity: .75; }
        .card.hot .conn line, .card.active .conn line, .card:focus-within .conn line { stroke: #7c3aed; stroke-width: 1.5; stroke-dasharray: none; opacity: 1; }
        .mini .conn { display: none !important; }
        .mk { display: none; }
        .mini { width: ${MINI}px; height: ${MINI}px; padding: 0; right: 4px; border-radius: 50%; border-left-width: 1px; overflow: hidden; cursor: pointer; background: var(--c, #fff1a8); }
        .mini .mk { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; font-size: 12px; line-height: 1; }
        .mini .body { display: none; }
        .mini.open { width: 200px; height: auto; padding: 6px 8px 5px; border-radius: 8px; border-left-width: 4px; overflow: visible; background: #fff; z-index: 3; cursor: auto; }
        .mini.open .mk { display: none; }
        .mini.open .body { display: block; }
        .stub { position: absolute; right: 42px; width: var(--pw, 224px); padding: 6px 8px; font-size: 12px; color: #4b4957; background: #fff; border: 1px solid #e3e1ea; border-radius: 8px; box-shadow: 0 1px 4px rgba(20,16,40,.12); }
        .toggle {
          position: fixed; right: 8px; top: 10px; display: none; align-items: center; justify-content: center;
          width: 28px; height: 28px; padding: 0; border: 1px solid #e3e1ea; border-radius: 50%; background: #fff;
          cursor: pointer; font-size: 13px; color: #4b4957; box-shadow: 0 1px 4px rgba(20,16,40,.14);
        }
        .toggle:hover { border-color: #7c3aed; color: #1c1b22; }
        .n { position: absolute; top: -5px; right: -5px; min-width: 15px; height: 15px; padding: 0 3px; border-radius: 8px; background: #7c3aed; color: #fff; font-size: 10px; line-height: 15px; text-align: center; }
        .n:empty { display: none; }
        .toggle.show { display: flex; }
        .grip { position: fixed; top: 0; bottom: 0; width: 10px; right: calc(42px + var(--pw, 224px)); display: none; cursor: ew-resize; pointer-events: auto; touch-action: none; }
        .grip.show { display: block; }
        .grip i { position: absolute; left: 3px; top: 0; bottom: 0; width: 3px; border-radius: 2px; background: #cdc8dc; }
        .grip:hover i, .grip.drag i { background: #7c3aed; }
        .toggle.off { background: #f7f7fa; color: #8c8a97; }
        .toggle.off .n { background: #a3a1ad; }
      </style>
      <div class="layer"></div>
      <div class="grip" title="Drag to change the width of the notes (double-click to reset)"><i></i></div>
      <button class="toggle" title="Hide notes"><span>✎</span><span class="n"></span></button>`;
    const layer = shadow.querySelector('.layer');
    const toggle = shadow.querySelector('.toggle');
    const toggleN = shadow.querySelector('.n');
    const grip = shadow.querySelector('.grip');

    const cards = new Map(); // id -> { el, ta, q, timer, y }
    let hidden = false;
    let hoverId = null; // highlight hovered on the page
    let cardHoverId = null;
    let focusId = null; // card being typed in
    let openId = null; // expanded marker (narrow pages)
    let stub = null; // { id, y, el }
    let raf = 0;
    let pw = W_DEFAULT; // width of the cards
    let saved = null; // the page's own inline margin-right, kept while we squeeze
    const lit = new Set();

    const mount = () => {
      if (!host.isConnected) document.documentElement.appendChild(host);
    };

    // ----- helpers -----

    const colorOf = (c) => (c === 'underline' ? '#c9c7d2' : COLORS[c] || c);

    // Is a point inside the visible part of every scrollable box around el?
    function visibleInScrollers(el, r) {
      for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowY === 'visible' || p.scrollHeight <= p.clientHeight) continue;
        const pr = p.getBoundingClientRect();
        if (r.bottom < pr.top || r.top > pr.bottom) return false;
      }
      return true;
    }

    // Where a highlight is, in document coordinates (null if not shown or scrolled out of a box).
    function geom(id) {
      const els = HLAnchor.marks(id);
      const rs = els.flatMap((e) => [...e.getClientRects()]).filter((r) => r.width || r.height);
      if (!rs.length || !visibleInScrollers(els[0], rs[0])) return null;
      return {
        first: rs[0].top + scrollY,
        top: Math.min(...rs.map((r) => r.top)) + scrollY,
        bottom: Math.max(...rs.map((r) => r.bottom)) + scrollY,
        mid: (rs[0].top + rs[0].bottom) / 2 + scrollY,
        right: rs[0].right,
      };
    }

    // Cards must never sit under the toggle (the gutter keeps wide cards clear; markers hide).
    function avoid() {
      const tr = toggle.classList.contains('show') ? toggle.getBoundingClientRect() : null;
      // measure where each card would sit without the nudge (all reads, then all writes: one layout)
      for (const c of cards.values()) c.el.classList.remove('under');
      if (!tr) return;
      const under = [...cards.values()].filter(({ el }) => {
        const r = el.getBoundingClientRect();
        return r.right > tr.left - 4 && r.left < tr.right + 4 && r.bottom > tr.top - 4 && r.top < tr.bottom + 4;
      });
      for (const c of under) c.el.classList.add('under');
    }

    // Free pixels between the right edge of the text blocks holding highlights and the viewport.
    function freeSpace(ids) {
      let right = 0;
      // many marks share a block and ancestors: measure each only once
      const blocks = new Set();
      const scanned = new Set();
      for (const id of ids) {
        for (const el of HLAnchor.marks(id)) {
          let b = el.parentElement;
          while (b && b !== document.documentElement && getComputedStyle(b).display.startsWith('inline')) b = b.parentElement;
          if (!b || blocks.has(b)) continue;
          blocks.add(b);
          const r = b.getBoundingClientRect();
          const cs = getComputedStyle(b);
          right = Math.max(right, r.right - (parseFloat(cs.paddingRight) || 0) - (parseFloat(cs.borderRightWidth) || 0));
          // things the site puts beside the text, like sidenotes sticking out of the article
          for (let a = b; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
            if (scanned.has(a)) break; // this one and every box above it are done
            scanned.add(a);
            const ar = a.getBoundingClientRect();
            for (const k of a.children) {
              if (k === host) continue;
              const kr = k.getBoundingClientRect();
              if (kr.width > 0 && kr.height > 0 && kr.right > ar.right + 1 && kr.left < document.documentElement.clientWidth) right = Math.max(right, kr.right);
            }
          }
        }
      }
      return document.documentElement.clientWidth - right;
    }

    function light(id, on) {
      if (on) lit.add(id);
      else lit.delete(id);
      for (const el of HLAnchor.marks(id)) {
        if (on) el.style.setProperty('box-shadow', '0 0 0 2px rgba(124,58,237,.85)', 'important');
        else el.style.removeProperty('box-shadow');
      }
    }

    const CLAMP_H = 76; // about 4 lines
    const expanded = new Set();

    function build(id) {
      const el = document.createElement('div');
      el.className = 'card';
      el.dataset.id = id;
      el.innerHTML = `
        <div class="mk">✎</div>
        <svg class="conn" width="1" height="1"><line/></svg>
        <div class="body">
          <div class="q"></div>
          <textarea rows="1" placeholder="Add a note…"></textarea>
          <div class="ft">${dotsHtml}<span class="grow"></span><button class="more" title="Show the whole note">More</button><button class="cp" title="Copy this highlight and note">${HLShared.copyIcon(13)}</button><button class="x" title="Delete highlight" aria-label="Delete highlight">✕</button></div>
        </div>`;
      const c = { el, ta: el.querySelector('textarea'), q: el.querySelector('.q'), conn: el.querySelector('.conn'), timer: null, y: 0 };
      const { ta } = c;
      // Long notes show the first few lines; "More" expands, focusing to edit shows it all.
      const grow = () => {
        ta.style.height = 'auto';
        const full = ta.scrollHeight;
        const long = full > CLAMP_H + 4;
        const clamp = long && !expanded.has(id) && !ta.matches(':focus');
        ta.style.height = (clamp ? CLAMP_H : full) + 'px';
        el.classList.toggle('long', long && !ta.matches(':focus'));
        el.classList.toggle('clamped', clamp);
        const more = el.querySelector('.more');
        more.textContent = clamp ? 'More' : 'Less';
        more.title = clamp ? 'Show the whole note' : 'Show less';
      };
      c.grow = grow;
      ta.addEventListener('input', () => {
        grow();
        clearTimeout(c.timer);
        c.timer = setTimeout(() => flush(id), 350);
        refresh();
      });
      ta.addEventListener('focus', () => {
        focusId = id;
        grow();
        light(id, true);
      });
      ta.addEventListener('blur', () => {
        flush(id);
        grow();
        if (focusId === id) focusId = null;
        if (cardHoverId !== id && hoverId !== id) light(id, false);
        refresh();
      });
      ta.addEventListener('keydown', (e) => {
        e.stopPropagation(); // pages with keyboard shortcuts should not see note typing
        if (e.key === 'Escape') ta.blur();
      });
      for (const t of ['keyup', 'keypress']) ta.addEventListener(t, (e) => e.stopPropagation());
      el.addEventListener('mousedown', (e) => {
        // buttons keep the note focused; clicking a card hands editing over from the toolbar
        if (e.target.closest('button')) e.preventDefault();
        if (api.closeToolbar(id)) render();
      });
      el.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (btn?.classList.contains('cp')) {
          const hl = api.placed().get(id);
          if (hl) HLShared.copyWithCheck(btn, HLShared.itemMarkdown(hl, c.ta.value), (svg) => (btn.innerHTML = svg), 13);
        } else if (btn?.classList.contains('more')) {
          if (expanded.has(id)) expanded.delete(id);
          else expanded.add(id);
          grow();
          refresh();
        } else if (btn?.classList.contains('dot')) api.color(id, btn.dataset.color);
        else if (btn?.classList.contains('x')) api.remove(id);
        else if (el.classList.contains('mini') && !el.classList.contains('open')) {
          openId = id;
          render();
          c.ta.focus();
        }
      });
      el.addEventListener('mouseenter', () => {
        cardHoverId = id;
        light(id, true);
      });
      el.addEventListener('mouseleave', () => {
        if (cardHoverId === id) cardHoverId = null;
        if (focusId !== id && hoverId !== id) light(id, false);
      });
      layer.appendChild(el);
      cards.set(id, c);
      return c;
    }

    function flush(id) {
      const c = cards.get(id);
      if (!c) return;
      clearTimeout(c.timer);
      c.timer = null;
      if (!c.ta.readOnly) api.save(id, c.ta.value);
    }

    function drop(id) {
      const c = cards.get(id);
      if (!c) return;
      if (c.timer) flush(id);
      if (lit.has(id)) light(id, false);
      c.el.remove();
      cards.delete(id);
      if (focusId === id) focusId = null;
      if (openId === id) openId = null;
    }

    // ----- page squeeze: make room at the right so the cards fit beside the text -----

    // Two ways to leave room: a right margin on <html>, or (for pages whose <html> has a fixed
    // width, where a margin does nothing) a narrower <html>.
    function setSqueeze(px, mode = 'margin') {
      const st = document.documentElement.style;
      if (px > 0) {
        if (!saved) {
          saved = {};
          for (const k of ['margin-right', 'width']) saved[k] = [st.getPropertyValue(k), st.getPropertyPriority(k)];
        }
        if (mode === 'margin') {
          st.setProperty('width', ...saved.width);
          if (!saved.width[0]) st.removeProperty('width');
          st.setProperty('margin-right', px + 'px', 'important');
        } else {
          st.setProperty('margin-right', ...saved['margin-right']);
          if (!saved['margin-right'][0]) st.removeProperty('margin-right');
          st.setProperty('width', `calc(100% - ${px}px)`, 'important');
        }
      } else if (saved) {
        for (const [k, [v, pr]] of Object.entries(saved)) {
          if (v) st.setProperty(k, v, pr);
          else st.removeProperty(k);
        }
        saved = null;
      }
    }
    // A newer copy of the extension is taking over: give the page its width back.
    globalThis.__hlLife?.onStop(() => setSqueeze(0));

    // Squeeze the page just enough for the cards to fit. Returns { ok } (false: use markers).
    function fit(ids, squeeze) {
      setSqueeze(0);
      const R = pw + SIDE;
      const vw = document.documentElement.clientWidth;
      let f = freeSpace(ids);
      if (f >= R - 1) return { ok: true };
      if (!squeeze) return { ok: false };
      for (const mode of ['margin', 'width']) {
        // Some layouts (a centered column) only gain half of what we take, so learn the ratio.
        const f0 = f;
        let m = R - f0;
        let slope = 1;
        let prevM = 0;
        let prevF = f0;
        for (let i = 0; i < 6; i++) {
          if (vw - m < MIN_PAGE) break;
          setSqueeze(m, mode);
          const f2 = freeSpace(ids);
          if (f2 >= R - 1) return { ok: true };
          if (m !== prevM && f2 > prevF) slope = Math.max(0.15, (f2 - prevF) / (m - prevM));
          else if (i > 0 && f2 <= prevF) break; // the squeeze does nothing here
          prevM = m;
          prevF = f2;
          m += (R - f2) / slope;
        }
        setSqueeze(0);
      }
      return { ok: false };
    }

    // Put the host at the right edge of the viewport, wherever the page's own boxes put it
    // (a positioned <html> with a margin would otherwise carry it along).
    function placeHost() {
      host.style.setProperty('right', '0px', 'important');
      const left = host.getBoundingClientRect().left;
      const want = document.documentElement.clientWidth;
      if (Math.abs(left - want) > 0.5) host.style.setProperty('right', left - want + 'px', 'important');
    }

    function setWidth(w, save) {
      pw = Math.max(W_MIN, Math.min(W_MAX, Math.round(w)));
      host.style.setProperty('--pw', pw + 'px');
      if (save) HLStore.setPref(WPREF, pw).catch(() => {});
      render();
    }
    let dragging = false;
    grip.addEventListener('pointerdown', (e) => {
      dragging = true;
      grip.setPointerCapture(e.pointerId);
      grip.classList.add('drag');
      e.preventDefault();
    });
    grip.addEventListener('pointermove', (e) => {
      if (dragging) setWidth(document.documentElement.clientWidth - GUTTER - e.clientX);
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      grip.classList.remove('drag');
      HLStore.setPref(WPREF, pw).catch(() => {});
    };
    grip.addEventListener('pointerup', endDrag);
    grip.addEventListener('pointercancel', endDrag);
    grip.addEventListener('dblclick', () => setWidth(W_DEFAULT, true));

    // ----- layout -----

    function refresh() {
      if (raf) return;
      raf = requestAnimationFrame(render);
    }

    function render() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      const e = api.edit();
      const placed = api.placed();
      const cand = [];
      for (const h of placed.values()) {
        const mirror = e.id === h.id && e.noteOpen;
        const text = mirror ? e.live : h.note || '';
        const has = !!text.trim();
        const draft = e.id === h.id && !e.noteOpen;
        if (has || draft || focusId === h.id) cand.push({ h, text, has, mirror });
      }
      // squeeze the page if there is a real note and not enough room beside the text
      const sy = scrollY;
      const realIds = cand.filter((w) => w.has).map((w) => w.h.id);
      let ok = true;
      if (hidden || !cand.length) setSqueeze(0);
      else ok = fit(cand.map((w) => w.h.id), realIds.length > 0).ok;
      if (scrollY !== sy) scrollTo({ left: scrollX, top: sy, behavior: 'instant' });

      const want = [];
      for (const w of cand) {
        const g = geom(w.h.id);
        if (!g) continue;
        want.push({ ...w, y: g.first, g });
      }
      const count = want.filter((w) => w.has).length;
      toggle.classList.toggle('show', count > 0);
      toggle.classList.toggle('off', hidden);
      toggle.title = hidden ? 'Show notes' : 'Hide notes';
      toggleN.textContent = count ? String(count) : '';
      mount();
      grip.classList.toggle('show', !hidden && ok && want.length > 0);

      const keep = new Set(hidden ? [] : want.map((w) => w.h.id));
      for (const id of [...cards.keys()]) if (!keep.has(id)) drop(id);
      layer.style.display = hidden ? 'none' : '';
      if (hidden) return;
      if (!want.length && !stub) return;

      want.sort((a, b) => a.y - b.y);
      const collapsed = !ok;
      const origin = host.getBoundingClientRect();
      placeHost();
      const originTop = origin.top + scrollY;

      const items = [];
      for (const w of want) {
        const c = cards.get(w.h.id) || build(w.h.id);
        const { el, ta } = c;
        const active = e.id === w.h.id;
        el.classList.toggle('mini', collapsed);
        el.classList.toggle('open', collapsed && openId === w.h.id);
        el.classList.toggle('active', active);
        el.classList.toggle('hot', hoverId === w.h.id);
        el.style.setProperty('--c', colorOf(w.h.color));
        el.title = collapsed && openId !== w.h.id ? w.text : '';
        el.style.width = '';
        c.q.textContent = w.h.text || '';
        ta.readOnly = w.mirror;
        if (shadow.activeElement !== ta && ta.value !== w.text) ta.value = w.text;
        for (const d of el.querySelectorAll('.dot')) d.classList.toggle('on', d.dataset.color === w.h.color);
        if (!collapsed || openId === w.h.id) c.grow();
        const mini = collapsed && openId !== w.h.id;
        items.push({ c, y: w.y, h: mini ? MINI : el.offsetHeight, id: w.h.id, g: w.g, mini });
      }
      if (stub) {
        if (!stub.el) {
          stub.el = document.createElement('div');
          stub.el.className = 'stub';
          stub.el.innerHTML = 'Note deleted <button class="undoBtn">Undo</button>';
          stub.el.addEventListener('mousedown', (ev) => ev.preventDefault());
          stub.el.addEventListener('click', (ev) => {
            if (ev.target.closest('.undoBtn')) api.undo();
          });
          layer.appendChild(stub.el);
        }
        items.push({ stub: true, el: stub.el, y: stub.y, h: stub.el.offsetHeight });
        items.sort((a, b) => a.y - b.y);
      }
      let bottom = -Infinity;
      for (const it of items) {
        const y = Math.max(it.y, bottom + GAP);
        bottom = y + it.h;
        it.fy = y;
        (it.stub ? stub : it.c).y = y;
        (it.stub ? stub.el : it.c.el).style.top = y - originTop + 'px';
        if (!it.stub && collapsed && openId === it.id) {
          // an opened marker goes just below its highlight (above if no room), never over it
          const el = it.c.el;
          const h = el.offsetHeight;
          const fitsBelow = it.g.bottom - scrollY + 4 + h <= innerHeight;
          const top = fitsBelow || it.g.top - scrollY - h - 4 < 0 ? it.g.bottom + 4 : it.g.top - h - 4;
          el.style.top = top - originTop + 'px';
        }
      }
      // thin line from a pushed-down card back to its highlight
      for (const it of items) {
        if (it.stub) continue;
        const { el, conn } = it.c;
        if (it.mini || Math.abs(it.fy - it.g.first) <= 3) {
          conn.style.display = 'none';
          continue;
        }
        const r = el.getBoundingClientRect();
        const hx = it.g.right - r.left - el.clientLeft;
        const hy = it.g.mid - scrollY - r.top - el.clientTop;
        const ex = -el.clientLeft;
        const ey = 14;
        const x0 = Math.min(hx, ex);
        const y0 = Math.min(hy, ey);
        conn.style.cssText = `display:block;left:${x0}px;top:${y0}px;`;
        conn.setAttribute('width', Math.max(1, Math.abs(hx - ex)));
        conn.setAttribute('height', Math.max(1, Math.abs(hy - ey)));
        const ln = conn.firstElementChild;
        ln.setAttribute('x1', hx - x0);
        ln.setAttribute('y1', hy - y0);
        ln.setAttribute('x2', ex - x0);
        ln.setAttribute('y2', ey - y0);
      }
      avoid();
    }

    // ----- events that change layout -----

    let t = null;
    const later = () => {
      clearTimeout(t);
      t = setTimeout(refresh, 250);
    };
    addEventListener('resize', refresh);
    addEventListener('load', later);
    addEventListener('scroll', () => {
      if (scrollX || host.style.right !== '0px') placeHost();
      avoid();
    }, { passive: true });
    // scrolling inside a box on the page (not the window): highlights move, so lay out again
    document.addEventListener('scroll', (e) => {
      if (e.target !== document) refresh();
    }, { capture: true, passive: true });
    document.fonts?.ready.then(later);
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(later);
      ro.observe(document.documentElement);
      if (document.body) ro.observe(document.body);
    }
    // late-loading content moves highlights around
    new MutationObserver(later).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

    toggle.addEventListener('click', () => {
      hidden = !hidden;
      HLStore.setPref(PREF, hidden).catch(() => {});
      refresh();
    });
    HLStore.getPref(PREF, false).then((v) => {
      hidden = !!v;
      refresh();
    }).catch(() => {});
    HLStore.getPref(WPREF, W_DEFAULT).then((v) => setWidth(+v || W_DEFAULT)).catch(() => {});
    HLStore.onPref((k, v) => {
      if (k === WPREF && !dragging && +v && +v !== pw) setWidth(+v);
      if (k !== PREF || hidden === !!v) return;
      hidden = !!v;
      refresh();
    });

    return {
      host,
      refresh,
      hover(id) {
        if (hoverId === id) return;
        const old = hoverId;
        hoverId = id;
        cards.get(old)?.el.classList.remove('hot');
        cards.get(id)?.el.classList.add('hot');
      },
      outside() {
        if (openId) {
          flush(openId);
          openId = null;
          refresh();
        }
      },
      yOf: (id) => cards.get(id)?.y ?? geom(id)?.first ?? null,
      showUndo(id, y) {
        if (stub?.el) stub.el.remove();
        stub = id ? { id, y } : null;
        refresh();
      },
    };
  }

  globalThis.HLNotes = { create };
})();

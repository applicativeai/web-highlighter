// Finding text on a page and painting highlights. No storage, no UI.
//
// An anchor remembers a highlight by its text, not by DOM paths, so it
// survives most page changes:
//   { exact, prefix, suffix, start }
// exact  – the highlighted text
// prefix – up to 32 characters just before it, suffix – up to 32 just after
// start  – where it began in the page text (used to break ties)
//
// To find it again we look for every copy of `exact` and pick the one whose
// surroundings match best. If the exact text is gone we retry ignoring
// whitespace differences, then by matching just its beginning and end.

(() => {
  const CONTEXT = 32;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'TEMPLATE', 'SELECT', 'OPTION', 'WEB-HL-UI', 'WEB-HL-NOTES']);
  // Wrapping whitespace directly inside these would produce invalid markup.
  const NO_WRAP_WS = new Set(['TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'UL', 'OL', 'DL', 'SELECT']);
  const MARK = 'web-hl';

  // All visible-ish text of root, plus where each text node sits in it.
  function index(root = document.body) {
    const nodes = [];
    let text = '';
    // Elements are visited too, so a skipped one (a <script>, our own UI) is left out
    // with everything inside it, instead of checking every text node's ancestors.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        return SKIP.has(n.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      },
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      nodes.push({ node: n, start: text.length, end: text.length + n.data.length });
      text += n.data;
    }
    return { text, nodes };
  }

  // Range -> [start, end) offsets in the index text, trimmed of outer whitespace.
  function offsetsOf(range, idx) {
    let s = -1;
    let e = -1;
    for (const it of idx.nodes) {
      if (!range.intersectsNode(it.node)) continue;
      const ns = it.node === range.startContainer ? it.start + range.startOffset : it.start;
      const ne = it.node === range.endContainer ? it.start + range.endOffset : it.end;
      if (ne <= ns && !(it.node === range.startContainer && it.node === range.endContainer)) continue;
      if (s < 0) s = ns;
      e = ne;
    }
    if (s < 0 || e <= s) return null;
    while (s < e && /\s/.test(idx.text[s])) s++;
    while (e > s && /\s/.test(idx.text[e - 1])) e--;
    return e > s ? [s, e] : null;
  }

  // Range -> anchor. Pass idx if you already have a fresh index of the page.
  function describe(range, idx = index()) {
    const off = offsetsOf(range, idx);
    if (!off) return null;
    const [s, e] = off;
    return {
      exact: idx.text.slice(s, e),
      prefix: idx.text.slice(Math.max(0, s - CONTEXT), s),
      suffix: idx.text.slice(e, e + CONTEXT),
      start: s,
    };
  }

  // How many characters at the end of a equal the end of b (and the same for starts).
  function tailMatch(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
    return i;
  }
  function headMatch(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i;
  }

  function allIndexes(hay, needle) {
    const out = [];
    if (!needle) return out;
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) out.push(i);
    return out;
  }

  // Pick the candidate [s,e] whose prefix/suffix fit best; position breaks ties.
  function best(text, cands, a, startHint, vis) {
    let top = null;
    let topScore = -Infinity;
    for (const [s, e] of cands) {
      // Pages that keep two copies of some text (say a footnote and its sidenote) hide one of
      // them depending on window width. A copy you can see is worth more than the hidden one.
      const score = (vis && vis(s) ? 40 : 0) +
        tailMatch(text.slice(Math.max(0, s - CONTEXT), s), a.prefix || '') +
        headMatch(text.slice(e, e + CONTEXT), a.suffix || '') -
        Math.abs(s - startHint) / Math.max(1, text.length);
      if (score > topScore) {
        topScore = score;
        top = [s, e];
      }
    }
    return top;
  }

  // Whitespace-collapsed copy of text with a map back to original positions.
  function squash(text) {
    let out = '';
    const map = [];
    let ws = false;
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) {
        if (!ws && out.length) {
          out += ' ';
          map.push(i);
        }
        ws = true;
      } else {
        out += text[i];
        map.push(i);
        ws = false;
      }
    }
    map.push(text.length);
    return { out, map };
  }
  const sq = (t) => t.replace(/\s+/g, ' ').trim();

  // Is the text at position pos in the index shown on screen (not inside display:none)?
  function visibleAt(idx, pos) {
    // binary search: nodes are in page order with growing start
    const { nodes } = idx;
    let lo = 0;
    let hi = nodes.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const it = nodes[mid];
      if (pos < it.start) hi = mid - 1;
      else if (pos >= it.end) lo = mid + 1;
      else return (it.node.parentElement?.getClientRects().length || 0) > 0;
    }
    return false;
  }

  // Anchor -> { idx, s, e, visible } or null.
  function locate(a, root = document.body) {
    if (!a || !a.exact) return null;
    const idx = index(root);
    const { text } = idx;
    const hint = a.start || 0;
    const vis = (s) => visibleAt(idx, s);
    const found = (hit) => ({ idx, s: hit[0], e: hit[1], visible: visibleAt(idx, hit[0]) });

    // 1. Exact text.
    let cands = allIndexes(text, a.exact).map((s) => [s, s + a.exact.length]);
    let hit = best(text, cands, a, hint, vis);
    if (hit) return found(hit);

    // 2. Same text with whitespace differences ignored.
    const q = squash(text);
    const ex = sq(a.exact);
    cands = allIndexes(q.out, ex).map((s) => [q.map[s], q.map[s + ex.length - 1] + 1]);
    hit = best(text, cands, { prefix: sq(a.prefix || ''), suffix: sq(a.suffix || '') }, hint, vis);
    if (hit) return found(hit);

    // 3. Long highlight whose middle changed: match its first and last 24 characters.
    if (ex.length >= 60) {
      const head = ex.slice(0, 24);
      const tail = ex.slice(-24);
      const pairs = [];
      for (const hs of allIndexes(q.out, head)) {
        const ts = q.out.indexOf(tail, hs + head.length);
        if (ts < 0) continue;
        const len = ts + tail.length - hs;
        if (len > ex.length * 1.5 + 40) continue;
        pairs.push([q.map[hs], q.map[ts + tail.length - 1] + 1]);
      }
      hit = best(text, pairs, a, hint, vis);
      if (hit) return found(hit);
    }
    return null;
  }

  function setStyle(el, color, hasNote) {
    const bg = (globalThis.HLStore && HLStore.COLORS[color]) || color;
    el.style.setProperty('background-color', bg, 'important');
    el.style.setProperty('color', 'inherit', 'important');
    el.style.setProperty('border-radius', '2px', 'important');
    el.style.setProperty('cursor', 'pointer', 'important');
    el.style.setProperty('box-decoration-break', 'clone', 'important');
    el.style.setProperty('-webkit-box-decoration-break', 'clone', 'important');
    el.style.setProperty(
      'border-bottom',
      hasNote ? '2px solid rgba(124,58,237,.75)' : '0',
      'important',
    );
    const under = color === 'underline';
    el.style.setProperty('text-decoration', under ? 'underline' : 'none', 'important');
    el.style.setProperty('text-decoration-color', 'rgba(110,108,125,.6)', 'important');
    el.style.setProperty('text-decoration-thickness', '1.5px', 'important');
    el.style.setProperty('text-underline-offset', '3px', 'important');
  }

  // Wrap text [s, e) of the index in <web-hl> elements. Returns the elements.
  function paint(idx, s, e, id, color, note) {
    const parts = [];
    for (const it of idx.nodes) {
      if (it.end <= s || it.start >= e) continue;
      parts.push([it.node, Math.max(s, it.start) - it.start, Math.min(e, it.end) - it.start]);
    }
    const els = [];
    for (let [node, from, to] of parts) {
      if (to < node.data.length) node.splitText(to);
      if (from > 0) node = node.splitText(from);
      const parent = node.parentNode;
      if (!parent) continue;
      if (!node.data.trim() && NO_WRAP_WS.has(parent.nodeName)) continue;
      const el = document.createElement(MARK);
      el.dataset.hlId = id;
      setStyle(el, color, !!note);
      if (note) el.title = note;
      parent.replaceChild(el, node);
      el.appendChild(node);
      els.push(el);
    }
    return els;
  }

  function marks(id, root = document) {
    return [...root.querySelectorAll(`${MARK}[data-hl-id="${CSS.escape(id)}"]`)];
  }

  function unpaint(id, root = document) {
    for (const el of marks(id, root)) {
      const parent = el.parentNode;
      if (!parent) continue;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
      parent.normalize();
    }
  }

  function restyle(id, color, note, root = document) {
    for (const el of marks(id, root)) {
      setStyle(el, color, !!note);
      if (note) el.title = note;
      else el.removeAttribute('title');
    }
  }

  globalThis.HLAnchor = { MARK, index, describe, locate, paint, unpaint, restyle, marks };
})();

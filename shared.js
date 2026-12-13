// Small helpers used both on pages (notes.js) and in the dashboard and side
// panel (items.js, dashboard.js): the copy and check icons, copying with a
// short "copied" check, and a highlight as Markdown. Defines one global, HLShared.

(() => {
  const copyIcon = (size) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5a1.5 1.5 0 0 0-1.5-1.5H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"/></svg>`;
  const checkIcon = (size) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>`;

  // Copy text, then show a check on btn for 1.5s. draw(svg) puts an icon in the button.
  async function copyWithCheck(btn, text, draw, size) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    draw(checkIcon(size));
    btn.classList.add('done');
    setTimeout(() => {
      draw(copyIcon(size));
      btn.classList.remove('done');
    }, 1500);
  }

  // Markdown pieces: the highlighted text as a quote, and a note.
  const quoteMarkdown = (text) => text.split('\n').map((l) => '> ' + l).join('\n');
  const noteMarkdown = (note) => `**Note:** ${note.trim().replace(/\n/g, '  \n')}`;

  // One highlight as Markdown: quote, note, source link.
  function itemMarkdown(it, noteText = it.note) {
    const out = [quoteMarkdown(it.text)];
    if (noteText?.trim()) out.push('', noteMarkdown(noteText));
    // Escape the link text and URL so titles with [ ] and URLs with ( ) or spaces stay one link.
    const label = (it.title || it.url).replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&');
    const href = it.url.replace(/[()\s]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
    out.push('', `Source: [${label}](${href})`);
    return out.join('\n');
  }

  globalThis.HLShared = { copyIcon, checkIcon, copyWithCheck, quoteMarkdown, noteMarkdown, itemMarkdown };
})();

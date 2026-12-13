# Web Highlighter

Web Highlighter is a Chrome extension that lets you highlight text on a web page and write notes next to it. I built it for my own reading, and I'm sharing it so you can try it or copy it. It isn't a product for sale.

## Why I made it

When I read an article and want to keep a line, I usually copy it and paste it into a notes app, and every switch pulls me out of the article. Web Highlighter keeps the highlights and notes on the page itself, so I can mark a line and keep reading.

## What it does

- You select text and pick a colour, or pick an underline, and the highlight is saved at once.
- You can add a note to a highlight, and the note shows in a column beside the line it belongs to.
- When you open the same page again, your highlights and notes are painted back in the same places.
- A dashboard lists every highlight from every page, and you can search it. You can export what it lists to Markdown or JSON.
- A side panel shows the highlights for the page you're on. Open it with Alt+Shift+H, or right-click the toolbar icon.
- Everything stays in your browser on your computer. The extension makes no network requests and sends nothing anywhere.

## Install

1. Download this repository, with `git clone` or as a zip file that you unzip.
2. Open `chrome://extensions` in Chrome, and turn on Developer mode in the top right corner.
3. Click Load unpacked, and choose the folder you downloaded.
4. Pin the icon from the puzzle piece menu in the toolbar, if you want it to stay visible.
5. Reload any tabs that were already open before you installed it, so the extension can work in them.

To update later, get the new files and click the reload arrow on the Web Highlighter card in `chrome://extensions`. Your highlights are kept.

## How to use it

Select text on a page, and a small toolbar appears above it. Click a colour to save a highlight, or click Note to save a highlight and type a note. Click a highlight later to change its note or colour, or to delete it, and a delete can be undone for a few seconds.

Click the toolbar icon to open the dashboard. Press `/` to search highlights, notes, page titles and links. Click a highlight in the dashboard to open its page and scroll to it. The export buttons save whatever the dashboard is showing, so a search also narrows the export.

## Limits

- It doesn't work on PDFs.
- It doesn't sync between computers or browsers. If you remove the extension, Chrome deletes the highlights, so export them first if you want to keep them.
- It probably won't work on text inside frames, e.g., embedded posts or comment widgets.
- Clicking a highlight inside a link opens the link, so you can't edit that highlight from the page. You can edit it from the side panel or the dashboard.
- If a page changes its text a lot, some old highlights may not be found again. The side panel marks those as "not found on page".
- Scripts on a website can see the notes you add on that site.
- Chrome will say the extension can read and change your data on all websites. The extension asks for access to every http, https and file page, so it can show the toolbar and paint your highlights on any page you visit. To use it on files on your computer, turn on "Allow access to file URLs" on the extension's card in `chrome://extensions`. The code is all in this repository, so you can read it and check that nothing leaves your computer.

## How a highlight is found again

Each highlight stores its text, about 32 characters before and after it, and its position in the page text. When the page opens, the extension looks for that text and picks the copy whose surrounding text matches best. If the exact text is gone, it tries again while ignoring spaces and line breaks, and then by matching only the start and end of a long highlight. For pages that load content late, it keeps trying for 30 seconds.

## Files

- `manifest.json` describes the extension to Chrome.
- `storage.js` reads and writes highlights in `chrome.storage.local`.
- `anchor.js` finds the saved text on a page and paints the highlights.
- `content.js` is the toolbar on the page, and `notes.js` is the notes column.
- `dashboard.*`, `sidepanel.*` and `items.js` are the dashboard and the side panel.
- `background.js` opens the dashboard and side panel, and takes you to a highlight.
- `lifecycle.js` lets an updated copy of the extension take over open tabs without a reload, and `shared.js` holds small helpers used in several places.

## Running the tests

The tests load the real extension in Chromium with Playwright and go through highlighting, notes, reloads, the dashboard, exports and the side panel. You need Python 3.

```
pip install playwright
playwright install chromium
python test/e2e.py            # uses local test pages only
python test/e2e.py --real     # also tries Wikipedia and a Paul Graham essay (needs internet)
python test/takeover.py       # checks that an updated copy takes over an open tab
```

You can also open `test/harness.html` as a `file://` page. It runs the content script in a plain page with a small stand in for the `chrome.*` API (`test/shim.js`), so you can try changes without loading the extension.

## License

MIT. See `LICENSE`.

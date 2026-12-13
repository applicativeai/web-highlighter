"""End-to-end test: loads the real extension in Playwright's Chromium.

Run from the repo root:
    python test/e2e.py            # local test pages
    python test/e2e.py --real     # also two real article pages (needs internet)
"""

import functools
import http.server
import json
import shutil
import sys
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
TEST = ROOT / "test"
REAL = "--real" in sys.argv
HEADED = "--headed" in sys.argv

# Select the n-th occurrence of `phrase` inside the element matching `sel`,
# then send the mouseup the content script listens for.
SELECT_JS = """
([sel, phrase, nth]) => {
  const root = document.querySelector(sel);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = []; let text = '';
  for (let n = w.nextNode(); n; n = w.nextNode()) { nodes.push([n, text.length]); text += n.data; }
  let at = -1;
  for (let i = 0; i <= nth; i++) at = text.indexOf(phrase, at + 1);
  if (at < 0) throw new Error('phrase not found: ' + phrase);
  const end = at + phrase.length;
  const find = (pos, isEnd) => {
    for (const [n, s] of nodes) {
      if (pos >= s && (pos < s + n.data.length || (isEnd && pos === s + n.data.length))) return [n, pos - s];
    }
  };
  const r = document.createRange();
  r.setStart(...find(at, false)); r.setEnd(...find(end, true));
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  const rect = r.getBoundingClientRect();
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: rect.right, clientY: rect.bottom }));
  return s.toString();
}
"""

MARKS_JS = """
() => {
  const by = {};
  for (const m of document.querySelectorAll('web-hl')) {
    const id = m.dataset.hlId;
    by[id] ??= { text: '', bg: m.style.backgroundColor, title: m.title || '' };
    by[id].text += m.textContent;
  }
  return Object.values(by);
}
"""

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail and not ok else ""))


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

    handler = functools.partial(Quiet, directory=str(TEST))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


def toolbar_open(page):
    return page.evaluate("() => !!document.querySelector('web-hl-ui')?.shadowRoot.querySelector('.bar.open')")


def marks(page):
    return page.evaluate(MARKS_JS)


def wait_marks(page, n, timeout=5000):
    try:
        page.wait_for_function(f"() => new Set([...document.querySelectorAll('web-hl')].map(m => m.dataset.hlId)).size >= {n}", timeout=timeout)
    except Exception:
        pass
    return marks(page)


def highlight(page, sel, phrase, color="yellow", nth=0, note=None):
    page.evaluate(SELECT_JS, [sel, phrase, nth])
    page.wait_for_timeout(100)
    if note is None:
        page.locator(f"web-hl-ui .dot[data-color={color}]").click()
    else:
        page.locator("web-hl-ui button.note").click()
        page.locator("web-hl-ui textarea").type(note, delay=5)
        page.wait_for_timeout(700)  # autosave debounce
    page.wait_for_timeout(150)


CARDS_JS = """
() => {
  const sr = document.querySelector('web-hl-notes')?.shadowRoot;
  if (!sr) return [];
  return [...sr.querySelectorAll('.card')].map((c) => {
    const r = c.getBoundingClientRect();
    const m = document.querySelector(`web-hl[data-hl-id="${c.dataset.id}"]`);
    const mr = m && m.getClientRects()[0];
    return { id: c.dataset.id, top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width,
             mini: c.classList.contains('mini'), open: c.classList.contains('open'), cls: c.className,
             vis: getComputedStyle(c).visibility, text: c.querySelector('textarea').value, hl: mr ? mr.top : null,
             lit: m ? m.style.getPropertyValue('box-shadow') : '' };
  });
}
"""


def cards(page):
    return page.evaluate(CARDS_JS)


def card_for(page, text):
    return next((c for c in cards(page) if c["text"] == text), None)


def toggle_state(page):
    return page.evaluate(
        "() => { const t = document.querySelector('web-hl-notes')?.shadowRoot.querySelector('.toggle'); "
        "if (!t) return null; const r = t.getBoundingClientRect(); return { show: t.classList.contains('show'), off: t.classList.contains('off'), w: r.width, text: t.textContent.trim() }; }"
    )


def main():
    srv, base = serve()
    profile = tempfile.mkdtemp(prefix="wh-profile-")
    downloads = Path(tempfile.mkdtemp(prefix="wh-dl-"))
    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            profile,
            channel="chromium",
            headless=not HEADED,
            accept_downloads=True,
            args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}"],
        )
        errors = []
        ctx.on("weberror", lambda e: errors.append(str(e.error)))
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
        ext = sw.url.split("/")[2]
        check("extension loads, service worker running", bool(ext))

        page = ctx.new_page()
        page.on("console", lambda m: m.type == "error" and "404" not in m.text and errors.append(m.text))
        page.goto(f"{base}/article.html")
        page.wait_for_timeout(500)

        # 1. select -> toolbar -> one click saves
        page.evaluate(SELECT_JS, ["#p1", "quick brown fox", 0])
        page.wait_for_timeout(100)
        check("toolbar appears on selection", toolbar_open(page))
        btn_w = page.evaluate("() => document.querySelector('web-hl-ui').shadowRoot.querySelector('.dot').getBoundingClientRect().width")
        check("page CSS does not leak into toolbar", btn_w == 20, f"dot width {btn_w}")
        page.locator("web-hl-ui .dot[data-color=green]").click()
        page.wait_for_timeout(200)
        m = marks(page)
        check("click on color paints highlight", len(m) == 1 and m[0]["text"] == "quick brown fox", m)
        check("toolbar stays open in edit mode after save", toolbar_open(page))

        # 1b. underline-only style: no fill, underlined; then back to green
        page.locator("web-hl-ui .dot[data-color=underline]").click()
        page.wait_for_timeout(200)
        st = page.evaluate("() => { const s = getComputedStyle(document.querySelector('web-hl')); return [s.backgroundColor, s.textDecorationLine]; }")
        check("underline style has no fill and is underlined", st == ["rgba(0, 0, 0, 0)", "underline"], st)
        page.locator("web-hl-ui .dot[data-color=green]").click()
        page.wait_for_timeout(200)

        # 2. note on the highlight just made
        page.locator("web-hl-ui button.note").click()
        page.locator("web-hl-ui textarea").type("Classic pangram", delay=5)
        TA = "() => { const t = document.querySelector('web-hl-ui').shadowRoot.querySelector('textarea'); return [t.clientHeight, t.scrollHeight]; }"
        h0 = page.evaluate(TA)
        page.locator("web-hl-ui textarea").type(" line\n" * 6, delay=2)
        h1 = page.evaluate(TA)
        check("note box grows with its text", h1[0] > h0[0] and h1[1] <= h1[0] + 2, [h0, h1])
        page.locator("web-hl-ui textarea").fill("Classic pangram")
        page.wait_for_timeout(700)

        # 3. highlight across elements, with a note straight from the selection
        highlight(page, "#p1", "has bold words and italic", note="Spans <b> and <i>")
        # 4. second copy of a repeated phrase
        highlight(page, "#p2", "Repeat this phrase", color="blue", nth=1)
        # 5. across list items and table cells
        highlight(page, "#list", "in a listSecond item", color="pink")
        highlight(page, "#t", "one textCell two", color="purple")
        # 6. far down the page
        highlight(page, "#p3", "scrolling to it can be tested", color="yellow")

        stored = sw.evaluate("async () => (await HLStore.getAll())")
        check("6 highlights stored", len(stored) == 6, len(stored))
        s0 = next((h for h in stored if h["text"] == "quick brown fox"), {})
        check("stored fields", all(k in s0 for k in ["text", "note", "color", "url", "title", "created", "updated"]) and s0["note"] == "Classic pangram" and s0["title"] == "Test article: how highlights survive", s0)

        # input fields are not highlightable
        page.click("#inp")
        page.evaluate("() => { const i = document.querySelector('#inp'); i.focus(); i.setSelectionRange(0, 5); document.dispatchEvent(new MouseEvent('mouseup', {bubbles: true, button: 0})); }")
        page.wait_for_timeout(100)
        check("no toolbar for selections inside inputs", not toolbar_open(page))

        # 7. reload: all restored, with the right notes and colors
        page.reload()
        m = wait_marks(page, 6)
        texts = sorted(x["text"] for x in m)
        check("all 6 restored after reload", len(m) == 6, texts)
        pang = next((x for x in m if x["text"] == "quick brown fox"), {})
        check("note and color restored", pang.get("title") == "Classic pangram" and pang.get("bg") == "rgb(201, 242, 199)", pang)
        second = page.evaluate("() => { const m = document.querySelector('#p2 web-hl'); const t = document.querySelector('#p2').textContent; return t.indexOf(m.textContent, 0) !== t.indexOf('Repeat') || m.previousSibling?.textContent?.includes('filler'); }")
        check("repeated phrase: second copy restored, not first", second)
        check("valid markup in lists/tables", page.evaluate("() => !document.querySelector('ul > web-hl, tr > web-hl, table > web-hl')"))

        # 8. #fragment ignored
        page.goto(f"{base}/article.html#section")
        m = wait_marks(page, 6)
        check("same page with #fragment shows highlights", len(m) == 6, len(m))

        # 9. click a highlight -> edit note, change color, delete, undo
        page.goto(f"{base}/article.html")
        wait_marks(page, 6)
        page.locator("#p1 web-hl").first.click()
        page.wait_for_timeout(150)
        check("clicking a highlight opens toolbar with its note", page.locator("web-hl-ui textarea").input_value() == "Classic pangram")
        page.locator("web-hl-ui textarea").fill("Classic pangram, edited")
        page.locator("web-hl-ui .dot[data-color=pink]").click()  # blur saves the note too
        page.wait_for_timeout(300)
        h = sw.evaluate("async () => (await HLStore.getAll()).find(h => h.text === 'quick brown fox')")
        check("edit note + change color saved", h["note"] == "Classic pangram, edited" and h["color"] == "pink" and h["updated"] > h["created"], h)
        page.locator("#p3 web-hl").first.click()
        page.locator("web-hl-ui button.del").click()
        page.wait_for_timeout(200)
        check("delete removes it from the page", page.locator("#p3 web-hl").count() == 0)
        page.locator("web-hl-ui .undoBtn").click()
        page.wait_for_timeout(300)
        check("undo brings it back", page.locator("#p3 web-hl").count() >= 1)

        # 10. dashboard
        dash = ctx.new_page()
        dash.goto(f"chrome-extension://{ext}/dashboard.html")
        dash.wait_for_selector(".card")
        check("dashboard lists 6 highlights grouped by page", dash.locator(".card").count() == 6 and dash.locator("section.page").count() == 1)
        check("dashboard shows page title + link", dash.locator("section.page h2 a").inner_text() == "Test article: how highlights survive" and dash.locator("section.page h2 a").get_attribute("href") == f"{base}/article.html")
        dash.fill("#q", "pangram")
        check("search matches notes", dash.locator(".card").count() == 1)
        dash.fill("#q", "list second")
        check("search matches text (all words)", dash.locator(".card").count() == 1)
        dash.fill("#q", "")
        with dash.expect_download() as dl:
            dash.click("#md")
        md_path = downloads / "out.md"
        dl.value.save_as(md_path)
        md = md_path.read_text()
        check("Markdown export: heading, link, quotes, notes", "## Test article: how highlights survive" in md and f"{base}/article.html" in md and "> quick brown fox" in md and "**Note:** Classic pangram, edited" in md, md[:300])
        with dash.expect_download() as dl:
            dash.click("#json")
        js_path = downloads / "out.json"
        dl.value.save_as(js_path)
        data = json.loads(js_path.read_text())
        check("JSON export", len(data["pages"]) == 1 and len(data["pages"][0]["highlights"]) == 6)

        # copy buttons (clipboard captured by a stub)
        dash.evaluate("() => { window.__copied = []; navigator.clipboard.writeText = async (t) => { window.__copied.push(t); }; }")
        dash.fill("#q", "pangram")
        dash.locator(".card button.copy").first.click()
        dash.wait_for_timeout(100)
        one = dash.evaluate("() => window.__copied.at(-1) || ''")
        check("copy on a card copies its quote, note and source link", "> quick brown fox" in one and "**Note:** Classic pangram" in one and f"({base}/article.html)" in one, one)
        check("copy button shows a check after copying", dash.locator(".card button.copy.done").count() == 1)
        dash.fill("#q", "")
        dash.click("#copyAllBtn")
        dash.wait_for_timeout(100)
        allmd = dash.evaluate("() => window.__copied.at(-1) || ''")
        check("Copy all copies every listed highlight as Markdown", allmd.count("\n> ") + allmd.startswith("> ") >= 6 and "## Test article: how highlights survive" in allmd, allmd[:200])
        tricky = dash.evaluate("() => HLShared.itemMarkdown({ text: 'x', note: '', title: '[Draft] Q&A ] notes', url: 'https://ex.com/a_(b) c' })")
        check("Markdown source link escapes [ ] in titles and ( ) / spaces in URLs", tricky.endswith("Source: [\\[Draft\\] Q&A \\] notes](https://ex.com/a_%28b%29%20c)"), tricky)

        # dashboard note edit flows to the page
        card = dash.locator(".card", has_text="Repeat this phrase")
        card.locator("textarea.note").fill("Edited from dashboard")
        card.locator("textarea.note").blur()
        page.wait_for_timeout(500)
        check("note edited in dashboard shows on page", page.locator("#p2 web-hl").first.get_attribute("title") == "Edited from dashboard")

        # click a highlight in the dashboard -> page tab focused and scrolled
        page.evaluate("() => scrollTo(0, 0)")
        dash.locator(".card .quote", has_text="scrolling to it").click()
        page.wait_for_timeout(1500)
        y = page.evaluate("() => scrollY")
        check("dashboard click scrolls the page to the highlight", y > 800, y)

        # opening a page that is not open yet
        page.close()
        before = len(ctx.pages)
        dash.locator(".card .quote", has_text="scrolling to it").click()
        dash.wait_for_timeout(3000)
        newp = [pg for pg in ctx.pages if "article.html" in pg.url]
        ok = bool(newp) and newp[0].evaluate("() => scrollY") > 800
        check("dashboard click opens the page and scrolls", ok, [pg.url for pg in ctx.pages])
        page = newp[0] if newp else ctx.new_page()

        # delete from dashboard -> gone from page; undo row stays
        card = dash.locator(".card", has_text="one text")
        card.locator("button.del").click()
        dash.wait_for_timeout(400)
        check("dashboard delete shows Undo row", dash.locator(".undoRow").count() == 1)
        check("dashboard delete removes from page", page.locator("#t web-hl").count() == 0)
        dash.locator(".undoRow button").click()
        dash.wait_for_timeout(400)
        check("dashboard undo restores", page.locator("#t web-hl").count() >= 1 and dash.locator(".card").count() == 6)

        # 11. side panel (opened as a page, pointed at the article tab)
        side = ctx.new_page()
        side.goto(f"chrome-extension://{ext}/sidepanel.html")
        side.evaluate(
            """async (u) => {
                const [t] = await chrome.tabs.query({ url: u });
                chrome.tabs.query = async () => [t];
                await render();
            }""",
            f"{base}/article.html",
        )
        check("side panel lists this page's highlights", side.locator(".card").count() == 6, side.locator(".card").count())

        # 12. late-loading content
        lazy = ctx.new_page()
        lazy.goto(f"{base}/lazy.html")
        lazy.wait_for_selector("#late")
        lazy.wait_for_timeout(400)
        highlight(lazy, "#late", "arrives two seconds late", color="blue")
        lazy.reload()
        lazy.wait_for_timeout(4500)
        check("highlight in late-loaded content restored", lazy.locator("#late web-hl").count() >= 1)

        # 13. real pages
        if REAL:
            for url, sel, phrase in [
                ("https://en.wikipedia.org/wiki/Highlighter", "#mw-content-text p", None),
                ("https://paulgraham.com/greatwork.html", "body", None),
            ]:
                rp = ctx.new_page()
                rp.goto(url, wait_until="load")
                rp.wait_for_timeout(1000)
                phrase = rp.evaluate(
                    """(sel) => { const ps = [...document.querySelectorAll(sel === 'body' ? 'font, td' : sel)].map(p => p.textContent.trim()).filter(t => t.length > 200);
                       const t = ps[1] || ps[0]; const words = t.split(/\\s+/); return words.slice(5, 14).join(' '); }""",
                    sel,
                )
                scope = rp.evaluate(
                    """([sel, ph]) => { const el = [...document.querySelectorAll(sel === 'body' ? 'font, td' : sel)].reverse().find(p => p.textContent.replace(/\\s+/g,' ').includes(ph)); el.id ||= 'wh-scope'; return '#' + CSS.escape(el.id); }""",
                    [sel, phrase],
                )
                got = rp.evaluate(SELECT_JS.replace("text.indexOf(phrase, at + 1)", "text.replace(/\\s/g,' ').indexOf(phrase, at + 1)"), [scope, phrase, 0])
                rp.wait_for_timeout(100)
                rp.locator("web-hl-ui button.note").click()
                rp.locator("web-hl-ui textarea").type("real page note", delay=5)
                rp.wait_for_timeout(700)
                rp.reload(wait_until="load")
                rp.wait_for_timeout(1500)
                m = marks(rp)
                ok = any(x["title"] == "real page note" and " ".join(x["text"].split()) == " ".join(got.split()) for x in m)
                check(f"real page restore with note: {url}", ok, [m, got])
                rp.close()


        # 14. notes column
        page = ctx.new_page()
        page.set_viewport_size({"width": 1280, "height": 720})
        page.on("console", lambda m: m.type == "error" and "404" not in m.text and errors.append(m.text))
        page.goto(f"{base}/notes.html")
        page.wait_for_timeout(500)
        check("no cards on a page without highlights", cards(page) == [])
        highlight(page, "#a", "its own note near the top", color="yellow", note="First note")
        check("note typed in toolbar: card not duplicated while box is open", len([c for c in cards(page) if c["text"] == "First note"]) <= 1)
        page.mouse.click(10, 500)  # click away: toolbar closes
        page.wait_for_timeout(300)
        c1 = card_for(page, "First note")
        check("card appears in the column after the note is saved", c1 is not None, cards(page))
        check("card is on the right side, inside the viewport", c1 and c1["right"] <= 1280 and c1["left"] > 960, c1)
        check("card is lined up with its highlight (within 3px)", c1 and abs(c1["top"] - c1["hl"]) <= 3, c1)
        check("toolbar is closed after clicking away", not toolbar_open(page))

        # two notes close together must not overlap
        highlight(page, "#near", "first idea", color="green", note="Near one")
        page.mouse.click(10, 500)
        highlight(page, "#near", "second idea", color="blue", note="Near two")
        page.mouse.click(10, 500)
        page.wait_for_timeout(300)
        n1, n2 = card_for(page, "Near one"), card_for(page, "Near two")
        check("two nearby notes both show as cards", n1 is not None and n2 is not None, cards(page))
        check("nearby cards do not overlap", n1 and n2 and n2["top"] >= n1["bottom"] - 0.5, [n1, n2])
        check("first of the nearby cards is lined up", n1 and abs(n1["top"] - n1["hl"]) <= 3, n1)

        # cards follow page scroll
        page.evaluate("() => scrollTo(0, 300)")
        page.wait_for_timeout(200)
        n1 = card_for(page, "Near one")
        check("cards stay lined up after scrolling", n1 and abs(n1["top"] - n1["hl"]) <= 3, n1)
        page.evaluate("() => scrollTo(0, 0)")

        # long notes are clamped, More expands, Less collapses
        CARD_H = "() => { const c = [...document.querySelector('web-hl-notes').shadowRoot.querySelectorAll('.card')].find(c => c.querySelector('textarea').value.startsWith('First note')); return c && { h: c.getBoundingClientRect().height, clamped: c.classList.contains('clamped'), more: c.querySelector('.more').textContent }; }"
        first_ta = page.locator("web-hl-notes .card textarea").nth(0)
        first_ta.click()
        first_ta.fill("First note " + "more words here. " * 30)
        page.wait_for_timeout(100)
        editing = page.evaluate(CARD_H)
        page.mouse.click(10, 500)
        page.wait_for_timeout(500)
        short = page.evaluate(CARD_H)
        check("long note shows in full while editing", editing and not editing["clamped"], editing)
        check("long note is shortened after editing", short and short["clamped"] and short["h"] < 140 and short["more"] == "More", short)
        page.locator("web-hl-notes .card .more").nth(0).click()
        page.wait_for_timeout(200)
        big = page.evaluate(CARD_H)
        check("More shows the whole note", big and not big["clamped"] and big["h"] > short["h"] + 40 and big["more"] == "Less", big)
        page.locator("web-hl-notes .card .more").nth(0).click()
        page.wait_for_timeout(200)
        back = page.evaluate(CARD_H)
        check("Less shortens it again", back and back["clamped"], back)
        n1, n2 = card_for(page, "Near one"), card_for(page, "Near two")
        check("cards still do not overlap after expanding", n1 and n2 and n2["top"] >= n1["bottom"] - 0.5, [n1, n2])
        first_ta.click()
        first_ta.fill("First note")
        page.mouse.click(10, 500)
        page.wait_for_timeout(500)

        # copy icon on a note card copies quote, note and source
        ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=base)
        page.locator("web-hl-notes .card .cp").first.click()
        page.wait_for_timeout(300)
        clip = page.evaluate("() => navigator.clipboard.readText()")
        check("on-page card copy: quote, note and source link", clip.startswith("> ") and "**Note:** First note" in clip and f"({base}/notes.html)" in clip, clip)
        check("on-page card copy shows a check", page.locator("web-hl-notes .card .cp.done").count() == 1)

        # hover link, both ways
        page.locator("web-hl-notes .card").nth(0).hover()
        page.wait_for_timeout(100)
        first = cards(page)[0]
        check("hovering a card lights up its highlight", "rgba(124, 58, 237" in first["lit"], first)
        page.mouse.move(5, 5)
        page.locator("#near web-hl").first.hover()
        page.wait_for_timeout(100)
        hot = [c for c in cards(page) if "hot" in c["cls"].split()]
        check("hovering a highlight lights up its card", len(hot) == 1, [c["cls"] for c in cards(page)])
        page.mouse.move(5, 5)

        # click-through: the column must not block the page
        blocked = page.evaluate("() => { const e = document.elementFromPoint(innerWidth - 4, 300); return e && e.tagName; }")
        check("empty column area does not block clicks", blocked in ("HTML", "BODY"), blocked)

        # edit a card in place: storage, dashboard, side panel
        ta = page.locator("web-hl-notes .card textarea").nth(0)
        ta.click()
        ta.fill("First note, edited in the card")
        page.wait_for_timeout(700)
        h = sw.evaluate("async () => (await HLStore.getAll()).find(h => h.text === 'its own note near the top')")
        check("editing a card saves to storage", h and h["note"] == "First note, edited in the card", h)
        check("note change shows as tooltip on the highlight", page.locator("#a web-hl").first.get_attribute("title") == "First note, edited in the card")
        dash2 = ctx.new_page()
        dash2.goto(f"chrome-extension://{ext}/dashboard.html")
        dash2.wait_for_selector(".card")
        dval = dash2.locator(".card", has_text="its own note near the top").locator("textarea.note").input_value()
        check("dashboard shows the note edited in a card", dval == "First note, edited in the card", dval)
        dash2.close()
        side2 = ctx.new_page()
        side2.goto(f"chrome-extension://{ext}/sidepanel.html")
        side2.evaluate(
            """async (u) => { const [t] = await chrome.tabs.query({ url: u }); chrome.tabs.query = async () => [t]; await render(); }""",
            f"{base}/notes.html",
        )
        sval = side2.locator(".card", has_text="its own note near the top").locator("textarea.note").input_value()
        check("side panel shows the note edited in a card", sval == "First note, edited in the card", sval)
        side2.close()
        page.bring_to_front()

        # edit on blur (no waiting for the debounce)
        ta = page.locator("web-hl-notes .card textarea").nth(0)
        ta.click()
        ta.fill("Saved on blur")
        page.mouse.click(10, 500)
        page.wait_for_timeout(250)
        h = sw.evaluate("async () => (await HLStore.getAll()).find(h => h.text === 'its own note near the top')")
        check("card note saves on blur", h and h["note"] == "Saved on blur", h)

        # change color from a card
        page.locator("web-hl-notes .card").nth(0).locator(".dot[data-color=pink]").click()
        page.wait_for_timeout(250)
        h = sw.evaluate("async () => (await HLStore.getAll()).find(h => h.text === 'its own note near the top')")
        check("color change from a card saves", h and h["color"] == "pink", h)

        # delete from a card, then undo
        n_before = len(cards(page))
        page.locator("web-hl-notes .card").nth(0).locator(".x").click()
        page.wait_for_timeout(300)
        check("delete from a card removes it and its highlight", len(cards(page)) == n_before - 1 and page.locator("#a web-hl").count() == 0)
        check("delete from a card shows an Undo", page.locator("web-hl-notes .stub .undoBtn").count() == 1)
        page.locator("web-hl-notes .stub .undoBtn").click()
        page.wait_for_timeout(400)
        check("undo brings the card and highlight back", len(cards(page)) == n_before and page.locator("#a web-hl").count() >= 1)

        # a note typed straight into a card: click a highlight without a note, type in its draft card
        highlight(page, "#far", "only reached by scrolling", color="purple")
        page.wait_for_timeout(300)
        drafts = [c for c in cards(page) if c["text"] == ""]
        check("highlight without a note shows an empty draft card while selected", len(drafts) == 1, cards(page))
        page.evaluate("() => scrollTo(0, 400)")
        page.wait_for_timeout(200)
        dta = page.locator("web-hl-notes .card", has=page.locator(".q", has_text="only reached")).locator("textarea")
        dta.click()
        dta.type("Typed in a card", delay=5)
        page.wait_for_timeout(700)
        h = sw.evaluate("async () => (await HLStore.getAll()).find(h => h.text === 'only reached by scrolling')")
        check("note typed directly in a card is saved", h and h["note"] == "Typed in a card", h)
        page.mouse.click(10, 500)
        page.wait_for_timeout(300)
        check("card stays after clicking away", card_for(page, "Typed in a card") is not None)
        page.evaluate("() => scrollTo(0, 0)")

        page.screenshot(path=str(TEST / "out" / "notes-column.png"))

        # narrow viewport: cards collapse to markers
        page.set_viewport_size({"width": 700, "height": 720})
        page.wait_for_timeout(500)
        cs = cards(page)
        check("narrow page: every card collapses to a marker", len(cs) >= 3 and all(c["mini"] and c["width"] <= 26 for c in cs), cs)
        check("narrow page: marker lined up with its highlight", all(abs(c["top"] - c["hl"]) <= 3 or c["top"] > c["hl"] for c in cs if c["hl"] is not None) and abs(cs[0]["top"] - cs[0]["hl"]) <= 3, cs)
        page.screenshot(path=str(TEST / "out" / "notes-narrow.png"))
        page.locator("web-hl-notes .card").nth(0).click()
        page.wait_for_timeout(200)
        cs = cards(page)
        check("narrow page: click on a marker expands it as a card", cs[0]["open"] and cs[0]["width"] > 150, cs[0])
        page.screenshot(path=str(TEST / "out" / "notes-narrow-open.png"))
        page.mouse.click(10, 600)
        page.wait_for_timeout(200)
        check("narrow page: clicking elsewhere collapses it", not any(c["open"] for c in cards(page)))
        page.set_viewport_size({"width": 1280, "height": 720})
        page.wait_for_timeout(500)
        check("wide again: full cards come back", all(not c["mini"] for c in cards(page)) and len(cards(page)) >= 3)

        # toggle
        ts = toggle_state(page)
        check("toggle is visible when the page has notes", ts and ts["show"] and not ts["off"], ts)
        page.locator("web-hl-notes .toggle").click()
        page.wait_for_timeout(300)
        visible = page.evaluate("() => { const l = document.querySelector('web-hl-notes').shadowRoot.querySelector('.layer'); return getComputedStyle(l).display !== 'none' && l.querySelectorAll('.card').length > 0; }")
        check("toggle hides all cards", not visible)
        check("toggle stays visible while hidden", toggle_state(page)["show"] and toggle_state(page)["off"])
        pref = sw.evaluate("async () => (await chrome.storage.local.get('pref:notesHidden'))['pref:notesHidden']")
        check("hidden choice is stored in chrome.storage.local", pref is True, pref)
        page.reload()
        page.wait_for_timeout(1200)
        check("hidden choice is remembered after reload", len(cards(page)) == 0 and toggle_state(page)["off"], toggle_state(page))
        page.locator("web-hl-notes .toggle").click()
        page.wait_for_timeout(400)
        check("toggle shows the cards again", len(cards(page)) >= 3, cards(page))
        c = card_for(page, "Saved on blur")
        check("cards line up again after show/reload", c and abs(c["top"] - c["hl"]) <= 3, c)
        page.close()


        # 15. follow-up fixes: toggle clearance, marker overlay, connectors, inner scroll
        page = ctx.new_page()
        page.set_viewport_size({"width": 1280, "height": 720})
        page.on("console", lambda m: m.type == "error" and "404" not in m.text and errors.append(m.text))
        page.goto(f"{base}/notes.html")
        page.wait_for_timeout(1200)
        TOGGLE_JS = "() => { const sr = document.querySelector('web-hl-notes').shadowRoot; const r = sr.querySelector('.toggle').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; }"
        for want_top in (15, 60, 300):
            first = next(c for c in cards(page) if c["text"] == "Saved on blur")
            page.evaluate("([y]) => scrollTo(0, y)", [first["hl"] + page.evaluate("() => scrollY") - want_top])
            page.wait_for_timeout(250)
            tg = page.evaluate(TOGGLE_JS)
            cs = cards(page)
            clash = [c for c in cs if c["right"] > tg["l"] - 2 and c["left"] < tg["r"] + 2 and c["bottom"] > tg["t"] - 2 and c["top"] < tg["b"] + 2]
            check(f"toggle does not overlap any card (card at y={want_top})", not clash and len(cs) >= 3, [tg, clash])
        page.evaluate("() => scrollTo(0, 0)")
        page.wait_for_timeout(200)

        cs = cards(page)
        conns = page.evaluate(
            "() => Object.fromEntries([...document.querySelector('web-hl-notes').shadowRoot.querySelectorAll('.card')].map(c => [c.dataset.id, getComputedStyle(c.querySelector('.conn')).display]))"
        )
        pushed = [c for c in cs if abs(c["top"] - c["hl"]) > 3]
        aligned = [c for c in cs if abs(c["top"] - c["hl"]) <= 3]
        check("a pushed-down card has a connector line", pushed and all(conns[c["id"]] == "block" for c in pushed), [conns, cs])
        check("an aligned card has no connector", aligned and all(conns[c["id"]] == "none" for c in aligned), conns)
        page.screenshot(path=str(TEST / "out" / "notes-connector.png"))

        page.set_viewport_size({"width": 700, "height": 720})
        page.wait_for_timeout(500)
        for text in ("Near two", "Near one", "Saved on blur"):
            c = next(c for c in cards(page) if c["text"] == text)
            page.locator(f'web-hl-notes .card[data-id="{c["id"]}"]').click()
            page.wait_for_timeout(200)
            c = next(c for c in cards(page) if c["id"] == c["id"] and c["open"])
            rects = page.evaluate(
                "(id) => [...document.querySelectorAll(`web-hl[data-hl-id=\"${id}\"]`)].flatMap(m => [...m.getClientRects()]).map(r => [r.left, r.top, r.right, r.bottom])",
                c["id"],
            )
            hit = [r for r in rects if c["left"] < r[2] and c["right"] > r[0] and c["top"] < r[3] and c["bottom"] > r[1]]
            check(f"opened marker does not cover its highlight ({text})", c["open"] and rects and not hit and c["width"] <= 205, [c, rects])
            if text == "Near two":
                page.screenshot(path=str(TEST / "out" / "notes-narrow-open2.png"))
            page.keyboard.press("Escape")
            page.wait_for_timeout(150)
        check("Escape closes the opened marker", not any(c["open"] for c in cards(page)))
        page.set_viewport_size({"width": 1280, "height": 720})
        page.close()

        sc = ctx.new_page()
        sc.set_viewport_size({"width": 1280, "height": 720})
        sc.on("console", lambda m: m.type == "error" and "404" not in m.text and errors.append(m.text))
        sc.goto(f"{base}/scroller.html")
        sc.wait_for_timeout(500)
        highlight(sc, "#s1", "sentence to mark", color="yellow", note="Inside the box")
        sc.mouse.click(10, 600)
        sc.wait_for_timeout(300)
        c = card_for(sc, "Inside the box")
        check("card for text inside a scroll box is lined up", c and abs(c["top"] - c["hl"]) <= 3, c)
        sc.evaluate("() => { document.querySelector('#box').scrollTop = 20; }")
        sc.wait_for_timeout(300)
        c2 = card_for(sc, "Inside the box")
        check("card follows the inner scroll", c2 and abs(c2["top"] - c2["hl"]) <= 3 and c2["top"] < c["top"] - 10, [c, c2])
        sc.evaluate("() => { document.querySelector('#box').scrollTop = 1000; }")
        sc.wait_for_timeout(300)
        check("card is hidden when its highlight scrolls out of the box", card_for(sc, "Inside the box") is None, cards(sc))
        sc.evaluate("() => { document.querySelector('#box').scrollTop = 0; }")
        sc.wait_for_timeout(300)
        c3 = card_for(sc, "Inside the box")
        check("card comes back when scrolled into view again", c3 and abs(c3["top"] - c3["hl"]) <= 3, c3)
        sc.close()


        # 16. page squeeze and resizable pane
        wp = ctx.new_page()
        wp.set_viewport_size({"width": 1280, "height": 720})
        wp.on("console", lambda m: m.type == "error" and "404" not in m.text and errors.append(m.text))
        wp.goto(f"{base}/wide.html")
        wp.wait_for_timeout(500)
        LAYOUT_JS = "() => ({ body: document.body.getBoundingClientRect().width, tb: document.querySelector('#tb').getBoundingClientRect().right, inline: document.documentElement.style.marginRight, cw: document.documentElement.clientWidth })"
        orig = wp.evaluate(LAYOUT_JS)
        check("test page starts with its own inline margin", orig["inline"] == "3px", orig)
        highlight(wp, "#p1", "almost no free space at its right", color="yellow", note="Squeeze note")
        wp.mouse.click(30, 600)
        wp.wait_for_timeout(500)
        sq = wp.evaluate(LAYOUT_JS)
        cs = cards(wp)
        check("page is squeezed when a note needs room", sq["body"] < orig["body"] - 100 and sq["inline"] != "3px", [orig, sq])
        check("viewport width itself is unchanged by the squeeze", sq["cw"] == orig["cw"], sq)
        check("squeezed page shows full cards, not markers", len(cs) == 1 and not cs[0]["mini"] and cs[0]["width"] > 150, cs)
        check("card does not cover the page's text box", cs and cs[0]["left"] >= sq["tb"] - 0.5, [cs, sq])
        check("squeezed card is lined up with its highlight", cs and abs(cs[0]["top"] - cs[0]["hl"]) <= 3, cs)
        wp.screenshot(path=str(TEST / "out" / "notes-squeezed.png"))

        # hide notes: original layout comes back exactly
        wp.locator("web-hl-notes .toggle").click()
        wp.wait_for_timeout(400)
        back = wp.evaluate(LAYOUT_JS)
        check("hiding notes restores the page width and its own margin exactly", back == orig, [orig, back])
        wp.locator("web-hl-notes .toggle").click()
        wp.wait_for_timeout(400)
        check("showing notes squeezes again", wp.evaluate(LAYOUT_JS)["body"] < orig["body"] - 100)

        # drag the handle: wider pane, bigger squeeze, remembered after reload
        GRIP_JS = "() => { const r = document.querySelector('web-hl-notes').shadowRoot.querySelector('.grip').getBoundingClientRect(); return [r.left + r.width / 2, r.width]; }"
        gx, gw = wp.evaluate(GRIP_JS)
        check("resize handle is visible next to the cards", gw > 0 and gx < cards(wp)[0]["left"], [gx, gw])
        w0 = cards(wp)[0]["width"]
        wp.mouse.move(gx, 300)
        wp.mouse.down()
        wp.mouse.move(gx - 60, 300, steps=4)
        wp.mouse.move(gx - 100, 300, steps=4)
        mid = cards(wp)[0]
        mid_l = wp.evaluate(LAYOUT_JS)
        wp.mouse.up()
        wp.wait_for_timeout(300)
        check("dragging the handle widens the cards live", mid["width"] > w0 + 80, [w0, mid["width"]])
        check("dragging the handle increases the squeeze live", mid_l["body"] < sq["body"] - 80, [sq, mid_l])
        c = cards(wp)[0]
        check("card still lined up and clear of the text after drag", abs(c["top"] - c["hl"]) <= 3 and c["left"] >= wp.evaluate(LAYOUT_JS)["tb"] - 0.5, c)
        pw = sw.evaluate("async () => (await chrome.storage.local.get('pref:notesWidth'))['pref:notesWidth']")
        check("pane width is saved with the other settings", pw and abs(pw - c["width"]) <= 1, [pw, c["width"]])
        wp.screenshot(path=str(TEST / "out" / "notes-wider.png"))
        wp.reload()
        wp.wait_for_timeout(1200)
        c2 = cards(wp)[0]
        check("pane width is remembered after reload", abs(c2["width"] - c["width"]) <= 1, [c, c2])

        # clamps
        gx, gw = wp.evaluate(GRIP_JS)
        wp.mouse.move(gx, 300)
        wp.mouse.down()
        wp.mouse.move(5, 300, steps=6)
        wp.mouse.up()
        wp.wait_for_timeout(300)
        check("width is capped at 480px", abs(cards(wp)[0]["width"] - 480) <= 1, cards(wp)[0]["width"])
        gx, gw = wp.evaluate(GRIP_JS)
        wp.mouse.move(gx, 300)
        wp.mouse.down()
        wp.mouse.move(1275, 300, steps=6)
        wp.mouse.up()
        wp.wait_for_timeout(300)
        check("width is at least 180px", abs(cards(wp)[0]["width"] - 180) <= 1, cards(wp)[0]["width"])
        gx, gw = wp.evaluate(GRIP_JS)
        wp.mouse.dblclick(gx, 300)
        wp.wait_for_timeout(300)
        check("double-click on the handle resets the width", abs(cards(wp)[0]["width"] - 224) <= 1, cards(wp)[0]["width"])

        # a window too narrow to squeeze falls back to markers and leaves the page alone
        wp.set_viewport_size({"width": 760, "height": 720})
        wp.wait_for_timeout(500)
        n = wp.evaluate(LAYOUT_JS)
        check("very narrow window: markers, page not squeezed", all(c["mini"] for c in cards(wp)) and n["inline"] == "3px", [cards(wp), n])
        wp.set_viewport_size({"width": 1280, "height": 720})
        wp.wait_for_timeout(500)
        check("back to a wide window: squeezed with full cards again", cards(wp) and not cards(wp)[0]["mini"])
        wp.close()


        # 17. wide windows: cards must be visible and inside the viewport (bug: nothing showed at full size)
        def in_view(c, vw, vh):
            return c["vis"] == "visible" and c["width"] > 0 and c["left"] >= 0 and c["right"] <= vw

        for pname, sel, phrase in [
            ("notes.html", "#a", "its own note near the top"),  # centered column, already has a note
            ("wide.html", "#p1", "almost no free space at its right"),  # full-width page
            ("stubborn.html", "#p1", "hardly any free space"),  # page that ignores a margin squeeze
            ("posrel.html", "#p1", "hardly any free space"),  # positioned <html>
        ]:
            vp = ctx.new_page()
            vp.on("console", lambda m: m.type == "error" and "404" not in m.text and errors.append(m.text))
            vp.set_viewport_size({"width": 1280, "height": 800})
            vp.goto(f"{base}/{pname}")
            vp.wait_for_timeout(500)
            if pname not in ("notes.html", "wide.html"):
                highlight(vp, sel, phrase, color="yellow", note="Wide window note")
                vp.mouse.click(2, 600)
                vp.wait_for_timeout(400)
            for vw, vh in [(1512, 982), (1920, 1080), (2560, 1440)]:
                vp.set_viewport_size({"width": vw, "height": vh})
                vp.wait_for_timeout(600)
                cs = cards(vp)
                tg = toggle_state(vp)
                ok = len(cs) >= 1 and all(in_view(c, vw, vh) for c in cs) and any(0 <= c["top"] < vh for c in cs) and tg and tg["show"]
                text_right = vp.evaluate("() => Math.max(...[...document.querySelectorAll('p')].map(p => { const r = document.createRange(); r.selectNodeContents(p); return r.getBoundingClientRect().right; }))")
                clear = all(c["mini"] or c["left"] >= text_right - 0.5 or c["top"] > 3000 for c in cs)
                check(f"cards visible inside the viewport at {vw}px ({pname})", ok, [cs, tg])
                if pname in ("wide.html", "posrel.html"):
                    check(f"cards do not cover the text at {vw}px ({pname})", clear, [cs, text_right])
            vp.close()


        # 18. a blog with sidenotes (wide windows show them in the right margin, narrow ones hide them)
        sp = ctx.new_page()
        sp.on("console", lambda m: m.type == "error" and "404" not in m.text and errors.append(m.text))
        sp.set_viewport_size({"width": 1440, "height": 900})
        sp.goto(f"{base}/sidenotes.html")
        sp.wait_for_timeout(600)
        highlight(sp, "#b1", "This is a body paragraph", color="yellow", note="Body note")
        sp.mouse.click(2, 600)
        sp.wait_for_timeout(500)
        ASIDE_RIGHT = "() => Math.max(...[...document.querySelectorAll('aside.sidenote')].filter(a => !a.hidden).map(a => a.getBoundingClientRect().right))"
        for vw in (1440, 1512):
            sp.set_viewport_size({"width": vw, "height": 900})
            sp.wait_for_timeout(700)
            cs = cards(sp)
            ar = sp.evaluate(ASIDE_RIGHT)
            check(f"sidenote page at {vw}px: card visible in the viewport", len(cs) == 1 and cs[0]["vis"] == "visible" and cs[0]["right"] <= vw and not cs[0]["mini"], cs)
            check(f"sidenote page at {vw}px: card does not sit on the sidenotes", cs and cs[0]["left"] >= ar - 0.5, [cs, ar])
        sp.set_viewport_size({"width": 1440, "height": 900})
        sp.wait_for_timeout(500)

        # a highlight made in the sidenote copy of a footnote
        highlight(sp, "aside.sidenote", "gross margin grew by seventy two", color="blue", note="Side note")
        sp.mouse.click(2, 600)
        sp.wait_for_timeout(400)
        SHOWN = "() => [...new Set([...document.querySelectorAll('web-hl')].map(m => m.dataset.hlId))].map(id => { const ms = [...document.querySelectorAll(`web-hl[data-hl-id=\"${id}\"]`)]; return { aside: !!ms[0].closest('aside'), rects: ms[0].getClientRects().length, text: ms.map(m => m.textContent).join('') }; })"
        sp.set_viewport_size({"width": 1000, "height": 900})
        sp.reload()
        sp.wait_for_timeout(2500)
        sh = [x for x in sp.evaluate(SHOWN) if "gross margin" in x["text"]]
        check("narrow window: highlight from the sidenote shows in the visible footnote", len(sh) == 1 and sh[0]["rects"] > 0 and not sh[0]["aside"], sh)
        sp.set_viewport_size({"width": 1440, "height": 900})
        sp.wait_for_timeout(1500)
        sh = [x for x in sp.evaluate(SHOWN) if "gross margin" in x["text"]]
        check("wide window again: it moves back to the visible sidenote", len(sh) == 1 and sh[0]["rects"] > 0 and sh[0]["aside"], sh)
        check("wide window: both notes show as cards", len(cards(sp)) == 2, cards(sp))
        st = sp.evaluate("() => ({...document.querySelector('web-hl-notes').dataset})")
        check("status counts are on the notes element for debugging", st.get("placed") == "2" and st.get("pending") == "0", st)
        sp.close()

        check("no page or extension errors", not errors, errors)
        ctx.close()
    srv.shutdown()
    shutil.rmtree(profile, ignore_errors=True)
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()

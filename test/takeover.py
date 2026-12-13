"""Update takeover: inject a second copy into a live tab (what background.js does after an update)
and check the new copy replaces the old one cleanly. Run: python test/takeover.py"""
import sys, tempfile
sys.path.insert(0, str(__import__("pathlib").Path(__file__).parent))
import e2e
from playwright.sync_api import sync_playwright
ROOT = e2e.ROOT
srv, base = e2e.serve()
with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(tempfile.mkdtemp(), channel="chromium", headless=True,
        args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}"])
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
    page = ctx.new_page(); errs = []
    page.on("console", lambda m: m.type in ("error", "warning") and errs.append(m.text))
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.set_viewport_size({"width": 1100, "height": 800})
    page.goto(f"{base}/article.html"); page.wait_for_timeout(600)
    page.evaluate(e2e.SELECT_JS, ["#p1", "quick brown fox", 0]); page.wait_for_timeout(100)
    page.locator("web-hl-ui .dot[data-color=green]").click(); page.wait_for_timeout(200)
    page.locator("web-hl-ui button.note").click(); page.locator("web-hl-ui textarea").type("before update"); page.wait_for_timeout(600)
    page.mouse.click(5, 5); page.wait_for_timeout(400)
    count = "() => ({hl: document.querySelectorAll('web-hl').length, ui: document.querySelectorAll('web-hl-ui').length, notes: document.querySelectorAll('web-hl-notes').length, cards: [...document.querySelectorAll('web-hl-notes')].map(n=>n.shadowRoot.querySelectorAll('.card').length), toast: document.querySelectorAll('web-hl-toast').length, gen: document.documentElement.dataset.hlGen, html: document.documentElement.getAttribute('style')})"
    b = page.evaluate(count); print("before", b)
    tab = sw.evaluate("async () => (await chrome.tabs.query({url: '*://*/article.html'}))[0].id")
    sw.evaluate("(id) => chrome.scripting.executeScript({target: {tabId: id}, files: chrome.runtime.getManifest().content_scripts[0].js})", tab)
    page.wait_for_timeout(1200)
    a = page.evaluate(count); print("after takeover", a)
    page.evaluate(e2e.SELECT_JS, ["#p1", "has bold words", 0]); page.wait_for_timeout(200)
    page.locator("web-hl-ui .dot[data-color=blue]").click(); page.wait_for_timeout(500)
    print("stored", sw.evaluate("async () => (await HLStore.getAll()).map(h => [h.text, h.note])"))
    print("after new", page.evaluate(count))
    print("errors", errs[:5])
    ok = a["gen"] != b["gen"] and a["hl"] == 1 and a["notes"] == 1 and a["toast"] == 0
    print("TAKEOVER", "PASS" if ok else "FAIL")
    ctx.close()
srv.shutdown()

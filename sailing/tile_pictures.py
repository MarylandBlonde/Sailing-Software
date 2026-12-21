"""Draw the session card pictures for the dashboard, in a headless browser.

Run by the sync workflow after the sync:

    python -m sailing.tile_pictures --check   # are any pictures missing?
    python -m sailing.tile_pictures           # draw the missing ones

It opens web/tile-render.html (served from this checkout) in Chromium, which
draws each session's area with the same light map the dashboard uses, saves
the picture in the "tracks" bucket as pics/<garmin_id>.webp and notes it in
the session's preview (preview.pic). A phone or computer then never has to
draw a card map itself: it cuts its card's part out of this picture.

Needs Playwright (pip install playwright; playwright install --with-deps
chromium) only when pictures are missing, so --check runs first.
"""

from __future__ import annotations

import argparse
import base64
import functools
import logging
import os
import re
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .supabase_store import SupabaseStore

log = logging.getLogger("sync")

def _web_dir() -> Path:
    """The app's web/ folder in this checkout (the package may be installed
    elsewhere, so look in the working folder first)."""
    for d in (Path.cwd() / "web", Path(__file__).resolve().parent.parent / "web"):
        if (d / "cardview.js").exists():
            return d
    raise SystemExit("Can't find web/cardview.js: run this from the repository folder")


WEB = _web_dir()
MAX_PER_RUN = 200


def server_pic() -> dict:
    """SERVER_PIC from web/cardview.js, so the app and the sync can't drift apart."""
    text = (WEB / "cardview.js").read_text()
    m = re.search(r"SERVER_PIC\s*=\s*\{([^}]*)\}", text)
    return {k: int(v) for k, v in re.findall(r"(\w+):\s*(\d+)", m.group(1))}


def missing(rows: list[dict], version: int) -> list[dict]:
    """Sessions with a preview and bounds but no picture of this version."""
    return [
        r for r in rows
        if isinstance(r.get("preview"), dict)
        and None not in (r.get("south"), r.get("west"), r.get("north"), r.get("east"))
        and (r["preview"].get("pic") or {}).get("v") != version
    ]


def list_rows(store: SupabaseStore) -> list[dict]:
    if not store.sail_previews():  # also finds out whether the preview column exists
        return []
    return store.list_sails("garmin_id,name,south,west,north,east,preview")


class _Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve_web() -> tuple[ThreadingHTTPServer, str]:
    handler = functools.partial(_Quiet, directory=str(WEB))
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{httpd.server_address[1]}/tile-render.html"


def draw(store: SupabaseStore, rows: list[dict], pic: dict, page) -> int:
    done = 0
    for r in rows[:MAX_PER_RUN]:
        gid = int(r["garmin_id"])
        try:
            res = page.evaluate("(b) => window.drawCardPicture(b)", [r["south"], r["west"], r["north"], r["east"]])
            if res.get("error"):
                log.warning("No card picture for %s: %s", gid, res["error"])
                continue
            data = base64.b64decode(res["webp"])
            path = f"pics/{gid}.webp"
            store.upload("tracks", path, data, "image/webp")
            preview = dict(r["preview"])
            preview["pic"] = {"v": pic["v"], "path": path, "w": pic["w"], "h": pic["h"], "dpr": pic["dpr"], "z": res["z"]}
            store.update_sail(gid, {"preview": preview})
            done += 1
            log.info("Card picture for %s (%s): %.0f KB", gid, r.get("name"), len(data) / 1024)
        except Exception:
            log.exception("Couldn't draw the card picture for %s", gid)
    return done


def run(store: SupabaseStore) -> int:
    from playwright.sync_api import sync_playwright

    pic = server_pic()
    rows = missing(list_rows(store), pic["v"])
    if not rows:
        return 0
    httpd, url = serve_web()
    try:
        with sync_playwright() as p:
            # Software WebGL: the GitHub runner has no graphics card.
            browser = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
            page = browser.new_page(viewport={"width": pic["w"], "height": pic["h"]})
            page.set_default_timeout(60_000)
            page.on("console", lambda m: m.type in ("error", "warning") and log.info("page: %s", m.text))
            page.goto(url)
            page.wait_for_function("window.cardPictureReady === true")
            done = draw(store, rows, pic, page)
            browser.close()
    finally:
        httpd.shutdown()
    return done


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="only say whether any pictures are missing")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    for name in ("SUPABASE_URL", "SUPABASE_SECRET_KEY"):
        if not os.environ.get(name):
            raise SystemExit(f"Missing setting: {name}")
    store = SupabaseStore(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    if args.check:
        n = len(missing(list_rows(store), server_pic()["v"]))
        log.info("%d session(s) need a card picture", n)
        out = os.environ.get("GITHUB_OUTPUT")
        if out:
            with open(out, "a") as f:
                f.write(f"needed={'true' if n else 'false'}\n")
        return
    log.info("Done: %d card picture(s) drawn", run(store))


if __name__ == "__main__":
    main()

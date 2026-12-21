"""A small preview of each session, saved in the sails table by the sync.

The dashboard draws its session tiles, overview pins and tile weather from
this instead of downloading every full track (about 5 KB instead of 180 KB
per session). It holds:

    v        format version (1)
    line     the course as segments of [lat, lon] points, split where the
             recording stops for more than 10 s (pauses), smoothed over about
             9 seconds and then simplified to about 3 m of detail (finer for
             small sessions). At tile size one pixel is about 7 m, so it looks
             the same as the full track.
    center   average of all GPS points, where the overview pin goes
    start    first GPS point
    wind_kn  average wind (kn) and
    air_f    air temperature (°F), from the session's weather
    place    nearest neighbourhood, hamlet or town (OpenStreetMap's Nominatim)

The app keeps using the full track for sessions you've cut, since the cut
changes the line and the centre.
"""

from __future__ import annotations

import logging
import math
import time

log = logging.getLogger("sync")

GAP_S = 10          # same as trackSegments in web/dashboard.js
SMOOTH_R = 4        # neighbours on each side: a 9-point (about 9 s) average
TOLERANCE_M = 3.0   # Douglas-Peucker detail

# Same order as PLACE_FIELDS in web/dashboard.js.
PLACE_FIELDS = (
    "neighbourhood", "hamlet", "suburb", "quarter", "isolated_dwelling",
    "village", "town", "city_district", "city", "municipality",
)
NOMINATIM = "https://nominatim.openstreetmap.org/reverse"


def segments(points: list) -> list[list[tuple[float, float]]]:
    """Track rows [t, lat, lon, ...] -> runs of (lat, lon), split at gaps over 10 s."""
    segs, seg, prev_t = [], [], None
    for p in points:
        if p[1] is None or p[2] is None:
            continue
        if prev_t is not None and p[0] - prev_t > GAP_S and seg:
            segs.append(seg)
            seg = []
        seg.append((p[1], p[2]))
        prev_t = p[0]
    if seg:
        segs.append(seg)
    return segs


def smooth(seg: list[tuple[float, float]], r: int = SMOOTH_R) -> list[tuple[float, float]]:
    """Average each point with r neighbours each side; keep the real start and end."""
    n = len(seg)
    if n < 3:
        return list(seg)
    # Running sums so long sessions stay fast.
    sla, slo = [0.0], [0.0]
    for la, lo in seg:
        sla.append(sla[-1] + la)
        slo.append(slo[-1] + lo)
    out = []
    for i in range(n):
        a, b = max(0, i - r), min(n - 1, i + r) + 1
        out.append(((sla[b] - sla[a]) / (b - a), (slo[b] - slo[a]) / (b - a)))
    out[0], out[-1] = seg[0], seg[-1]
    return out


def simplify(seg: list[tuple[float, float]], tol_m: float = TOLERANCE_M) -> list[tuple[float, float]]:
    """Douglas-Peucker: drop points that sit within tol_m of the line through their neighbours."""
    if len(seg) < 3:
        return list(seg)
    lat0 = math.radians(sum(p[0] for p in seg) / len(seg))
    ky, kx = 111_320.0, 111_320.0 * math.cos(lat0)  # metres per degree, locally
    xy = [(lo * kx, la * ky) for la, lo in seg]
    keep = [False] * len(seg)
    keep[0] = keep[-1] = True
    stack = [(0, len(seg) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = xy[a], xy[b]
        dx, dy = bx - ax, by - ay
        length2 = dx * dx + dy * dy
        worst, worst_i = -1.0, -1
        for i in range(a + 1, b):
            px, py = xy[i]
            if length2 == 0:
                d = math.hypot(px - ax, py - ay)
            else:
                d = abs(dy * (px - ax) - dx * (py - ay)) / math.sqrt(length2)
            if d > worst:
                worst, worst_i = d, i
        if worst > tol_m:
            keep[worst_i] = True
            stack.append((a, worst_i))
            stack.append((worst_i, b))
    return [p for p, k in zip(seg, keep) if k]


def tolerance_m(points: list) -> float:
    """About 3 m for a normal session. A small one (a short practice drill)
    fills the card at a closer zoom, where 3 m would show as corners, so it
    keeps finer detail: about a quarter of a card pixel, never under 0.5 m."""
    gps = [(p[1], p[2]) for p in points if p[1] is not None and p[2] is not None]
    if not gps:
        return TOLERANCE_M
    lats, lons = [p[0] for p in gps], [p[1] for p in gps]
    ky = 111_320.0
    kx = ky * math.cos(math.radians((min(lats) + max(lats)) / 2))
    extent = max((max(lats) - min(lats)) * ky, (max(lons) - min(lons)) * kx)
    return max(0.5, min(TOLERANCE_M, extent / 1500))


def preview_line(points: list) -> list[list[list[float]]]:
    tol = tolerance_m(points)
    return [
        [[round(la, 5), round(lo, 5)] for la, lo in simplify(smooth(seg), tol)]
        for seg in segments(points)
    ]


def center_and_start(points: list):
    """Same as meanCenter and the first GPS point in web/dashboard.js."""
    gps = [(p[1], p[2]) for p in points if p[1] is not None and p[2] is not None]
    if not gps:
        return None, None
    c = [round(sum(p[0] for p in gps) / len(gps), 6), round(sum(p[1] for p in gps) / len(gps), 6)]
    return c, [round(gps[0][0], 6), round(gps[0][1], 6)]


def _get_json(url: str, params: dict) -> dict:
    import requests

    resp = requests.get(url, params=params, timeout=20, headers={"User-Agent": "MD Sails session sync"})
    resp.raise_for_status()
    return resp.json()


_last_lookup = 0.0


def place_name(center, start, get_json=None) -> str | None:
    """Nearest neighbourhood, hamlet or town to the middle of the session, or to
    where it started if the middle is out on open water. Nominatim allows one
    request a second. Never raises."""
    global _last_lookup
    get_json = get_json or _get_json
    for spot in (center, start):
        if not spot:
            continue
        wait = 1.1 - (time.monotonic() - _last_lookup)
        if wait > 0 and get_json is _get_json:
            time.sleep(wait)
        _last_lookup = time.monotonic()
        try:
            doc = get_json(NOMINATIM, {
                "format": "jsonv2", "addressdetails": 1, "zoom": 16, "accept-language": "en",
                "lat": f"{spot[0]:.5f}", "lon": f"{spot[1]:.5f}",
            })
        except Exception as e:
            log.warning("Couldn't look up the place name: %s", e)
            return None
        address = (doc or {}).get("address") or {}
        for field in PLACE_FIELDS:
            if address.get(field):
                return address[field]
    return None


def session_preview(doc: dict, old: dict | None = None, get_json=None) -> dict:
    """The preview for one session's track JSON.

    `old` is the preview saved before: its place name is kept when the
    centre hasn't moved, so a re-run doesn't ask Nominatim again.
    """
    points = doc.get("points") or []
    center, start = center_and_start(points)
    weather = doc.get("weather") or {}
    place = None
    if old and old.get("place") and old.get("center") == center:
        place = old["place"]
    elif center:
        place = place_name(center, start, get_json)
    line = preview_line(points)
    out = {
        "v": 1,
        "line": line,
        "center": center,
        "start": start,
        "wind_kn": (weather.get("wind") or {}).get("avg_kn"),
        "air_f": (weather.get("air") or {}).get("f"),
        "place": place,
    }
    # The card picture the sync drew (sailing/tile_pictures.py) still fits
    # while the course hasn't changed.
    if old and old.get("pic") and old.get("line") == line:
        out["pic"] = old["pic"]
    return out

"""The track file the app downloads, packed small.

In memory a track is a dict whose "points" are rows of
[seconds since start, lat, lon, speed in knots, heading in degrees], plus
"pauses", "weather", "maneuvers" and so on (see sync.track_json).

On disk (version 2) the rows are stored as columns, each value as the
difference from the one before it, in whole units (seconds, millionths of
a degree, hundredths of a knot, degrees), and the whole JSON is gzipped.
Consecutive GPS points differ by small amounts, so this is about 10 times
smaller than the old one-row-per-second JSON, with exactly the same values.

    {"v": 2, "start_time": ..., "pauses": ..., ...,
     "cols": {"t": [...], "lat": [...], "lon": [...], "kn": [...], "hdg": [...]}}

A null stays null and doesn't move the running value. unpack_track also
reads the old plain JSON files, so both kinds can sit side by side.
web/app.js (unpackTrack) reads the same format: keep the two in step.
"""

from __future__ import annotations

import gzip
import json

VERSION = 2
# Column name, and how many whole units make one of the row's units.
COLUMNS = (("t", 1), ("lat", 1_000_000), ("lon", 1_000_000), ("kn", 100), ("hdg", 1))
CONTENT_TYPE = "application/octet-stream"


def track_path(garmin_id: int) -> str:
    return f"{garmin_id}.trk"


def _deltas(values, scale: int) -> list:
    out, last = [], 0
    for v in values:
        if v is None:
            out.append(None)
            continue
        i = round(v * scale)
        out.append(i - last)
        last = i
    return out


def _undeltas(deltas: list, scale: int) -> list:
    out, last = [], 0
    for d in deltas:
        if d is None:
            out.append(None)
            continue
        last += d
        out.append(last if scale == 1 else last / scale)
    return out


def pack_track(doc: dict) -> bytes:
    rows = doc.get("points") or []
    packed = {k: v for k, v in doc.items() if k not in ("points", "fields")}
    packed["v"] = VERSION
    packed["cols"] = {name: _deltas([r[i] for r in rows], scale) for i, (name, scale) in enumerate(COLUMNS)}
    # mtime=0: the same track always packs to the same bytes.
    return gzip.compress(json.dumps(packed, separators=(",", ":")).encode(), compresslevel=9, mtime=0)


def unpack_track(raw: bytes) -> dict:
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    doc = json.loads(raw)
    cols = doc.pop("cols", None)
    if cols is None:
        return doc  # old plain JSON, already one row per second
    doc.pop("v", None)
    columns = [_undeltas(cols[name], scale) for name, scale in COLUMNS]
    doc["fields"] = [name for name, _ in COLUMNS]
    doc["points"] = [list(r) for r in zip(*columns)]
    return doc

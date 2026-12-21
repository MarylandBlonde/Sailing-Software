"""Pauses on the watch (time on the dock or the coach boat) aren't sailing time."""

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sailing import read_sail
from sailing.fit_reader import find_pauses
from sailing.sync import recalc, stats_after_cuts, track_json

SAMPLE = Path(__file__).parent / "data" / "sample_sail.fit"
T0 = datetime(2026, 10, 23, 18, 0, tzinfo=timezone.utc)


def at(s):
    return T0 + timedelta(seconds=s)


def test_find_pauses():
    events = [(at(0), "start"), (at(100), "stop_all"), (at(400), "start"), (at(500), "stop_all"),
              (at(520), "start"), (at(900), "stop_all")]
    # The 20 s one (500..520) is a stray button press, not a real pause.
    assert find_pauses(events) == [(at(100), at(400))]
    # The last stop is pressing save, not a pause.
    assert find_pauses([(at(0), "start"), (at(900), "stop_all")]) == []


def test_sample_has_no_pauses():
    sail = read_sail(SAMPLE)
    assert sail.pauses == []
    assert round(sail.duration_s) == 914  # no pauses: the whole recording
    assert json.loads(track_json(sail))["pauses"] == []


def test_track_json_lists_pauses():
    sail = read_sail(SAMPLE)
    t = sail.points[0].time
    sail.pauses = [(t + timedelta(seconds=300), t + timedelta(seconds=420))]
    assert json.loads(track_json(sail))["pauses"] == [[300, 420]]


def test_stats_after_cuts_skips_paused_time():
    # 1 point a second at 0..99 and 200..299, paused from 100 to 200
    pts = [[t, 38.97 + t * 1e-5, -76.48, 4.0, 0] for t in [*range(100), *range(200, 300)]]
    doc = {"points": pts, "pauses": [[99, 200]]}
    row = {"duration_s": 200, "distance_m": 1000}
    # Cutting 50..250 takes out 49 s before the pause (50..99) and 50 s after
    # it (200..250), not the 101 s pause, which was never counted.
    out = stats_after_cuts(row, doc, [[50, 250]])
    assert round(out["duration_s"]) == 200 - 99
    assert 0 < out["distance_m"] < 1000


def test_recalc_rewrites_numbers_and_keeps_weather(monkeypatch):
    from sailing import preview as preview_mod

    monkeypatch.setattr(preview_mod, "place_name", lambda *a, **k: "Annapolis")
    fit = SAMPLE.read_bytes()
    old_track = {"points": [], "weather": {"wind": {"avg_kn": 5}}, "wind_from": 4, "wind_from_source": "measured"}
    files = {("fit-files", "7.fit"): fit, ("tracks", "7.json"): json.dumps(old_track).encode()}
    updates, edit_updates = {}, {}

    class FakeStore:
        def list_edits(self):
            return [{"garmin_id": 7, "cuts": [[0, 60]]}]

        def list_sails(self, columns):
            return [{"garmin_id": 7, "name": "Annapolis Sailing", "fit_path": "7.fit", "track_path": "7.json", "duration_s": 999}]

        def download(self, bucket, path):
            return files.get((bucket, path))

        def upload(self, bucket, path, data, content_type):
            files[(bucket, path)] = data

        def sail_previews(self):
            return {}

        def update_sail(self, gid, fields):
            updates.setdefault(gid, {}).update(fields)

        def update_edit(self, gid, fields):
            edit_updates[gid] = fields

    assert recalc(FakeStore()) == 1
    from sailing.trackfile import unpack_track

    # The old .json track is read, and the session now points at the packed one.
    assert updates[7]["track_path"] == "7.trk"
    doc = unpack_track(files[("tracks", "7.trk")])
    assert doc["weather"] == {"wind": {"avg_kn": 5}} and doc["wind_from"] == 4
    assert doc["pauses"] == [] and len(doc["points"]) > 900
    assert round(updates[7]["duration_s"]) == 914
    assert 850 < edit_updates[7]["duration_s"] < 860  # 914 s minus the 60 s cut
    assert updates[7]["preview"]["wind_kn"] == 5 and updates[7]["preview"]["place"] == "Annapolis"

"""A session's max speed leaves out the stretches you cut."""

import json

from sailing.sync import cut_max_speeds, max_after_cuts

# 4 kn on the water, then a car ride at 60 kn from second 100.
DOC = {"start_time": "2026-10-14T20:00:00+00:00", "points": [[t, 38.97, -76.48, 60.0 if t >= 100 else 4.0, 0] for t in range(200)]}


class FakeStore:
    def __init__(self, edits):
        self.edits, self.saved = edits, {}

    def list_edits(self):
        return self.edits

    def list_sails(self, columns):
        return [{"garmin_id": i, "track_path": f"{i}.json"} for i in (1, 2, 3)]

    def download(self, bucket, path):
        return json.dumps(DOC).encode()

    def update_edit(self, gid, fields):
        self.saved[gid] = fields


def test_max_leaves_out_the_car_ride():
    assert max_after_cuts(DOC, []) == 60
    assert max_after_cuts(DOC, [[100, 199]]) == 4
    assert max_after_cuts(DOC, [[0, 199]]) is None


def test_sync_fills_in_only_what_is_missing():
    store = FakeStore([
        {"garmin_id": 1, "cuts": [[100, 199]], "max_speed_kn": None},
        {"garmin_id": 2, "cuts": [[100, 199]], "max_speed_kn": 4.2},
        {"garmin_id": 3, "cuts": [], "max_speed_kn": None},
    ])
    assert cut_max_speeds(store) == 1
    assert store.saved == {1: {"max_speed_kn": 4}}


def test_sync_waits_for_the_database_step():
    store = FakeStore([{"garmin_id": 1, "cuts": [[100, 199]]}])
    assert cut_max_speeds(store) == 0 and store.saved == {}

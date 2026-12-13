import json
from pathlib import Path

from sailing import read_sail
from sailing.speed import max_sustained_kn, smooth_speeds
from sailing.sync import fix_max_speed, track_json

SAMPLE = Path(__file__).parent / "data" / "sample_sail.fit"


def test_one_second_spike_does_not_count_as_max():
    times = list(range(20))
    knots = [3.0] * 20
    knots[10] = 9.0  # a GPS glitch
    smoothed = smooth_speeds(times, knots, 5)
    assert max(smoothed) < 4.5
    assert min(smoothed) >= 0


def test_max_on_sample_is_the_5s_best_not_garmins_peak():
    sail = read_sail(SAMPLE)
    best = max_sustained_kn(sail.points)
    assert 4.25 < best < 4.4  # Garmin's 1 s peak is 4.43
    assert best < sail.max_speed_kn


def test_fix_max_speed_updates_old_rows_only():
    sail = read_sail(SAMPLE)
    doc = json.loads(track_json(sail))
    calls = []

    class Store:
        def update_sail(self, garmin_id, fields):
            calls.append((garmin_id, fields))

    fix_max_speed(Store(), {"garmin_id": 1, "max_speed_kn": sail.max_speed_kn}, doc)
    assert calls and 4.25 < calls[0][1]["max_speed_kn"] < 4.4
    calls.clear()
    fix_max_speed(Store(), {"garmin_id": 1, "max_speed_kn": max_sustained_kn(sail.points)}, doc)
    assert not calls

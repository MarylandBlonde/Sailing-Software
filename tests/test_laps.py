"""Presses of the watch's lap button, used to mark races."""

from datetime import datetime, timedelta, timezone
from pathlib import Path

from sailing import read_sail
from sailing.fit_reader import lap_presses
from sailing.sync import track_doc
from sailing.trackfile import pack_track, unpack_track

SAMPLE = Path(__file__).parent / "data" / "sample_sail.fit"
T0 = datetime(2026, 10, 24, 14, 0, tzinfo=timezone.utc)


def at(s):
    return T0 + timedelta(seconds=s)


def lap(start, end, trigger):
    return {"start_time": at(start), "timestamp": at(end), "lap_trigger": trigger}


def test_press_is_where_the_next_lap_starts():
    # The record is stamped a second late; the next lap's start is the press.
    laps = [lap(0, 301, "manual"), lap(300, 901, "manual"), lap(900, 1200, "session_end")]
    assert lap_presses(laps) == [at(300), at(900)]


def test_auto_laps_and_saving_are_not_presses():
    laps = [lap(0, 300, "distance"), lap(300, 600, "manual"), lap(600, 900, "session_end")]
    assert lap_presses(laps) == [at(600)]


def test_last_lap_without_a_next_one_uses_its_own_time():
    assert lap_presses([lap(0, 300, "manual")]) == [at(300)]


def test_session_without_presses():
    sail = read_sail(SAMPLE)
    assert sail.laps == []
    assert track_doc(sail)["laps"] == []


def test_presses_are_saved_with_the_track():
    sail = read_sail(SAMPLE)
    sail.laps = [sail.points[0].time + timedelta(seconds=s) for s in (120, 600)]
    assert unpack_track(pack_track(track_doc(sail)))["laps"] == [120, 600]

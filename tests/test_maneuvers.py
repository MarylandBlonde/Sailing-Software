import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sailing import TrackPoint, read_sail
from sailing.maneuvers import angle_diff, classify, detect_maneuvers, estimate_wind_from

SAMPLE = Path(__file__).parent / "data" / "sample_sail.fit"
START = datetime(2026, 10, 23, 21, 0, tzinfo=timezone.utc)


def synthetic_track(legs, speed_kn=4.0):
    """Build a 1 Hz track from (heading, seconds) legs, turning 10 degrees a second between legs."""
    headings = []
    for heading, seconds in legs:
        if headings:
            prev = headings[-1]
            step = 10 if angle_diff(prev, heading) > 0 else -10
            while abs(angle_diff(headings[-1], heading)) > 10:
                headings.append((headings[-1] + step) % 360)
        headings += [heading] * seconds
    lat, lon, metres = 38.96, -76.47, speed_kn * 1852 / 3600
    points = []
    for i, h in enumerate(headings):
        points.append(TrackPoint(time=START + timedelta(seconds=i), lat=lat, lon=lon, speed_kn=speed_kn, heading_deg=h))
        lat += metres * math.cos(math.radians(h)) / 111_320
        lon += metres * math.sin(math.radians(h)) / (111_320 * math.cos(math.radians(lat)))
    return points


def test_angle_diff_wraps_round_north():
    assert angle_diff(350, 10) == 20
    assert angle_diff(10, 350) == -20
    assert angle_diff(90, 270) in (180, -180)


def test_classify_with_known_wind():
    # Wind from the north: turning from NE to NW through north is a tack...
    assert classify(45, -90, wind_from=0) == "tack"
    # ...turning from SE to SW through south is a gybe...
    assert classify(135, 90, wind_from=0) == "gybe"
    # ...bearing away from close-hauled to a reach on the same side is neither...
    assert classify(45, 60, wind_from=0) == "turn"
    # ...and a full circle passes through both.
    assert classify(45, 360, wind_from=0) == "spin"


def test_detects_tacks_upwind_in_a_north_wind():
    points = synthetic_track([(45, 60), (315, 60), (45, 60), (315, 60)])
    found = detect_maneuvers(points, wind_from=0)
    assert [m.kind for m in found] == ["tack", "tack", "tack"]
    assert [round(m.turn_deg) for m in found] == [-90, 90, -90]


def test_detects_gybes_downwind_in_a_north_wind():
    points = synthetic_track([(150, 60), (210, 60), (150, 60)])
    assert [m.kind for m in detect_maneuvers(points, wind_from=0)] == ["gybe", "gybe"]


def test_straight_line_has_no_maneuvers():
    assert detect_maneuvers(synthetic_track([(90, 200)]), wind_from=0) == []


def test_wind_guess_from_a_beat_and_run_back():
    # Zigzag upwind, then run back home: the boat never points within 45 degrees of north.
    points = synthetic_track([(45, 60), (315, 60)] * 3 + [(160, 120), (200, 120)])
    wind = estimate_wind_from(points)
    assert abs(angle_diff(wind, 0)) <= 15


def test_finds_the_big_turns_in_the_sample_sail():
    sail = read_sail(SAMPLE)
    found = detect_maneuvers(sail.points)
    assert 4 <= len(found) <= 8
    for m in found:
        assert abs(m.turn_deg) >= 40  # slow tacks/gybes swing at least 20 degrees past the wind
        assert m.kind in ("tack", "gybe", "turn", "spin")
    # The turn back west just before 21:54 swings through north.
    big = max(found, key=lambda m: abs(m.turn_deg))
    assert big.time.strftime("%H:%M") == "21:53" and big.turn_deg < -120


def test_sample_sail_with_measured_wind():
    # NOAA Annapolis station 8575512 measured wind from about 4 degrees (north),
    # 3 to 4 knots, during this sail on 2026-10-23.
    sail = read_sail(SAMPLE)
    kinds = [m.kind for m in detect_maneuvers(sail.points, wind_from=4)]
    assert kinds == ["turn", "turn", "turn", "tack", "tack", "gybe"]


def test_mark_sits_on_the_bend():
    # 60 s straight, then a 90 degree turn taking 9 s: the bend is around second 64.
    points = synthetic_track([(45, 60), (315, 60)])
    (m,) = detect_maneuvers(points, wind_from=0)
    assert 61 <= m.index <= 67


def test_light_air_tack_where_the_boat_nearly_stops():
    # Sailing at 3.5 kn, slows to 0.5 kn while turning from 120 to 0 degrees,
    # then picks up speed again. The bend is around second 64.
    from sailing.fit_reader import _fill_headings

    headings = [120] * 60 + [(120 - 12 * k) % 360 for k in range(1, 11)] + [0] * 60
    speeds = [3.5] * 60 + [2.8, 2.1, 1.4, 0.7, 0.5, 0.5, 0.5, 0.5, 2, 2] + [min(3.5, 1 + 0.25 * i) for i in range(60)]
    lat, lon, points = 38.96, -76.47, []
    for i, (h, kn) in enumerate(zip(headings, speeds)):
        points.append(TrackPoint(time=START + timedelta(seconds=i), lat=lat, lon=lon, speed_kn=kn))
        metres = kn * 1852 / 3600
        lat += metres * math.cos(math.radians(h)) / 111_320
        lon += metres * math.sin(math.radians(h)) / (111_320 * math.cos(math.radians(lat)))
    _fill_headings(points)
    (m,) = detect_maneuvers(points, wind_from=60)
    assert m.kind == "tack"
    assert 61 <= m.index <= 67
    assert m.min_speed_kn == 0.5


def test_slow_rounded_gybes():
    # Wind from the north. Heading 120, then a slow 2 degrees/second turn
    # through dead downwind (180) to 240, then back the same way. Each turn
    # takes a minute, too gentle for the quick-turn check, but both are gybes.
    from sailing.fit_reader import _fill_headings

    headings = [120] * 60 + [120 + 2 * k for k in range(1, 61)] + [240] * 60 + [240 - 2 * k for k in range(1, 61)] + [120] * 60
    lat, lon, points = 38.96, -76.47, []
    for i, h in enumerate(headings):
        points.append(TrackPoint(time=START + timedelta(seconds=i), lat=lat, lon=lon, speed_kn=3.0))
        metres = 3.0 * 1852 / 3600
        lat += metres * math.cos(math.radians(h)) / 111_320
        lon += metres * math.sin(math.radians(h)) / (111_320 * math.cos(math.radians(lat)))
    _fill_headings(points)
    found = detect_maneuvers(points, wind_from=0)
    assert [m.kind for m in found] == ["gybe", "gybe"]
    # Marked where the heading passes 180: seconds 90 and 210 (heading looks 3 s ahead).
    assert 85 <= found[0].index <= 92 and 205 <= found[1].index <= 212


def test_follows_a_wind_shift_during_the_sail():
    # Two identical swings from 150 to 210 degrees, ten minutes apart. The wind
    # is from the north for the first and has backed to 300 for the second.
    # With the north wind both swing through dead downwind (180): two gybes.
    # With the readings, the second swing is a turn (dead downwind is now 120).
    legs = [(150, 60), (210, 60)] + [(150, 600)] + [(210, 60)]
    points = synthetic_track(legs)
    samples = [[0, 5, 0, None], [360, 5, 0, None], [720, 5, 300, None], [1080, 5, 300, None]]
    assert [m.kind for m in detect_maneuvers(points, wind_from=0)] == ["gybe", "gybe", "gybe"]
    kinds = [m.kind for m in detect_maneuvers(points, wind_from=0, wind_samples=samples)]
    assert kinds == ["gybe", "gybe", "turn"]

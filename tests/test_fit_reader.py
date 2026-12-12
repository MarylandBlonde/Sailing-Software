from pathlib import Path

from sailing import read_sail
from sailing.fit_reader import bearing_deg

SAMPLE = Path(__file__).parent / "data" / "sample_sail.fit"


def test_reads_sample_sail():
    sail = read_sail(SAMPLE)
    assert sail.activity_name == "Sailing"
    assert 900 <= len(sail.points) <= 916  # 1 point per second, ~15 minutes
    assert round(sail.distance_m) == 1221
    assert 2.5 < sail.avg_speed_kn < 2.7
    assert 4.3 < sail.max_speed_kn < 4.5


def test_points_are_real_coordinates_in_order():
    sail = read_sail(SAMPLE)
    for p in sail.points:
        assert -90 <= p.lat <= 90 and -180 <= p.lon <= 180
    times = [p.time for p in sail.points]
    assert times == sorted(times)
    south, west, north, east = sail.bounds
    assert north - south < 0.01 and east - west < 0.02  # a small area


def test_headings_present_when_moving():
    sail = read_sail(SAMPLE)
    moving = [p for p in sail.points if p.speed_kn and p.speed_kn > 1.5]
    with_heading = [p for p in moving if p.heading_deg is not None]
    assert len(with_heading) > 0.9 * len(moving)
    assert all(0 <= p.heading_deg < 360 for p in with_heading)


def test_bearing_compass_directions():
    assert round(bearing_deg(0, 0, 1, 0)) == 0
    assert round(bearing_deg(0, 0, 0, 1)) == 90
    assert round(bearing_deg(0, 0, -1, 0)) == 180
    assert round(bearing_deg(0, 0, 0, -1)) == 270

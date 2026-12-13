import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).parent.parent
spec = importlib.util.spec_from_file_location("preview_map", ROOT / "scripts" / "preview_map.py")
preview_map = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview_map)


def test_page_has_speed_timeline_for_whole_sail():
    html = preview_map.build_html(ROOT / "tests" / "data" / "sample_sail.fit")
    assert 'id="tl-canvas"' in html
    pts = json.loads(re.search(r"const pts = (\[.*?\]\]);", html).group(1))
    assert len(pts) > 900
    times = [p[3] for p in pts]
    assert times[0] == 0 and times == sorted(times)
    assert 890 < times[-1] < 930  # about 15 minutes, start to finish
    assert all(p[2] >= 0 for p in pts)


def test_points_carry_heading_for_the_boat_icon():
    html = preview_map.build_html(ROOT / "tests" / "data" / "sample_sail.fit")
    pts = json.loads(re.search(r"const pts = (\[.*?\]\]);", html).group(1))
    headings = [p[4] for p in pts if p[4] is not None]
    assert len(headings) > len(pts) / 2
    assert all(0 <= h <= 360 for h in headings)

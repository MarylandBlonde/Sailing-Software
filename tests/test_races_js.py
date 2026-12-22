"""Pairs lap presses into races: runs web/edits.js in Node."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

EDITS_JS = Path(__file__).parent.parent / "web" / "edits.js"
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="needs Node")


def js(expression: str):
    code = f"import * as E from {json.dumps(EDITS_JS.as_uri())}; console.log(JSON.stringify({expression}));"
    out = subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def test_presses_pair_up_as_start_and_finish():
    assert js("E.racesFrom([10, 20, 30, 40, 50])") == [[10, 20], [30, 40], [50, None]]
    assert js("E.racesFrom(undefined)") == []


def test_cutting_out_a_press_keeps_the_other_pairs():
    t = js("E.cutTrack({points: [], laps: [10, 20, 30, 40, 50]}, [[18, 22]])")
    assert t["races"] == [[30, 40], [50, None]]


def test_corrected_presses_beat_the_watch():
    t = js("E.cutTrack({points: [], laps: [10, 30, 40]}, [], [10, 20, 30, 40])")
    assert t["races"] == [[10, 20], [30, 40]] and t["racesByHand"] is True
    t = js("E.cutTrack({points: [], laps: [10, 20]}, [], [])")  # all removed by hand
    assert t["races"] == [] and t["racesByHand"] is True
    assert js("E.cutTrack({points: [], laps: [10, 20]}, [])")["racesByHand"] is False


def test_sessions_shown_together_pair_up_separately():
    # A press missing in the first session must not shift the second one.
    presses = "E.pressesOf([{laps: null}, {laps: [5, 9]}], [{laps: [1]}, {laps: [5]}])"
    assert js(f"E.pairPresses({presses}, 2)") == [{"i": 0, "from": 1, "to": None}, {"i": 1, "from": 5, "to": 9}]


def test_fixing_a_regatta_starts_from_the_races_the_app_found():
    races_js = (EDITS_JS.parent / "races.js").as_uri()
    code = f"""globalThis.document = {{ addEventListener() {{}} }};
      const {{ pressesToFix }} = await import({json.dumps(races_js)});
      const found = [{{ races: [{{ from: 5.4, to: 9 }}] }}, {{ races: [{{ from: 1, to: 2 }}] }}, {{ races: [{{ from: 1, to: 2 }}] }}];
      console.log(JSON.stringify(pressesToFix({{ sails: [{{ laps: null }}, {{ laps: null }}, {{ laps: [] }}], tracks: [{{ laps: [] }}, {{ laps: [7] }}, {{}}], found }})));"""
    out = subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, check=True)
    # Session 0 has no presses: the found race. Session 1 has one. In session 2 you removed them all.
    assert json.loads(out.stdout) == [{"i": 0, "t": 5}, {"i": 0, "t": 9}, {"i": 1, "t": 7}]

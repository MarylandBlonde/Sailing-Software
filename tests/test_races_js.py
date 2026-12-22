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

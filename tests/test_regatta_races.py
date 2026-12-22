"""Runs web/regatta-races.js in Node (the app has no JavaScript test setup of its own)."""

import json
import math
import shutil
import subprocess
from pathlib import Path

import pytest

RACES_JS = Path(__file__).parent.parent / "web" / "regatta-races.js"
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="needs Node")


def js(expression: str, **data):
    code = (
        f"import * as R from {json.dumps(RACES_JS.as_uri())};"
        f"const d = JSON.parse(await new Response(process.stdin).text());"
        f"console.log(JSON.stringify({expression}));"
    )
    out = subprocess.run(
        ["node", "--input-type=module", "-e", code.replace("new Response(process.stdin).text()",
         "(async()=>{let s='';for await(const c of process.stdin)s+=c;return s})()")],
        input=json.dumps(data), capture_output=True, text=True, check=True,
    )
    return json.loads(out.stdout)


def sailed(moves):
    """A track from [(seconds, metres upwind a second), ...], wind from the north,
    zigzagging across the wind while going up or down."""
    t, lat, x, points = 0, 39.0, 0.0, []
    for seconds, vmg in moves:
        for _ in range(seconds):
            points.append([t, lat, -76.4 + x / 86500, 2.5, 0])
            t += 1
            lat += vmg / 111320
            x += 1.2 if t // 40 % 2 else -1.2
    return {"points": points, "wind_from": 0, "weather": None}


MILL = [(40, 0.7), (40, -0.7)] * 4  # to and fro near the line for 320 s
RACE = [(240, 1.0), (180, -1.2), (240, 1.0), (180, -1.2)]  # 840 s


def test_finds_two_races_between_the_waiting():
    races = js("R.findRaces(d.track)", track=sailed([(200, -1.5)] + MILL + RACE + MILL + RACE + MILL + [(500, 0.9)]))
    assert len(races) == 2
    for race, start in zip(races, (520, 1680)):
        assert abs(race["from"] - start) <= 60
        assert abs(race["to"] - (start + 840)) <= 60


def beat(wind, waits=60):
    """A race whose first beat is a long starboard tack, then a port tack, both
    45 degrees off `wind`, after reaching to and fro along the line."""
    t, lat, lon, points = 0, 39.0, -76.4, []
    legs = [(wind + 90, 30), (wind - 90, 30)] * (waits // 10) + [(wind + 45, 90), (wind - 45, 150), (wind + 180, 160), (wind + 45, 120), (wind - 45, 120), (wind + 180, 160)]
    start = 60 * (waits // 10)
    for heading, seconds in legs:
        for _ in range(seconds):
            points.append([t, lat, lon, 4.5, 0])
            t += 1
            lat += 2.3 * math.cos(math.radians(heading)) / 111320
            lon += 2.3 * math.sin(math.radians(heading)) / (111320 * math.cos(math.radians(39)))
    return {"points": points, "weather": None}, start


@pytest.mark.parametrize("station_is_off", [-35, -20, 0, 20, 35])
def test_start_is_before_the_first_tack_when_the_station_wind_is_off(station_is_off):
    track, start = beat(60)
    races = js("R.findRaces(d.track)", track={**track, "wind_from": 60 + station_is_off})
    assert len(races) == 1 and abs(races[0]["from"] - start) <= 12


def test_a_practice_beat_before_the_start_is_not_the_race():
    # Up the course a little, back down to below the line, a stop there with
    # some seconds missing from the track, and then a race with a capsize.
    wind, t, lat, lon, points = 60, 0, 39.0, -76.4, []
    legs = [(wind + 90, 60, 2.3), (wind + 45, 35, 2.3), (wind + 180, 35, 2.3), (wind, 25, 0.1)]
    start = sum(s for _, s, _ in legs)
    legs += [(wind - 45, 110, 2.3), (wind + 90, 390, 0.3), (wind + 45, 200, 2.3), (wind + 180, 300, 2.3)]
    for heading, seconds, speed in legs:
        for _ in range(seconds):
            if not start < t < start + 14:
                points.append([t, lat, lon, speed * 1.944, 0])
            t += 1
            lat += speed * math.cos(math.radians(heading)) / 111320
            lon += speed * math.sin(math.radians(heading)) / (111320 * math.cos(math.radians(39)))
    for station in (40, 60, 70, 80, 85):
        races = js("R.findRaces(d.track)", track={"points": points, "weather": None, "wind_from": station})
        assert len(races) == 1 and abs(races[0]["from"] - start) <= 12


def real_session(name, wind):
    """Part of a real regatta, moved to another place: rows of [seconds, metres
    east, metres north]. The sailor pointed out the times in the tests below."""
    rows = json.loads((Path(__file__).parent / "data" / f"{name}.json").read_text())
    east = 111320 * math.cos(math.radians(39))
    points = [[t, 39 + y / 111320, -76.4 + x / east, 0, 0] for t, x, y in rows]
    return {"points": points, "weather": {"wind": {"samples": [[t, 10, deg] for t, deg in wind]}}}


def test_a_real_start_after_a_practice_beat():
    wind = [(-118, 90), (242, 90), (602, 77), (962, 95), (1322, 79), (1682, 89), (2042, 86), (2402, 95)]
    first, second = js("R.findRaces(d.track)", track=real_session("races_given_up", wind))
    assert abs(first["from"] - 505) <= 5   # pointed out: speeding up from a stop at the line
    assert abs(first["to"] - 1481) <= 8    # back at the height of the start
    # The second was given up on the first beat: it starts on the same line and
    # ends at the capsize.
    assert second["gaveUp"] and abs(second["from"] - 1720) <= 15 and abs(second["to"] - 1850) <= 20


def test_a_real_finish_before_turning_back_to_the_line():
    wind = [(-18, 110), (342, 108), (702, 92), (1062, 111), (1422, 120), (1782, 125)]
    race = js("R.findRaces(d.track)", track=real_session("race_then_next_start", wind))[0]
    # The sailor drew the start line on the track: it is crossed at 412 and 1496,
    # and pointed out 1496 as the finish.
    assert abs(race["from"] - 412) <= 6
    assert abs(race["to"] - 1496) <= 5


def test_a_race_you_may_have_given_up_only_fills_in_for_a_missing_one():
    found = [w(100, 900), {**w(1000, 1100), "gaveUp": True}]
    afternoon = {"id": 8, "races": [w(50, 700), w(900, 1500), {**w(1600, 1700), "gaveUp": True}]}
    assert match([{"id": 7, "races": found}, afternoon]) == [("1A", "7", 100), ("2A", "7", 1000), ("3B", "8", 50), ("4B", "8", 900)]
    # Nothing is missing, or TechScore has nothing to say.
    assert match([{"id": 7, "races": found}], {"races": ["1A"], "finishes": {}}) == [("1A", "7", 100)]
    assert match([{"id": 7, "races": found}], None) == [(None, "7", 100)]


def ridden(last_ride, wind):
    """Riding to and fro along a line 30 degrees off square to the wind, then a race.
    last_ride: the moves from the end of the riding to the first beat."""
    t, lat, lon, points = 0, 39.0, -76.4, []
    moves = [(120, 35, 2.2), (300, 35, 2.2)] * 3 + last_ride
    start = sum(s for _, s, _ in moves)
    for heading, seconds, speed in moves + [(45, 130, 2.3), (-45, 130, 2.3), (180, 190, 2.3), (45, 120, 2.3), (-45, 120, 2.3), (180, 220, 2.3), (120, 60, 1.0)]:
        for _ in range(seconds):
            points.append([t, lat, lon, speed * 1.944, 0])
            t += 1
            lat += speed * math.cos(math.radians(heading + wind)) / 111320
            lon += speed * math.sin(math.radians(heading + wind)) / (111320 * math.cos(math.radians(39)))
    return {"points": points, "weather": None, "wind_from": wind}, start


@pytest.mark.parametrize("wind", [0, 90, 135, 180, 300])
@pytest.mark.parametrize("last_ride", [
    [(120, 17, 2.2), (0, 10, 0.2)],                # slows down, then goes
    [(120, 17, 2.2)],                              # keeps its speed
])
def test_a_race_starts_on_crossing_the_line_that_was_ridden(last_ride, wind):
    track, start = ridden(last_ride, wind)
    (race,) = js("R.findRaces(d.track)", track=track)
    assert abs(race["from"] - start) <= 10


def test_a_race_ends_on_crossing_the_line_not_where_the_run_ends():
    # The start is at 320 s. The last run is back at that height after 220 s,
    # and goes on for another 40.
    (race,) = js("R.findRaces(d.track)", track=sailed(MILL + [(240, 1.0), (180, -1.2), (240, 1.0), (260, -1.2)] + MILL))
    assert abs(race["to"] - 1200) <= 15


def test_reaching_about_after_the_finish_is_not_the_race():
    # Down the last run, then to and fro near the line, drifting further down.
    track = sailed(MILL + RACE + [(30, 0.1), (40, -1.0), (30, 0.1), (40, -1.0), (30, 0)] + MILL)
    (race,) = js("R.findRaces(d.track)", track=track)
    assert abs(race["to"] - 1160) <= 20


def test_no_races_in_milling_about_without_wind_or_points():
    assert js("R.findRaces(d.track)", track=sailed(MILL * 3)) == []
    assert js("R.findRaces(d.track)", track={**sailed(RACE), "wind_from": None}) == []
    assert js("R.findRaces(d.track)", track={"points": []}) == []


def test_lap_presses_beat_the_guess():
    track = sailed(MILL + RACE + MILL + RACE)  # races at 320-1160 and 1480-2320
    find = lambda pairs: [(r["from"], r["to"]) for r in js("R.findRaces(d.track)", track={**track, "races": pairs})]
    assert find([[300, 1170], [1470, 2310]]) == [(300, 1170), (1470, 2310)]
    # The last finish press was forgotten: the track shows about where it ended.
    (_, last) = find([[300, 1170], [1470, None]])
    assert last[0] == 1470 and abs(last[1] - 2320) <= 60
    # The first start press was forgotten, so the pairs are the waits: keep the
    # guesses, with the ends moved to the presses.
    first, second = find([[1170, 1470], [2310, None]])
    assert abs(first[0] - 320) <= 60 and first[1] == 1170 and second == (1470, 2310)
    # Pressed in a session where no race can be seen.
    assert [(r["from"], r["to"]) for r in js("R.findRaces(d.track)", track={**sailed(MILL * 3), "races": [[50, 400]]})] == [(50, 400)]


RESULTS = {"races": ["1A", "2A", "3B", "4B"], "finishes": {"A": {"1": "DNF"}, "B": {"3": "11"}}}
w = lambda a, b: {"from": a, "to": b}


def match(sessions, results=RESULTS, by_hand=None):
    found = js("R.matchRaces(d.s, d.r, d.h)", s=sessions, r=results, h=by_hand)
    return [(m["race"], m["id"], m["from"]) for m in found]


def test_each_turn_on_the_water_goes_with_its_session():
    # Only one race found in the morning: the afternoon's are still 3B and 4B.
    got = match([{"id": 7, "races": [w(100, 900)]}, {"id": 8, "races": [w(50, 700), w(900, 1500)]}])
    assert got == [("1A", "7", 100), ("3B", "8", 50), ("4B", "8", 900), ("2A", None, None)]


def test_extra_races_have_no_name_and_no_results_is_fine():
    sessions = [{"id": 7, "races": [w(1, 9), w(20, 30)]}]
    assert match(sessions, {"races": ["1B"], "finishes": {}}) == [("1B", "7", 1), (None, "7", 20)]
    assert match(sessions, None) == [(None, "7", 1), (None, "7", 20)]


def test_what_you_set_by_hand_wins():
    sessions = [{"id": 7, "races": [w(100, 900)]}, {"id": 8, "races": [w(50, 700), w(900, 1500)]}]
    got = match(sessions, by_hand={"2A": {"id": 7, "from": 110, "to": 890}})
    assert got == [("2A", "7", 110), ("3B", "8", 50), ("4B", "8", 900), ("1A", None, None)]


def test_races_you_did_not_sail_are_left_out():
    # TechScore lists 1B by mistake; you sailed 3B and 4B, both set by hand.
    results = {"races": ["1B"], "finishes": {}}
    by_hand = {"1B": None, "3B": {"id": 7, "from": 100, "to": 900}, "4B": {"id": 7, "from": 1000, "to": 1900}}
    sessions = [{"id": 7, "races": [{"from": 100, "to": 900}, {"from": 1000, "to": 1900}]}]
    got = js("R.matchRaces(d.s, d.r, d.h).map((r) => r.race)", s=sessions, r=results, h=by_hand)
    assert got == ["3B", "4B"]


def test_joined_tracks_keep_everything_in_step():
    a = {"points": [[10, 1, 1, 2, 0], [100, 1, 1, 2, 0]], "pauses": [[20, 30]], "maneuvers": [{"t": 50}],
         "weather": {"wind": {"avg_kn": 10, "from_deg": 350, "gust_kn": 12, "samples": [[0, 10, 350]]}}}
    b = {"points": [[0, 1, 1, 2, 0], [40, 1, 1, 2, 0]], "pauses": [[5, 6]], "maneuvers": [{"t": 7}],
         "weather": {"wind": {"avg_kn": 14, "from_deg": 10, "gust_kn": 20, "samples": [[0, 14, 10]]}}}
    j = js("R.joinTracks([d.a, d.b])", a=a, b=b)
    assert j["offsets"] == [0, 160]
    t = j["track"]
    assert [p[0] for p in t["points"]] == [10, 100, 160, 200]
    assert t["pauses"] == [[20, 30], [165, 166]] and [m["t"] for m in t["maneuvers"]] == [50, 167]
    wind = t["weather"]["wind"]
    assert (wind["avg_kn"], wind["from_deg"], wind["from_text"], wind["gust_kn"]) == (12, 0, "N", 20)
    assert wind["samples"] == [[0, 10, 350], [160, 14, 10]]


def test_results_only_count_for_the_link_they_came_from():
    r = {"results": {"place": 3, "path": "/f26/john-quinn/"}, "techscore_url": "https://scores.collegesailing.org/f26/john-quinn"}
    assert js("R.resultsOf(d.r)?.place", r=r) == 3
    assert js("R.resultsOf(d.r)", r={**r, "techscore_url": "https://scores.collegesailing.org/f26/mccurdy/"}) is None


def test_ordinals():
    assert js("d.v.map(R.ordinal)", v=["1", "2", "3", "4", "11", "12", "13", "21", "DNF"]) == [
        "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "DNF"]


def test_corrected_presses_are_not_doubted():
    track = sailed(MILL + RACE + MILL + RACE)
    pairs = [[320, 1160]]  # you say there was one race, whatever the track looks like
    assert js("R.findRaces(d.track)", track={**track, "races": pairs, "racesByHand": True}) == [{"from": 320, "to": 1160}]
    assert js("R.findRaces(d.track)", track={**track, "races": [], "racesByHand": True}) == []
    assert len(js("R.findRaces(d.track)", track={**track, "races": pairs, "racesByHand": False})) == 2

"""Find tacks and gybes in a sail.

How it works, in plain terms:

1. Take the heading the FIT reader worked out from the GPS track, and ignore
   seconds where the boat is so slow that heading is just GPS wobble.
2. Look for moments where the heading 10 seconds later is very different
   (60 degrees or more) from the heading 10 seconds earlier. Each of those is a
   "maneuver". We add up the heading change second by second, so we know which
   way the boat turned and by how much, even for turns past 180 degrees.
   Slow, rounded tacks and gybes (a minute-long swing through dead downwind,
   say) are too gentle for that check, so we also watch for the heading
   settling on one side of the wind and then on the other side.
3. Decide what kind of maneuver it was, using the wind direction:
   - tack: the bow turned through the wind (the boat passed head to wind)
   - gybe: the stern turned through the wind (passed dead downwind)
   - turn: neither, for example bearing away round a mark
   - spin: both, which means a full circle such as a penalty turn

The wind direction should ideally come from weather data for the day. Until
then, `estimate_wind_from` makes a rough guess from the zigzags in the track.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime

from .fit_reader import EARTH_RADIUS_M, TrackPoint

# Tuning knobs. These were chosen on a small dinghy sailing at 2 to 4 knots.
MIN_SPEED_KN = 0.8  # slower than this, the heading is too noisy to trust
COMPARE_S = 10  # compare heading this many seconds before and after
MIN_TURN_DEG = 60  # smallest heading change counted as a maneuver
MERGE_S = 20  # turns closer together than this are one maneuver
MAX_GAP_S = 3  # a longer gap in the data breaks the track
MAX_SLOW_S = 15  # a longer slow patch (no usable heading) breaks the track
CROSS_MARGIN_DEG = 20  # a slow tack/gybe must settle this far either side of the wind
WIND_WINDOW_S = 9 * 60  # wind readings this close to a moment are blended for it
MAX_CROSS_S = 90  # ...and get from one side to the other within this time
STOPPED_KN = 0.3  # slower than this the boat has stopped, not just slowed in a tack
MAX_STOPPED_S = 3  # stopping for longer than this breaks the track


@dataclass
class Maneuver:
    kind: str  # "tack", "gybe", "turn" or "spin"
    time: datetime
    index: int  # position in sail.points
    lat: float
    lon: float
    heading_before: float
    heading_after: float
    turn_deg: float  # positive = turned clockwise (to starboard), negative = to port
    speed_before_kn: float
    min_speed_kn: float
    speed_after_kn: float

    @property
    def speed_loss_kn(self) -> float:
        return self.speed_before_kn - self.min_speed_kn


def angle_diff(a: float, b: float) -> float:
    """Signed smallest change to go from heading a to heading b (-180..180)."""
    return (b - a + 180) % 360 - 180


def circular_mean(angles: list[float], weights: list[float] | None = None) -> float | None:
    if not angles:
        return None
    weights = weights or [1.0] * len(angles)
    x = sum(w * math.sin(math.radians(a)) for a, w in zip(angles, weights))
    y = sum(w * math.cos(math.radians(a)) for a, w in zip(angles, weights))
    if abs(x) < 1e-9 and abs(y) < 1e-9:
        return None
    return math.degrees(math.atan2(x, y)) % 360


def usable_headings(points: list[TrackPoint]) -> list[float | None]:
    """The reader's heading for each point, or None where the boat is too slow to trust it."""
    return [p.heading_deg if (p.speed_kn or 0) >= MIN_SPEED_KN else None for p in points]


def _runs(points: list[TrackPoint], headings: list[float | None]) -> list[list[int]]:
    """Split the track into stretches of continuous, moving data.

    A run holds the points that have a heading. A short slow patch (the boat
    nearly stops in a light-air tack) does not split a run, so the turn on
    either side of it still counts as one maneuver.
    """
    runs, current, stopped = [], [], 0
    for i, h in enumerate(headings):
        if i and (points[i].time - points[i - 1].time).total_seconds() > MAX_GAP_S:
            if len(current) > 1:
                runs.append(current)
            current, stopped = [], 0
        if h is None:
            stopped += (points[i].speed_kn or 0) < STOPPED_KN
            continue
        too_slow = current and (points[i].time - points[current[-1]].time).total_seconds() > MAX_SLOW_S
        if too_slow or stopped > MAX_STOPPED_S:
            if len(current) > 1:
                runs.append(current)
            current = []
        current.append(i)
        stopped = 0
    if len(current) > 1:
        runs.append(current)
    return runs


def _arc_contains(start: float, turn: float, direction: float) -> bool:
    """Does turning `turn` degrees from heading `start` sweep past `direction`?"""
    offset = angle_diff(start, direction) % 360 if turn >= 0 else (-angle_diff(start, direction)) % 360
    return 0 < offset < abs(turn)


def classify(heading_before: float, turn_deg: float, wind_from: float) -> str:
    through_wind = _arc_contains(heading_before, turn_deg, wind_from)
    through_downwind = _arc_contains(heading_before, turn_deg, (wind_from + 180) % 360)
    if through_wind and through_downwind:
        return "spin"
    if through_wind:
        return "tack"
    if through_downwind:
        return "gybe"
    return "turn"


def estimate_wind_from(points: list[TrackPoint], headings: list[float | None] | None = None) -> float | None:
    """Guess the wind direction (where it blows from) from the track alone.

    Sailors zigzag symmetrically either side of the wind: upwind they tack
    between two headings either side of it, downwind they gybe either side of
    dead downwind. So we look for the compass line that the boat's headings are
    most evenly mirrored around. Then, because a boat cannot point straight
    into the wind, the end of that line the boat pointed at least is where the
    wind came from.

    This is only a guess. A sail with no clear zigzag can fool it, so real
    weather data, or a wind direction you remember, is better.
    """
    headings = headings if headings is not None else usable_headings(points)
    hs = [h for h in headings if h is not None]
    if len(hs) < 60:
        return None
    # A smoothed count of how much time was spent on each whole-degree heading.
    hist = [0.0] * 360
    for h in hs:
        for d in range(-15, 16):
            hist[round(h + d) % 360] += math.exp(-((d / 6) ** 2))
    total = sum(hist)

    def mirror_score(axis: int) -> float:
        return sum(min(hist[h], hist[(2 * axis - h) % 360]) for h in range(360)) / total

    axis = max(range(180), key=mirror_score)

    def time_pointing_at(direction: float) -> int:
        return sum(1 for h in hs if abs(angle_diff(direction, h)) < 30)

    if time_pointing_at(axis) <= time_pointing_at(axis + 180):
        return float(axis)
    return float((axis + 180) % 360)


def _apex(points: list[TrackPoint], idx: list[int]) -> int:
    """The point of the turn itself: the one furthest out from the straight line
    joining where the turn started and where it ended.

    We use positions rather than headings here, because the heading is worked
    out from a few seconds ahead and so changes a little before the boat turns.
    """
    start, end = points[idx[0]], points[idx[-1]]
    lat0 = math.radians(start.lat)

    def xy(p: TrackPoint) -> tuple[float, float]:  # metres east and north of start
        return (
            math.radians(p.lon - start.lon) * EARTH_RADIUS_M * math.cos(lat0),
            math.radians(p.lat - start.lat) * EARTH_RADIUS_M,
        )

    ex, ey = xy(end)
    chord = math.hypot(ex, ey)

    def offset(i: int) -> float:
        x, y = xy(points[i])
        if chord < 5:  # came back to where it started: furthest from there
            return math.hypot(x - ex / 2, y - ey / 2)
        return abs(x * ey - y * ex) / chord

    return max(idx, key=offset)


def _crossings(points, headings, run, axis_at):
    """Slow tacks or gybes: places where the heading swings from one side of
    `axis` (straight into the wind, or dead downwind) to the other.

    The boat must settle at least CROSS_MARGIN_DEG on each side, so wobbling
    around dead downwind doesn't count, and the swing must stay on that half
    of the compass and take no longer than MAX_CROSS_S.
    `axis_at(i)` gives the axis direction at point i, since the wind shifts.
    Yields (start, end) positions in `run` and the point index where it crossed.
    """
    side, last = 0, None  # side settled on (-1/+1) and where it was last seen
    for j, i in enumerate(run):
        off = angle_diff(axis_at(i), headings[i])
        if abs(off) >= 90:  # on the other half of the compass: start over
            side, last = 0, None
            continue
        now = 1 if off >= CROSS_MARGIN_DEG else -1 if off <= -CROSS_MARGIN_DEG else 0
        if now == 0:
            continue
        if side == -now and (points[i].time - points[run[last]].time).total_seconds() <= MAX_CROSS_S:
            # The point between where the heading passed straight through the axis.
            cross = min(range(last, j + 1), key=lambda k: abs(angle_diff(axis_at(run[k]), headings[run[k]])))
            yield last, j, run[cross]
        side, last = now, j


def wind_lookup(points: list[TrackPoint], wind_from: float | None, wind_samples: list | None):
    """A function giving the wind direction at point i.

    wind_samples are station readings as [seconds from sail start, knots,
    from degrees, ...] (every 6 minutes for NOAA). Each point uses a
    distance-weighted average of the readings within WIND_WINDOW_S of it, so
    the direction follows shifts during the sail. Points with no reading
    nearby use `wind_from`, the average for the whole sail.
    """
    samples = [(s[0], s[2]) for s in (wind_samples or []) if s[2] is not None]
    if not samples or not points:
        return lambda i: wind_from
    t0 = points[0].time
    cache: dict[int, float | None] = {}

    def at(i: int) -> float | None:
        if i not in cache:
            t = (points[i].time - t0).total_seconds()
            near = [(deg, 1 - abs(t - st) / WIND_WINDOW_S) for st, deg in samples if abs(t - st) < WIND_WINDOW_S]
            mean = circular_mean([d for d, _ in near], [w for _, w in near]) if near else None
            cache[i] = mean if mean is not None else wind_from
        return cache[i]

    return at


def detect_maneuvers(
    points: list[TrackPoint], wind_from: float | None = None, wind_samples: list | None = None
) -> list[Maneuver]:
    """Find the tacks, gybes and other big turns in a sail.

    wind_from: compass direction the wind blew from, on average. If not given,
    it is estimated from the track with `estimate_wind_from`.
    wind_samples: optional readings through the sail ([seconds from start,
    knots, from degrees, ...]), so wind shifts during the sail are followed.
    """
    headings = usable_headings(points)
    if wind_from is None:
        wind_from = estimate_wind_from(points, headings)
    wind_at = wind_lookup(points, wind_from, wind_samples)
    maneuvers: list[Maneuver] = []

    for run in _runs(points, headings):
        spans: list[tuple[int, int]] = []  # (first, last) point of each turn found
        times = [points[i].time for i in run]
        # Unwrapped heading: keeps counting past 360 so turns add up correctly.
        unwrapped = [headings[run[0]]]
        for a, b in zip(run, run[1:]):
            unwrapped.append(unwrapped[-1] + angle_diff(headings[a], headings[b]))

        def at(t: datetime, direction: int) -> int | None:
            """Index within the run about COMPARE_S seconds before (-1) or after (+1) t."""
            target = COMPARE_S * direction
            best = None
            for j, tj in enumerate(times):
                dt = (tj - t).total_seconds()
                if direction < 0 and -COMPARE_S - MAX_SLOW_S <= dt <= target + 2:
                    best = j if best is None or abs(dt - target) < abs((times[best] - t).total_seconds() - target) else best
                if direction > 0 and target - 2 <= dt <= COMPARE_S + MAX_SLOW_S:
                    best = j if best is None or abs(dt - target) < abs((times[best] - t).total_seconds() - target) else best
            return best

        candidates = []  # (position in run, before, after, turn)
        for k in range(len(run)):
            b, a = at(times[k], -1), at(times[k], +1)
            if b is None or a is None:
                continue
            turn = unwrapped[a] - unwrapped[b]
            if abs(turn) >= MIN_TURN_DEG:
                candidates.append((k, b, a, turn))

        # Group neighbouring candidates and keep the strongest moment of each.
        groups: list[list[tuple]] = []
        for c in candidates:
            if groups and (times[c[0]] - times[groups[-1][-1][0]]).total_seconds() <= MERGE_S:
                groups[-1].append(c)
            else:
                groups.append([c])

        for group in groups:
            # Measure the whole turn from the start of the group to its end.
            b = min(c[1] for c in group)
            a = max(c[2] for c in group)
            turn = unwrapped[a] - unwrapped[b]
            if abs(turn) < MIN_TURN_DEG:
                continue
            spans.append((run[b], run[a]))
            whole_turn = list(range(run[b], run[a] + 1))  # slow points included
            i = _apex(points, whole_turn)
            span = [points[j].speed_kn or 0 for j in whole_turn]
            heading_before = headings[run[b]] % 360
            wind_here = wind_at(i)
            maneuvers.append(
                Maneuver(
                    kind=classify(heading_before, turn, wind_here) if wind_here is not None else "turn",
                    time=points[i].time,
                    index=i,
                    lat=points[i].lat,
                    lon=points[i].lon,
                    heading_before=heading_before,
                    heading_after=headings[run[a]] % 360,
                    turn_deg=turn,
                    speed_before_kn=points[run[b]].speed_kn or 0,
                    min_speed_kn=min(span),
                    speed_after_kn=points[run[a]].speed_kn or 0,
                )
            )
        if wind_from is not None:
            for kind, flip in (("tack", 0), ("gybe", 180)):
                axis_at = lambda i, flip=flip: (wind_at(i) + flip) % 360  # noqa: E731
                for j0, j1, jx in _crossings(points, headings, run, axis_at):
                    if any(first <= jx <= last for first, last in spans):
                        continue  # already found as a quicker turn
                    turn = sum(angle_diff(headings[x], headings[y]) for x, y in zip(run[j0:j1], run[j0 + 1 : j1 + 1]))
                    whole_turn = range(run[j0], run[j1] + 1)
                    spans.append((run[j0], run[j1]))
                    maneuvers.append(
                        Maneuver(
                            kind=kind,
                            time=points[jx].time,
                            index=jx,
                            lat=points[jx].lat,
                            lon=points[jx].lon,
                            heading_before=headings[run[j0]] % 360,
                            heading_after=headings[run[j1]] % 360,
                            turn_deg=turn,
                            speed_before_kn=points[run[j0]].speed_kn or 0,
                            min_speed_kn=min(points[x].speed_kn or 0 for x in whole_turn),
                            speed_after_kn=points[run[j1]].speed_kn or 0,
                        )
                    )
    maneuvers.sort(key=lambda m: m.index)
    return maneuvers

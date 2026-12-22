"""Read a Garmin .FIT activity file into a simple, sailing-friendly track.

The watch stores one "record" per second with position, speed and a few body
sensors. Garmin stores latitude/longitude as "semicircles" and speed in metres
per second, so this module converts them to degrees and knots, and works out
the boat's heading (course over ground) from consecutive positions, since the
watch does not record one.
"""

from __future__ import annotations

import io
import math
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import fitdecode

SEMICIRCLES_TO_DEGREES = 180 / 2**31
MPS_TO_KNOTS = 3600 / 1852
EARTH_RADIUS_M = 6_371_000

# Below this speed the boat is barely moving, and GPS jitter makes the
# computed heading meaningless, so we leave heading empty.
MIN_SPEED_FOR_HEADING_KN = 0.5


@dataclass
class TrackPoint:
    time: datetime
    lat: float
    lon: float
    speed_kn: float | None
    heading_deg: float | None = None
    distance_m: float | None = None
    heart_rate: int | None = None
    temperature_c: float | None = None


@dataclass
class Sail:
    activity_name: str | None
    device: str | None
    start_time: datetime | None
    end_time: datetime | None
    duration_s: float | None
    distance_m: float | None
    avg_speed_kn: float | None
    max_speed_kn: float | None
    points: list[TrackPoint] = field(default_factory=list)
    # Times the watch was paused: [(paused at, resumed at), ...]. Paused time
    # is time on the dock or the coach boat, so it isn't counted as sailing.
    pauses: list[tuple[datetime, datetime]] = field(default_factory=list)
    # When the lap button was pressed, e.g. at the start of a race.
    laps: list[datetime] = field(default_factory=list)
    # Raw facts for checking: the watch's timer events and Garmin's two times.
    timer_events: list[tuple[datetime, str]] = field(default_factory=list)
    elapsed_s: float | None = None
    timer_s: float | None = None

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        """(south, west, north, east) of the track."""
        lats = [p.lat for p in self.points]
        lons = [p.lon for p in self.points]
        return min(lats), min(lons), max(lats), max(lons)


def _deg(semicircles: int | None) -> float | None:
    return None if semicircles is None else semicircles * SEMICIRCLES_TO_DEGREES


def _knots(mps: float | None) -> float | None:
    return None if mps is None else mps * MPS_TO_KNOTS


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compass bearing from point 1 to point 2 (0 = north, 90 = east)."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dlon = math.radians(lon2 - lon1)
    x = math.sin(dlon) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dlon)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Distance in metres between two points."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def _fill_headings(points: list[TrackPoint], lookahead: int = 3) -> None:
    """Heading from each point to one a few seconds ahead.

    Looking a few seconds ahead smooths out GPS wobble, which at 1 Hz and
    sailing speeds is often as big as the distance moved in one second.
    """
    for i, p in enumerate(points):
        j = min(i + lookahead, len(points) - 1)
        if j == i or p.speed_kn is None or p.speed_kn < MIN_SPEED_FOR_HEADING_KN:
            continue
        q = points[j]
        if (q.time - p.time).total_seconds() > lookahead * 3:
            continue  # a pause or GPS gap in between: no honest heading
        if haversine_m(p.lat, p.lon, q.lat, q.lon) < 1.0:
            continue
        p.heading_deg = bearing_deg(p.lat, p.lon, q.lat, q.lon)


STOP_EVENTS = {"stop", "stop_all", "stop_disable", "stop_disable_all"}
# A pause shorter than this is a stray button press, not a trip to the dock:
# its time still counts as sailing and the track isn't broken there.
MIN_PAUSE_S = 60


def find_pauses(
    timer_events: list[tuple[datetime, str]], min_s: float = MIN_PAUSE_S
) -> list[tuple[datetime, datetime]]:
    """Pauses from the watch's timer events: each stop followed by a start.

    The final stop (pressing save) has no start after it, so it isn't a pause.
    Pauses shorter than min_s are ignored.
    """
    pauses = []
    stopped_at = None
    for time, kind in sorted(timer_events, key=lambda e: e[0]):
        if kind in STOP_EVENTS:
            if stopped_at is None:
                stopped_at = time
        elif kind == "start" and stopped_at is not None:
            if (time - stopped_at).total_seconds() >= min_s:
                pauses.append((stopped_at, time))
            stopped_at = None
    return pauses


def lap_presses(laps: list[dict]) -> list[datetime]:
    """When the lap button was pressed, from the watch's lap records.

    Each record is one finished lap. Only laps ended by hand count: the watch
    also ends one when you save, and can end one every so many miles (Auto
    Lap). The next lap starts at the moment of the press; the record's own
    time stamp can be a second later, so it is only the fallback.
    """
    laps = sorted((lap for lap in laps if lap.get("start_time")), key=lambda lap: lap["start_time"])
    presses = []
    for i, lap in enumerate(laps):
        if lap.get("lap_trigger") != "manual":
            continue
        pressed = laps[i + 1]["start_time"] if i + 1 < len(laps) else lap.get("timestamp")
        if pressed is not None:
            presses.append(pressed)
    return presses


def in_pause(time: datetime, pauses: list[tuple[datetime, datetime]]) -> bool:
    return any(a < time < b for a, b in pauses)


def read_sail(source: str | Path | bytes) -> Sail:
    """Read a .FIT file (a path, or the file's bytes) and return its track and summary."""
    session: dict = {}
    activity_name = device = None
    points: list[TrackPoint] = []
    timer_events: list[tuple[datetime, str]] = []
    laps: list[dict] = []

    fit_input = io.BytesIO(source) if isinstance(source, bytes) else str(source)
    with fitdecode.FitReader(fit_input) as reader:
        for frame in reader:
            if not isinstance(frame, fitdecode.FitDataMessage):
                continue
            if frame.name == "record":
                lat = _deg(_get(frame, "position_lat"))
                lon = _deg(_get(frame, "position_long"))
                if lat is None or lon is None:
                    continue  # no GPS fix for this second
                speed = _get(frame, "enhanced_speed")
                if speed is None:
                    speed = _get(frame, "speed")
                points.append(
                    TrackPoint(
                        time=_get(frame, "timestamp"),
                        lat=lat,
                        lon=lon,
                        speed_kn=_knots(speed),
                        distance_m=_get(frame, "distance"),
                        heart_rate=_get(frame, "heart_rate"),
                        temperature_c=_get(frame, "temperature"),
                    )
                )
            elif frame.name == "event":
                if _get(frame, "event") == "timer" and _get(frame, "timestamp") is not None:
                    timer_events.append((_get(frame, "timestamp"), str(_get(frame, "event_type"))))
            elif frame.name == "lap":
                laps.append({k: _get(frame, k) for k in ("start_time", "timestamp", "lap_trigger")})
            elif frame.name == "session":
                session = {f.name: f.value for f in frame.fields if f.value is not None}
            elif frame.name == "sport":
                activity_name = _get(frame, "name")
            elif frame.name == "file_id" and device is None:
                device = _get(frame, "garmin_product") or _get(frame, "product")

    pauses = find_pauses(timer_events)
    # Some watches keep logging a few points while paused; leave them out.
    points = [p for p in points if not in_pause(p.time, pauses)]
    _fill_headings(points)

    # Session time: the whole recording minus the real pauses (a minute or
    # more). Garmin's timer time would also leave out the short ones.
    # Garmin's timer time leaves out every pause, so add back the short ones.
    # (Starting from the timer rather than "elapsed minus pauses" keeps us
    # in step with Garmin when the watch's pause records are a bit off.)
    short_s = sum((b - a).total_seconds() for a, b in find_pauses(timer_events, 0) if (b - a).total_seconds() < MIN_PAUSE_S)
    elapsed = session.get("total_elapsed_time")
    timer = session.get("total_timer_time")
    if timer is not None:
        duration_s = timer + short_s
    elif elapsed is not None:
        duration_s = elapsed - sum((b - a).total_seconds() for a, b in pauses)
    else:
        duration_s = None
    distance_m = session.get("total_distance")
    if distance_m and duration_s:
        avg_speed_kn = _knots(distance_m / duration_s)
    else:
        avg_speed_kn = _knots(session.get("enhanced_avg_speed") or session.get("avg_speed"))

    start = session.get("start_time") or (points[0].time if points else None)
    end = points[-1].time if points else session.get("timestamp")
    return Sail(
        activity_name=activity_name or session.get("sport_profile_name"),
        device=str(device) if device is not None else None,
        start_time=start,
        end_time=end,
        duration_s=duration_s,
        distance_m=distance_m,
        avg_speed_kn=avg_speed_kn,
        max_speed_kn=_knots(session.get("enhanced_max_speed") or session.get("max_speed")),
        points=points,
        pauses=pauses,
        laps=lap_presses(laps),
        timer_events=sorted(timer_events, key=lambda e: e[0]),
        elapsed_s=elapsed,
        timer_s=timer,
    )


def _get(frame: "fitdecode.FitDataMessage", name: str):
    return frame.get_value(name, fallback=None)

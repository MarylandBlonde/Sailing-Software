"""Speed helpers shared by the sync job and tests.

A 1 Hz GPS watch sometimes reports a one-second speed spike that the boat
never really did. So "max speed" here is the best speed held over a few
seconds, the same 5 s average the app's speed timeline shows.
"""

from __future__ import annotations

from .fit_reader import TrackPoint

SMOOTH_S = 5  # keep in step with SMOOTH_S in web/timeline.js


def smooth_speeds(times_s: list[float], knots: list[float | None], window_s: float = SMOOTH_S) -> list[float]:
    """Average speed over `window_s` seconds centred on each point (time-based)."""
    kn = [k or 0.0 for k in knots]
    if window_s <= 1:
        return kn
    half = window_s / 2
    out, lo, hi, total = [], 0, 0, 0.0
    for t in times_s:
        while hi < len(times_s) and times_s[hi] <= t + half:
            total += kn[hi]
            hi += 1
        while times_s[lo] < t - half:
            total -= kn[lo]
            lo += 1
        out.append(max(0.0, total / (hi - lo)))
    return out


def max_sustained_kn(points: list[TrackPoint], window_s: float = SMOOTH_S) -> float | None:
    """Highest speed held over `window_s` seconds, or None with no points."""
    if not points:
        return None
    t0 = points[0].time
    times = [(p.time - t0).total_seconds() for p in points]
    return max(smooth_speeds(times, [p.speed_kn for p in points], window_s))

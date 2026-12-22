"""Copy new sails from Garmin Connect into Supabase.

Run by the scheduled GitHub Action, or by hand:

    python -m sailing.sync              # look back 14 days
    python -m sailing.sync --since 2024-01-01
    python -m sailing.sync --weather    # add wind and weather to older sails
    python -m sailing.sync --recalc     # re-read saved .fit files (e.g. to leave out pauses)
                                        # and save each session's dashboard preview

Needs these environment variables (GitHub secrets in the Action):
    GARMIN_EMAIL, GARMIN_PASSWORD, SUPABASE_URL, SUPABASE_SECRET_KEY
"""

from __future__ import annotations

import argparse
import io
import json
import logging
import os
import zipfile
from datetime import date, datetime, timedelta, timezone

from . import techscore
from .fit_reader import Sail, TrackPoint, find_pauses, haversine_m, read_sail
from .maneuvers import detect_maneuvers
from .preview import session_preview
from .speed import max_sustained_kn, smooth_speeds
from .supabase_store import SupabaseStore
from .trackfile import CONTENT_TYPE as TRACK_TYPE, pack_track, track_path, unpack_track

log = logging.getLogger("sync")

TOKENS_BUCKET, TOKENS_PATH = "private", "garmin_tokens.json"


def is_sail(activity: dict) -> bool:
    """True for activities recorded as sailing, or named like a sail."""
    type_key = (activity.get("activityType") or {}).get("typeKey") or ""
    name = activity.get("activityName") or ""
    return "sail" in type_key.lower() or "sail" in name.lower()


def fit_from_zip(data: bytes) -> bytes:
    """Garmin's "original" download is a zip holding one .fit file."""
    if not zipfile.is_zipfile(io.BytesIO(data)):
        return data  # already a bare .fit
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for name in zf.namelist():
            if name.lower().endswith(".fit"):
                return zf.read(name)
    raise ValueError("No .fit file in Garmin download")


def track_json(sail: Sail, extras: dict | None = None) -> bytes:
    """track_doc as plain JSON (the format before trackfile.py)."""
    return json.dumps(track_doc(sail, extras), separators=(",", ":")).encode()


def track_doc(sail: Sail, extras: dict | None = None) -> dict:
    """Track for the app: one row per second (saved packed, see trackfile.py).

    Each row is [seconds since start, lat, lon, speed in knots, heading in degrees].
    "pauses" lists when the watch was paused, [[from, to], ...] in the same
    seconds; there are no points inside them. "laps" lists when the lap button
    was pressed, [t, ...], also in those seconds.
    `extras` (weather, maneuvers) are added as top-level keys.
    """
    t0 = sail.points[0].time
    sec = lambda t: round((t - t0).total_seconds())
    rows = [
        [
            round((p.time - t0).total_seconds()),
            round(p.lat, 6),
            round(p.lon, 6),
            None if p.speed_kn is None else round(p.speed_kn, 2),
            None if p.heading_deg is None else round(p.heading_deg),
        ]
        for p in sail.points
    ]
    doc = {
        "start_time": t0.isoformat(),
        "fields": ["t", "lat", "lon", "kn", "hdg"],
        "points": rows,
        "pauses": [[sec(a), sec(b)] for a, b in sail.pauses],
        "laps": [sec(t) for t in sail.laps],
    }
    doc.update(extras or {})
    return doc


def save_track(store: SupabaseStore, garmin_id: int, doc: dict, old_path: str | None = None) -> None:
    """Upload the packed track, and point the session at it if it was saved
    under another name before (the old .json files are left in place)."""
    path = track_path(garmin_id)
    store.upload("tracks", path, pack_track(doc), TRACK_TYPE)
    if old_path and old_path != path:
        store.update_sail(garmin_id, {"track_path": path})


def points_from_track(doc: dict) -> list[TrackPoint]:
    """Turn a saved track JSON back into points (for adding weather later)."""
    t0 = datetime.fromisoformat(doc["start_time"])
    return [
        TrackPoint(time=t0 + timedelta(seconds=t), lat=lat, lon=lon, speed_kn=kn, heading_deg=hdg)
        for t, lat, lon, kn, hdg in doc["points"]
    ]


def weather_extras(points: list[TrackPoint], get_json=None) -> dict:
    """Wind and weather for the sail, plus tacks and gybes labelled with that wind.

    Never raises: a sail is still worth saving without weather.
    """
    from .weather import http_get_json, sail_weather

    try:
        weather = sail_weather(points, get_json or http_get_json)
    except Exception:
        log.exception("Couldn't get weather")
        weather = None
    wind = (weather or {}).get("wind") or {}
    wind_from = wind.get("from_deg")
    return {
        "weather": weather,
        "wind_from": wind_from,
        # "measured" when wind_from came from a station or weather model,
        # "guessed" when tacks/gybes were labelled from the track shape alone.
        "wind_from_source": wind.get("source") or "guessed",
        "maneuvers": maneuver_rows(points, wind_from, wind.get("samples")),
    }


def maneuver_rows(points: list[TrackPoint], wind_from: float | None, wind_samples: list | None = None) -> list[dict]:
    t0 = points[0].time
    return [
        {
            "t": round((m.time - t0).total_seconds()),
            "lat": round(m.lat, 6),
            "lon": round(m.lon, 6),
            "hdg_before": round(m.heading_before),
            "turn": round(m.turn_deg),
            "type": m.kind,
        }
        for m in detect_maneuvers(points, wind_from=wind_from, wind_samples=wind_samples)
    ]


def sail_row(garmin_id: int, activity: dict, sail: Sail) -> dict:
    south, west, north, east = sail.bounds
    return {
        "garmin_id": garmin_id,
        "name": activity.get("activityName") or sail.activity_name,
        "start_time": sail.start_time.isoformat() if sail.start_time else None,
        "duration_s": sail.duration_s,
        "distance_m": sail.distance_m,
        "avg_speed_kn": sail.avg_speed_kn,
        # Best 5 s average, not Garmin's 1 s peak, so it matches the speed timeline.
        "max_speed_kn": max_sustained_kn(sail.points),
        "south": south,
        "west": west,
        "north": north,
        "east": east,
        "fit_path": f"{garmin_id}.fit",
        "track_path": track_path(garmin_id),
    }


def garmin_login(store: SupabaseStore):
    """Log in, reusing the saved session so we rarely send the password."""
    from garminconnect import Garmin

    garmin = Garmin(os.environ["GARMIN_EMAIL"], os.environ["GARMIN_PASSWORD"])
    saved = store.download(TOKENS_BUCKET, TOKENS_PATH)
    garmin.login(tokenstore=saved.decode() if saved else None)
    store.upload(TOKENS_BUCKET, TOKENS_PATH, garmin.client.dumps().encode(), "application/json")
    return garmin


REQUIRED_ENV = ("GARMIN_EMAIL", "GARMIN_PASSWORD", "SUPABASE_URL", "SUPABASE_SECRET_KEY")


def check_env() -> None:
    missing = [name for name in REQUIRED_ENV if not os.environ.get(name)]
    if missing:
        raise SystemExit(
            "Missing settings: " + ", ".join(missing) + ". Add them as repository secrets "
            "(Settings > Secrets and variables > Actions > Repository secrets), spelled exactly like that."
        )
    problem = key_problem(os.environ["SUPABASE_SECRET_KEY"])
    if problem:
        raise SystemExit(problem)


def key_problem(key: str) -> str | None:
    """Spot a Supabase key that can't write (the public one) without printing it."""
    key = key.strip()
    hint = (
        " Use the secret key instead: Supabase > Project Settings > API Keys > Secret keys "
        "(starts with sb_secret_), and save it as the SUPABASE_SECRET_KEY repository secret."
    )
    if key.startswith("sb_publishable_"):
        return "SUPABASE_SECRET_KEY holds the publishable (public) key, which can't save files." + hint
    if key.startswith("sb_secret_"):
        return None
    parts = key.split(".")
    if len(parts) == 3:  # legacy JWT-style key
        import base64

        try:
            payload = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
        except Exception:
            return None
        if payload.get("role") != "service_role":
            return f"SUPABASE_SECRET_KEY is the legacy '{payload.get('role')}' key, which can't save files." + hint
    return None


def sync(since: date) -> int:
    from garminconnect import Garmin

    check_env()

    store = SupabaseStore(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    garmin = garmin_login(store)

    activities = garmin.get_activities_by_date(since.isoformat(), date.today().isoformat())
    sails = [a for a in activities if is_sail(a)]
    have = store.existing_sail_ids()
    new = [a for a in sails if int(a["activityId"]) not in have]
    log.info("%d activities since %s, %d sails, %d new", len(activities), since, len(sails), len(new))

    added = 0
    for activity in new:
        garmin_id = int(activity["activityId"])
        try:
            raw = garmin.download_activity(garmin_id, dl_fmt=Garmin.ActivityDownloadFormat.ORIGINAL)
            fit = fit_from_zip(raw)
            sail = read_sail(fit)
            if not sail.points:
                log.warning("Sail %s has no GPS points, skipping", garmin_id)
                continue
            store.upload("fit-files", f"{garmin_id}.fit", fit, "application/octet-stream")
            doc = track_doc(sail, weather_extras(sail.points))
            save_track(store, garmin_id, doc)
            row = sail_row(garmin_id, activity, sail)
            try:
                row["preview"] = session_preview(doc)
            except Exception:
                log.exception("Couldn't make the preview for %s; the dashboard will use the full track", garmin_id)
            store.upsert_sail(row)
            added += 1
            log.info("Saved sail %s (%s, %s)", garmin_id, activity.get("activityName"), sail.start_time)
        except Exception:
            log.exception("Failed to sync sail %s; will retry next run", garmin_id)
    return added


def _when(v) -> datetime | None:
    if not v:
        return None
    return datetime.fromisoformat(str(v).replace("Z", "+00:00")).astimezone(timezone.utc)


def regatta_weather(store=None, get_json=None) -> int:
    """Wind and weather for regattas sailed without the watch.

    You give such a regatta a place and about one time (sailed_at). This
    fetches the weather for the hour either side of that time, the same way
    as for a recorded session (nearest NOAA station, else the weather
    model), and saves it on the regatta. Done again if you change the time.
    Never raises: the sync carries on without it.
    """
    from .weather import http_get_json, sail_weather

    done = 0
    try:
        store = store or SupabaseStore(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
        rows = store.list_regattas()
    except Exception:
        log.exception("Couldn't read regattas")
        return 0
    for r in rows:
        at = _when(r.get("sailed_at"))
        if at is None or r.get("lat") is None or r.get("lon") is None:
            continue
        if r.get("weather") and _when(r.get("weather_for")) == at:
            continue
        try:
            points = [
                TrackPoint(time=at - timedelta(hours=1), lat=r["lat"], lon=r["lon"], speed_kn=None),
                TrackPoint(time=at + timedelta(hours=1), lat=r["lat"], lon=r["lon"], speed_kn=None),
            ]
            weather = sail_weather(points, get_json or http_get_json)
            store.update_regatta(r["id"], {"weather": weather, "weather_for": at.isoformat()})
            wind = weather.get("wind") or {}
            log.info("Weather for regatta %s: wind %s kn from %s", r.get("name"), wind.get("avg_kn"), wind.get("from_text"))
            done += 1
        except Exception:
            log.exception("Couldn't get weather for regatta %s", r.get("name"))
    return done


def results_due(row: dict, path: str, now: datetime) -> bool:
    """Is it time to look at this regatta's TechScore pages (again)?

    TechScore doesn't say when scores are final, so: every sync around the
    regatta, once a day for the two weeks after it, then never again. Scores
    that still don't have you in them get a month.
    """
    saved, checked = row.get("results") or {}, _when(row.get("results_checked_at"))
    if checked is None or saved.get("path") != path or saved.get("v") != techscore.VERSION:
        return True
    # (TechScore gives local time; a few hours either way don't matter here.)
    start = datetime.fromisoformat(saved["start"]).replace(tzinfo=timezone.utc) if saved.get("start") else checked
    since = now - start
    if timedelta(0) <= since <= timedelta(days=3):
        return True
    if since > timedelta(days=14 if saved.get("races") else 30):
        return False
    return now - checked >= timedelta(hours=23)


def regatta_results(store=None, fetch=None, now: datetime | None = None) -> int:
    """Your finishes for every regatta with a TechScore link.

    TECHSCORE_SAILOR is your name as TechScore writes it. Never raises: the
    sync carries on without it.
    """
    sailor = os.environ.get("TECHSCORE_SAILOR", "").strip()
    if not sailor:
        return 0
    fetch = fetch or techscore.fetch_page
    now = now or datetime.now(timezone.utc)
    done = 0
    try:
        store = store or SupabaseStore(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
        rows = store.list_regattas()
    except Exception:
        log.exception("Couldn't read regattas")
        return 0
    if rows and "results" not in rows[0]:
        log.warning("Regatta results aren't saved yet. Run supabase/regatta_results.sql once in Supabase's SQL editor.")
        return 0
    for r in rows:
        path = techscore.regatta_path(r.get("techscore_url"))
        if not path or not results_due(r, path, now):
            continue
        try:
            scores = fetch(path + "full-scores/")
            page = scores or fetch(path)
            found = techscore.results_for(sailor, scores, fetch(path + "sailors/") if scores else None) or {}
            start = techscore.regatta_start(page) if page else None
            results = {**found, "v": techscore.VERSION, "path": path, "start": start}
            store.update_regatta(r["id"], {"results": results, "results_checked_at": now.isoformat()})
            if found:
                log.info("Results for %s: %s of %s, races %s", r.get("name"), found["place"], found["teams"], " ".join(found["races"]))
                done += 1
            else:
                log.info("No results for you yet in %s", r.get("name"))
        except Exception:
            log.exception("Couldn't read TechScore results for %s", r.get("name"))
    return done


def fix_max_speed(store: SupabaseStore, row: dict, doc: dict) -> None:
    """Sails saved before 2026-12-13 have Garmin's 1 s peak as max speed.
    Swap in the 5 s best, which is what the app's speed timeline can show."""
    best = max_sustained_kn(points_from_track(doc))
    if best is not None and abs((row.get("max_speed_kn") or 0) - best) > 0.005:
        store.update_sail(row["garmin_id"], {"max_speed_kn": best})
        log.info("Max speed for %s: %.2f -> %.2f kn", row["garmin_id"], row.get("max_speed_kn") or 0, best)


def save_preview(store: SupabaseStore, garmin_id: int, doc: dict, old: dict | None) -> None:
    """Save the small preview the dashboard draws from. Never raises."""
    try:
        store.update_sail(garmin_id, {"preview": session_preview(doc, old)})
    except Exception:
        log.exception("Couldn't save the preview for %s", garmin_id)


def refresh_weather(redo_all: bool = False) -> int:
    """Add wind and weather to sails saved before this feature existed."""
    for name in ("SUPABASE_URL", "SUPABASE_SECRET_KEY"):
        if not os.environ.get(name):
            raise SystemExit(f"Missing setting: {name}")
    store = SupabaseStore(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    previews = store.sail_previews()
    done = 0
    for row in store.list_sails("garmin_id,name,track_path,max_speed_kn"):
        path = row.get("track_path")
        raw = path and store.download("tracks", path)
        if not raw:
            continue
        doc = unpack_track(raw)
        fix_max_speed(store, row, doc)
        if doc.get("weather") and not redo_all:
            if store.preview_column and int(row["garmin_id"]) not in previews:
                save_preview(store, int(row["garmin_id"]), doc, None)
            continue
        points = points_from_track(doc)
        if not points:
            continue
        doc.update(weather_extras(points))
        save_track(store, int(row["garmin_id"]), doc, path)
        save_preview(store, int(row["garmin_id"]), doc, previews.get(int(row["garmin_id"])))
        wind = (doc["weather"] or {}).get("wind") or {}
        log.info(
            "Weather for %s (%s): wind %s kn from %s, %d maneuvers",
            row["garmin_id"], row.get("name"), wind.get("avg_kn"), wind.get("from_text"), len(doc["maneuvers"]),
        )
        done += 1
    return done


def _overlap(a: float, b: float, c: float, d: float) -> float:
    return max(0.0, min(b, d) - max(a, c))


def stats_after_cuts(row: dict, doc: dict, cuts: list) -> dict:
    """A session's time, distance, average and max speed with your cuts left out.

    Same sums as statsAfterCuts in web/edits.js (keep them in step): paused
    time inside a cut isn't taken off twice, and the jump across a pause
    isn't counted as distance.
    """
    pts = [p for p in doc["points"] if p[1] is not None]
    pauses = doc.get("pauses") or []
    if not pts:
        return {}
    first, last = pts[0][0], pts[-1][0]
    cut_s = 0.0
    for a, b in cuts:
        ca, cb = max(a, first), min(b, last)
        if cb > ca:
            cut_s += (cb - ca) - sum(_overlap(ca, cb, pa, pb) for pa, pb in pauses)
    in_cut = lambda t: any(a <= t <= b for a, b in cuts)
    across_pause = lambda t1, t2: any(pa < t2 and pb > t1 for pa, pb in pauses)
    cut_m = all_m = 0.0
    for p, q in zip(pts, pts[1:]):
        if across_pause(p[0], q[0]):
            continue
        d = haversine_m(p[1], p[2], q[1], q[2])
        all_m += d
        if in_cut(p[0]) or in_cut(q[0]):
            cut_m += d
    orig_dur = row.get("duration_s") or (last - first)
    orig_dist = row.get("distance_m") or all_m
    duration_s = max(0.0, orig_dur - cut_s)
    distance_m = max(0.0, orig_dist - (cut_m * orig_dist / all_m if all_m else 0))
    avg = distance_m / duration_s * 3600 / 1852 if duration_s else 0
    return {"duration_s": duration_s, "distance_m": distance_m, "avg_speed_kn": avg, "max_speed_kn": max_after_cuts(doc, cuts)}


def max_after_cuts(doc: dict, cuts: list) -> float | None:
    kept = [p for p in doc["points"] if not any(a <= p[0] <= b for a, b in cuts)]
    return max(smooth_speeds([p[0] for p in kept], [p[3] for p in kept]), default=None)


def cut_max_speeds(store=None) -> int:
    """Fill in the max speed of sessions you cut before the app saved it.
    Never raises: the sync carries on without it."""
    done = 0
    try:
        store = store or SupabaseStore(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
        edits = store.list_edits()
        if edits and "max_speed_kn" not in edits[0]:
            log.warning("Tiles still count cut stretches in Max. Run supabase/cut_max_speed.sql once in Supabase's SQL editor.")
            return 0
        todo = {int(e["garmin_id"]): e["cuts"] for e in edits if e.get("cuts") and e["max_speed_kn"] is None}
        rows = store.list_sails("garmin_id,track_path") if todo else []
        for row in rows:
            gid = int(row["garmin_id"])
            raw = gid in todo and row.get("track_path") and store.download("tracks", row["track_path"])
            best = raw and max_after_cuts(unpack_track(raw), todo[gid])
            if best:
                store.update_edit(gid, {"max_speed_kn": best})
                log.info("Max speed after cuts for %s: %.1f kn", gid, best)
                done += 1
    except Exception:
        log.exception("Couldn't work out max speeds after cuts")
    return done


def recalc(store: SupabaseStore | None = None) -> int:
    """Re-read every saved .fit file with today's rules, e.g. to leave out
    pauses (time on the dock or the coach boat). Keeps the saved weather
    and your cuts; redoes the numbers that depend on them, and the session's
    dashboard preview."""
    if store is None:
        for name in ("SUPABASE_URL", "SUPABASE_SECRET_KEY"):
            if not os.environ.get(name):
                raise SystemExit(f"Missing setting: {name}")
        store = SupabaseStore(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    edits = {int(e["garmin_id"]): e for e in store.list_edits()}
    previews = store.sail_previews()
    done = 0
    for row in store.list_sails("garmin_id,name,fit_path,track_path,duration_s"):
        gid = int(row["garmin_id"])
        try:
            fit = row.get("fit_path") and store.download("fit-files", row["fit_path"])
            if not fit:
                log.warning("No .fit file saved for %s, skipping", gid)
                continue
            sail = read_sail(fit)
            if not sail.points:
                continue
            old_raw = store.download("tracks", row["track_path"])
            old = unpack_track(old_raw) if old_raw else {}
            extras = {k: old[k] for k in ("weather", "wind_from", "wind_from_source") if k in old}
            old_wind = (old.get("weather") or {}).get("wind") or {}
            extras["maneuvers"] = maneuver_rows(sail.points, old.get("wind_from"), old_wind.get("samples"))
            doc = track_doc(sail, extras)
            save_track(store, gid, doc, row["track_path"])
            numbers = {
                "duration_s": sail.duration_s,
                "distance_m": sail.distance_m,
                "avg_speed_kn": sail.avg_speed_kn,
                "max_speed_kn": max_sustained_kn(sail.points),
            }
            store.update_sail(gid, numbers)
            save_preview(store, gid, doc, previews.get(gid))
            edit = edits.get(gid)
            if edit and edit.get("cuts"):
                stats = stats_after_cuts(numbers, doc, edit["cuts"])
                if "max_speed_kn" not in edit:  # supabase/cut_max_speed.sql not run yet
                    stats.pop("max_speed_kn", None)
                store.update_edit(gid, stats)
            paused = sum((b - a).total_seconds() for a, b in sail.pauses)
            log.info(
                "Recalculated %s (%s): %d pause(s), %.0f min paused; time %.0f -> %.0f min",
                gid, row.get("name"), len(sail.pauses), paused / 60,
                (row.get("duration_s") or 0) / 60, (sail.duration_s or 0) / 60,
            )
            # If the watch's pause records don't add up to Garmin's own
            # paused time, print them so we can see why.
            if sail.elapsed_s is not None and sail.timer_s is not None and sail.timer_events:
                garmin_paused = sail.elapsed_s - sail.timer_s
                event_paused = sum((b - a).total_seconds() for a, b in find_pauses(sail.timer_events, 0))
                if abs(garmin_paused - event_paused) > 30:
                    t0 = sail.timer_events[0][0]
                    log.info(
                        "  Check %s: Garmin says %.0f s paused, pause records say %.0f s. Timer events: %s",
                        gid, garmin_paused, event_paused,
                        ", ".join(f"{(t - t0).total_seconds():.0f}s {k}" for t, k in sail.timer_events),
                    )
            done += 1
        except Exception:
            log.exception("Couldn't recalculate %s", gid)
    return done


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--since", type=date.fromisoformat, help="first date to check (YYYY-MM-DD)")
    parser.add_argument("--weather", action="store_true", help="add wind and weather to saved sails that lack it")
    parser.add_argument("--weather-all", action="store_true", help="re-fetch wind and weather for every saved sail")
    parser.add_argument("--recalc", action="store_true", help="re-read every saved .fit file (leaves out pauses)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    if args.recalc:
        log.info("Done: %d session(s) recalculated", recalc())
        return
    if args.weather or args.weather_all:
        log.info("Done: weather added to %d sail(s)", refresh_weather(redo_all=args.weather_all))
    else:
        since = args.since or date.today() - timedelta(days=14)
        try:
            added = sync(since)
            log.info("Done: %d new sail(s) saved", added)
        finally:
            # Regattas sailed without the watch: weather for the time you gave.
            # Runs even if Garmin sign-in failed (it doesn't need Garmin).
            regatta_weather()
            # Your finishes, for regattas with a TechScore link.
            regatta_results()
            # Max speed of sessions you cut before the app saved it.
            cut_max_speeds()


if __name__ == "__main__":
    main()

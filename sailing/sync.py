"""Copy new sails from Garmin Connect into Supabase.

Run by the scheduled GitHub Action, or by hand:

    python -m sailing.sync              # look back 14 days
    python -m sailing.sync --since 2024-01-01
    python -m sailing.sync --weather    # add wind and weather to older sails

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
from datetime import date, datetime, timedelta

from .fit_reader import Sail, TrackPoint, read_sail
from .maneuvers import detect_maneuvers
from .speed import max_sustained_kn
from .supabase_store import SupabaseStore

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
    """Compact track for the app: one row per second.

    Each row is [seconds since start, lat, lon, speed in knots, heading in degrees].
    `extras` (weather, maneuvers) are added as top-level keys.
    """
    t0 = sail.points[0].time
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
    doc = {"start_time": t0.isoformat(), "fields": ["t", "lat", "lon", "kn", "hdg"], "points": rows}
    doc.update(extras or {})
    return json.dumps(doc, separators=(",", ":")).encode()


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
    t0 = points[0].time
    maneuvers = [
        {
            "t": round((m.time - t0).total_seconds()),
            "lat": round(m.lat, 6),
            "lon": round(m.lon, 6),
            "hdg_before": round(m.heading_before),
            "turn": round(m.turn_deg),
            "type": m.kind,
        }
        for m in detect_maneuvers(points, wind_from=wind_from)
    ]
    return {
        "weather": weather,
        "wind_from": wind_from,
        # "measured" when wind_from came from a station or weather model,
        # "guessed" when tacks/gybes were labelled from the track shape alone.
        "wind_from_source": wind.get("source") or "guessed",
        "maneuvers": maneuvers,
    }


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
        "track_path": f"{garmin_id}.json",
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
            store.upload("tracks", f"{garmin_id}.json", track_json(sail, weather_extras(sail.points)), "application/json")
            store.upsert_sail(sail_row(garmin_id, activity, sail))
            added += 1
            log.info("Saved sail %s (%s, %s)", garmin_id, activity.get("activityName"), sail.start_time)
        except Exception:
            log.exception("Failed to sync sail %s; will retry next run", garmin_id)
    return added


def fix_max_speed(store: SupabaseStore, row: dict, doc: dict) -> None:
    """Sails saved before 2026-12-13 have Garmin's 1 s peak as max speed.
    Swap in the 5 s best, which is what the app's speed timeline can show."""
    best = max_sustained_kn(points_from_track(doc))
    if best is not None and abs((row.get("max_speed_kn") or 0) - best) > 0.005:
        store.update_sail(row["garmin_id"], {"max_speed_kn": best})
        log.info("Max speed for %s: %.2f -> %.2f kn", row["garmin_id"], row.get("max_speed_kn") or 0, best)


def refresh_weather(redo_all: bool = False) -> int:
    """Add wind and weather to sails saved before this feature existed."""
    for name in ("SUPABASE_URL", "SUPABASE_SECRET_KEY"):
        if not os.environ.get(name):
            raise SystemExit(f"Missing setting: {name}")
    store = SupabaseStore(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    done = 0
    for row in store.list_sails("garmin_id,name,track_path,max_speed_kn"):
        path = row.get("track_path")
        raw = path and store.download("tracks", path)
        if not raw:
            continue
        doc = json.loads(raw)
        fix_max_speed(store, row, doc)
        if doc.get("weather") and not redo_all:
            continue
        points = points_from_track(doc)
        if not points:
            continue
        doc.update(weather_extras(points))
        store.upload("tracks", path, json.dumps(doc, separators=(",", ":")).encode(), "application/json")
        wind = (doc["weather"] or {}).get("wind") or {}
        log.info(
            "Weather for %s (%s): wind %s kn from %s, %d maneuvers",
            row["garmin_id"], row.get("name"), wind.get("avg_kn"), wind.get("from_text"), len(doc["maneuvers"]),
        )
        done += 1
    return done


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--since", type=date.fromisoformat, help="first date to check (YYYY-MM-DD)")
    parser.add_argument("--weather", action="store_true", help="add wind and weather to saved sails that lack it")
    parser.add_argument("--weather-all", action="store_true", help="re-fetch wind and weather for every saved sail")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    if args.weather or args.weather_all:
        log.info("Done: weather added to %d sail(s)", refresh_weather(redo_all=args.weather_all))
        return
    since = args.since or date.today() - timedelta(days=14)
    added = sync(since)
    log.info("Done: %d new sail(s) saved", added)


if __name__ == "__main__":
    main()

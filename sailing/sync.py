"""Copy new sails from Garmin Connect into Supabase.

Run by the scheduled GitHub Action, or by hand:

    python -m sailing.sync              # look back 14 days
    python -m sailing.sync --since 2024-01-01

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
from datetime import date, timedelta

from .fit_reader import Sail, read_sail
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


def track_json(sail: Sail) -> bytes:
    """Compact track for the app: one row per second.

    Each row is [seconds since start, lat, lon, speed in knots, heading in degrees].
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
    return json.dumps(doc, separators=(",", ":")).encode()


def sail_row(garmin_id: int, activity: dict, sail: Sail) -> dict:
    south, west, north, east = sail.bounds
    return {
        "garmin_id": garmin_id,
        "name": activity.get("activityName") or sail.activity_name,
        "start_time": sail.start_time.isoformat() if sail.start_time else None,
        "duration_s": sail.duration_s,
        "distance_m": sail.distance_m,
        "avg_speed_kn": sail.avg_speed_kn,
        "max_speed_kn": sail.max_speed_kn,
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
            store.upload("tracks", f"{garmin_id}.json", track_json(sail), "application/json")
            store.upsert_sail(sail_row(garmin_id, activity, sail))
            added += 1
            log.info("Saved sail %s (%s, %s)", garmin_id, activity.get("activityName"), sail.start_time)
        except Exception:
            log.exception("Failed to sync sail %s; will retry next run", garmin_id)
    return added


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--since", type=date.fromisoformat, help="first date to check (YYYY-MM-DD)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    since = args.since or date.today() - timedelta(days=14)
    added = sync(since)
    log.info("Done: %d new sail(s) saved", added)


if __name__ == "__main__":
    main()

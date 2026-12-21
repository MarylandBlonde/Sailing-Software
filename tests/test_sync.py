import io
import json
import zipfile
from pathlib import Path

from sailing import read_sail
from sailing.sync import fit_from_zip, is_sail, sail_row, track_json

SAMPLE = Path(__file__).parent / "data" / "sample_sail.fit"


def test_is_sail():
    assert is_sail({"activityType": {"typeKey": "sailing_v2"}, "activityName": "Morning"})
    assert is_sail({"activityType": {"typeKey": "other"}, "activityName": "Annapolis Sailing"})
    assert not is_sail({"activityType": {"typeKey": "running"}, "activityName": "Run"})
    assert not is_sail({})


def test_fit_from_zip_and_bytes():
    fit = SAMPLE.read_bytes()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("123_ACTIVITY.fit", fit)
    assert fit_from_zip(buf.getvalue()) == fit
    assert fit_from_zip(fit) == fit
    assert len(read_sail(fit).points) == len(read_sail(SAMPLE).points)


def test_track_json_and_row():
    sail = read_sail(SAMPLE)
    doc = json.loads(track_json(sail))
    assert doc["fields"] == ["t", "lat", "lon", "kn", "hdg"]
    assert len(doc["points"]) == len(sail.points)
    assert doc["points"][0][0] == 0
    row = sail_row(42, {"activityName": "Sail"}, sail)
    assert row["garmin_id"] == 42 and row["name"] == "Sail"
    assert row["south"] < row["north"] and row["west"] < row["east"]
    json.dumps(row)  # must be JSON-safe for the upload


def test_sync_end_to_end_with_fakes(monkeypatch):
    """Runs sync() with a fake Garmin account and fake Supabase."""
    import garminconnect

    from sailing import sync as sync_mod

    fit = SAMPLE.read_bytes()
    uploads, rows = {}, []

    class FakeStore:
        def __init__(self, *a):
            pass

        def download(self, bucket, path):
            return uploads.get((bucket, path))

        def upload(self, bucket, path, data, content_type):
            uploads[(bucket, path)] = data

        def existing_sail_ids(self):
            return {1}

        def upsert_sail(self, row):
            rows.append(row)

    class FakeClient:
        def dumps(self):
            return '{"di_token": "x"}'

    class FakeGarmin:
        ActivityDownloadFormat = garminconnect.Garmin.ActivityDownloadFormat

        def __init__(self, *a):
            self.client = FakeClient()

        def login(self, tokenstore=None):
            pass

        def get_activities_by_date(self, start, end):
            return [
                {"activityId": 1, "activityType": {"typeKey": "sailing_v2"}, "activityName": "Old sail"},
                {"activityId": 2, "activityType": {"typeKey": "sailing_v2"}, "activityName": "New sail"},
                {"activityId": 3, "activityType": {"typeKey": "running"}, "activityName": "Run"},
            ]

        def download_activity(self, activity_id, dl_fmt):
            assert dl_fmt == garminconnect.Garmin.ActivityDownloadFormat.ORIGINAL
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as zf:
                zf.writestr(f"{activity_id}_ACTIVITY.fit", fit)
            return buf.getvalue()

    monkeypatch.setattr(sync_mod, "SupabaseStore", FakeStore)
    monkeypatch.setattr(garminconnect, "Garmin", FakeGarmin)
    from sailing import preview as preview_mod

    monkeypatch.setattr(preview_mod, "place_name", lambda *a, **k: "Bembe Beach")
    for k in ("GARMIN_EMAIL", "GARMIN_PASSWORD", "SUPABASE_URL", "SUPABASE_SECRET_KEY"):
        monkeypatch.setenv(k, "x")

    from datetime import date

    assert sync_mod.sync(date(2026, 1, 1)) == 1
    assert [r["garmin_id"] for r in rows] == [2]
    assert rows[0]["preview"]["place"] == "Bembe Beach" and rows[0]["preview"]["line"]
    assert ("fit-files", "2.fit") in uploads and ("tracks", "2.trk") in uploads
    assert rows[0]["track_path"] == "2.trk"
    assert ("private", "garmin_tokens.json") in uploads


def test_missing_secrets_named(monkeypatch):
    import pytest

    from sailing.sync import check_env

    for k in ("GARMIN_EMAIL", "GARMIN_PASSWORD", "SUPABASE_URL", "SUPABASE_SECRET_KEY"):
        monkeypatch.setenv(k, "x")
    monkeypatch.setenv("GARMIN_PASSWORD", "")
    with pytest.raises(SystemExit, match="GARMIN_PASSWORD") as e:
        check_env()
    assert "GARMIN_EMAIL" not in str(e.value)


def test_key_problem():
    import base64

    from sailing.sync import key_problem

    def jwt(role):
        body = base64.urlsafe_b64encode(json.dumps({"role": role}).encode()).decode().rstrip("=")
        return f"eyJhbGciOiJIUzI1NiJ9.{body}.sig"

    assert key_problem("sb_secret_abc") is None
    assert "publishable" in key_problem("sb_publishable_abc")
    assert "anon" in key_problem(jwt("anon"))
    assert key_problem(jwt("service_role")) is None

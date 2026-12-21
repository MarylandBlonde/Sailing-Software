"""Tiny client for the bits of Supabase the sync job needs.

Talks to Supabase's REST and Storage APIs directly with `requests`, using the
project's secret key in the `apikey` header (Supabase's recommended way for
server-side jobs).
"""

from __future__ import annotations

import json
import logging

import requests

log = logging.getLogger("sync")


class SupabaseStore:
    def __init__(self, url: str, secret_key: str, timeout: float = 30):
        self.url = url.rstrip("/")
        for suffix in ("/rest/v1", "/storage/v1"):
            if self.url.endswith(suffix):
                self.url = self.url[: -len(suffix)]
        self.session = requests.Session()
        secret_key = secret_key.strip()
        self.session.headers["apikey"] = secret_key
        if not secret_key.startswith("sb_"):
            # Legacy JWT keys are also sent as a bearer token.
            self.session.headers["Authorization"] = f"Bearer {secret_key}"
        self.timeout = timeout

    def _check(self, resp: requests.Response) -> requests.Response:
        if not resp.ok:
            raise RuntimeError(f"Supabase {resp.request.method} {resp.url} failed: {resp.status_code} {resp.text[:300]}")
        return resp

    # Table: sails

    def existing_sail_ids(self) -> set[int]:
        resp = self._check(
            self.session.get(f"{self.url}/rest/v1/sails", params={"select": "garmin_id"}, timeout=self.timeout)
        )
        return {row["garmin_id"] for row in resp.json()}

    def list_sails(self, columns: str = "*") -> list[dict]:
        resp = self._check(
            self.session.get(f"{self.url}/rest/v1/sails", params={"select": columns}, timeout=self.timeout)
        )
        return resp.json()

    # The "preview" column comes from supabase/session_previews.sql. Until
    # that has been run, sessions are saved without it instead of failing.
    preview_column = True

    def _no_preview_column(self, resp: requests.Response) -> bool:
        if resp.ok or "preview" not in resp.text:
            return False
        if self.preview_column:
            log.warning(
                "The sails table has no preview column yet, so session previews aren't saved. "
                "Run supabase/session_previews.sql once in Supabase's SQL editor."
            )
        self.preview_column = False
        return True

    def sail_previews(self) -> dict[int, dict]:
        """Saved previews by garmin_id (empty if the column isn't there yet)."""
        resp = self.session.get(
            f"{self.url}/rest/v1/sails", params={"select": "garmin_id,preview"}, timeout=self.timeout
        )
        if self._no_preview_column(resp):
            return {}
        return {int(r["garmin_id"]): r["preview"] for r in self._check(resp).json() if r.get("preview")}

    def upsert_sail(self, row: dict) -> None:
        if not self.preview_column:
            row = {k: v for k, v in row.items() if k != "preview"}
        resp = self._post_sail(row)
        if "preview" in row and self._no_preview_column(resp):
            resp = self._post_sail({k: v for k, v in row.items() if k != "preview"})
        self._check(resp)

    def _post_sail(self, row: dict) -> requests.Response:
        return (
            self.session.post(
                f"{self.url}/rest/v1/sails",
                data=json.dumps(row, default=str),
                headers={
                    "Content-Type": "application/json",
                    "Prefer": "resolution=merge-duplicates,return=minimal",
                },
                timeout=self.timeout,
            )
        )

    def update_sail(self, garmin_id: int, fields: dict) -> None:
        """Change some columns of one sail that's already saved."""
        if not self.preview_column:
            fields = {k: v for k, v in fields.items() if k != "preview"}
        if not fields:
            return
        patch = lambda f: self.session.patch(
            f"{self.url}/rest/v1/sails",
            params={"garmin_id": f"eq.{garmin_id}"},
            data=json.dumps(f, default=str),
            headers={"Content-Type": "application/json", "Prefer": "return=minimal"},
            timeout=self.timeout,
        )
        resp = patch(fields)
        if "preview" in fields and self._no_preview_column(resp):
            rest = {k: v for k, v in fields.items() if k != "preview"}
            if not rest:
                return
            resp = patch(rest)
        self._check(resp)

    # Table: sail_edits (your removals and cuts, made in the app)

    def list_edits(self) -> list[dict]:
        resp = self.session.get(f"{self.url}/rest/v1/sail_edits", params={"select": "*"}, timeout=self.timeout)
        if resp.status_code == 404:
            return []  # table not set up yet
        return self._check(resp).json()

    def update_edit(self, garmin_id: int, fields: dict) -> None:
        self._check(
            self.session.patch(
                f"{self.url}/rest/v1/sail_edits",
                params={"garmin_id": f"eq.{garmin_id}"},
                data=json.dumps(fields, default=str),
                headers={"Content-Type": "application/json", "Prefer": "return=minimal"},
                timeout=self.timeout,
            )
        )

    # Table: regattas (regattas sailed without the watch get weather from the sync)

    def list_regattas(self) -> list[dict]:
        resp = self.session.get(f"{self.url}/rest/v1/regattas", params={"select": "*"}, timeout=self.timeout)
        if resp.status_code in (400, 404):
            return []  # table or columns not set up yet
        return self._check(resp).json()

    def update_regatta(self, regatta_id: str, fields: dict) -> None:
        self._check(
            self.session.patch(
                f"{self.url}/rest/v1/regattas",
                params={"id": f"eq.{regatta_id}"},
                data=json.dumps(fields, default=str),
                headers={"Content-Type": "application/json", "Prefer": "return=minimal"},
                timeout=self.timeout,
            )
        )

    # Storage

    def upload(self, bucket: str, path: str, data: bytes, content_type: str) -> None:
        self._check(
            self.session.post(
                f"{self.url}/storage/v1/object/{bucket}/{path}",
                data=data,
                # no-cache: tracks get rewritten (e.g. when weather is added), so
                # phones must check for a newer copy instead of keeping one for an hour.
                headers={"Content-Type": content_type, "x-upsert": "true", "cache-control": "no-cache"},
                timeout=self.timeout,
            )
        )

    def download(self, bucket: str, path: str) -> bytes | None:
        resp = self.session.get(f"{self.url}/storage/v1/object/{bucket}/{path}", timeout=self.timeout)
        if resp.status_code == 404 or (resp.status_code == 400 and "not_found" in resp.text.lower()):
            return None  # Storage reports a missing object as 404, or 400 with "not_found"
        return self._check(resp).content

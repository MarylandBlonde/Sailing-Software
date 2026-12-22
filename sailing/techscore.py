"""Read your regatta results from TechScore (scores.collegesailing.org).

TechScore has no data feed, so this reads two of a regatta's public pages:

    .../full-scores/   every team's finish in every race, best team first
    .../sailors/       who sailed for each team: division, races, skipper/crew

and boils them down to one small dict (see `results_for`) with your team's
place, the races you sailed, and your finishes. Team racing is scored in
another way (wins and losses) and isn't read; those regattas keep their link.
"""

from __future__ import annotations

import re
from html.parser import HTMLParser

SITE = "https://scores.collegesailing.org"
# Bump when results_for starts saving something new, so saved results are read again.
VERSION = 1


def regatta_path(url: str | None) -> str | None:
    """"/f26/john-quinn/" from any link to that regatta's pages, else None.

    Only TechScore's own address counts, so a link to anywhere else is never
    fetched.
    """
    m = re.match(
        r"^\s*(?:https?://)?scores\.collegesailing\.org/([a-z]\d{2})/([\w.-]+)(?:[/?#]|\s*$)", url or "", re.IGNORECASE
    )
    return f"/{m[1].lower()}/{m[2]}/" if m else None


def fetch_page(path: str) -> str | None:
    """One TechScore page, or None when it doesn't exist."""
    import requests

    resp = requests.get(SITE + path, headers={"User-Agent": "MD-Sails (personal results reader)"}, timeout=30)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    resp.encoding = "utf-8"
    return resp.text


# ---------- reading the tables ----------


class _Tables(HTMLParser):
    """Collects every table as rows of cells: {text, cls, href, title, span}.
    A <br> inside a cell becomes a newline."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables: list[dict] = []
        self.info: dict[str, str] = {}  # the "Host", "Scoring"... list at the top
        self._cell = None
        self._info_key = None
        self._grab = None  # "key" or "value" while inside that part of the list
        self.start: str | None = None  # the regatta's first start, "2026-09-19T11:00"

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = (a.get("class") or "").split()
        if tag == "table":
            self.tables.append({"cls": cls, "rows": []})
        elif tag == "tr" and self.tables:
            self.tables[-1]["rows"].append({"cls": cls, "cells": []})
        elif tag in ("td", "th") and self.tables and self.tables[-1]["rows"]:
            span = a.get("rowspan") or "1"
            self._cell = {
                "text": "", "cls": cls, "href": None, "title": a.get("title") or "",
                "span": int(span) if span.isdigit() else 1,
            }
            self.tables[-1]["rows"][-1]["cells"].append(self._cell)
        elif tag == "a" and self._cell is not None:
            self._cell["href"] = self._cell["href"] or a.get("href")
        elif tag == "br" and self._cell is not None:
            self._cell["text"] += "\n"
        elif tag == "time" and a.get("itemprop") == "startDate":
            self.start = self.start or a.get("datetime")
        elif tag == "span" and "page-info-key" in cls:
            self._grab, self._info_key = "key", ""
        elif tag == "span" and "page-info-value" in cls and self._info_key:
            self._grab = "value"
            self.info.setdefault(self._info_key, "")

    def handle_endtag(self, tag):
        if tag in ("td", "th"):
            if self._cell is not None:
                self._cell["text"] = self._cell["text"].strip()
            self._cell = None
        elif tag == "li":
            self._grab = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell["text"] += data
        elif self._grab == "key":
            self._info_key += data
        elif self._grab == "value":
            self.info[self._info_key] += data


def _read(html: str) -> _Tables:
    p = _Tables()
    p.feed(html)
    p.close()
    return p


def _school(href: str | None) -> str | None:
    """"princeton" from "/schools/princeton/f26/"."""
    m = re.match(r"/schools/([^/]+)/", href or "")
    return m[1] if m else None


def person(text: str) -> str:
    """"andrey sloan" from "Andrey Sloan '30 *": no year or marks, any case."""
    text = re.sub(r"['’]\d{2}\b.*$", "", text)
    return " ".join(text.replace("*", " ").split()).casefold()


def race_numbers(text: str) -> list[int]:
    """[1, 2, 5, 6] from "1-2,5-6"."""
    out: list[int] = []
    for part in re.split(r"[,\s]+", text.strip()):
        m = re.fullmatch(r"(\d+)(?:[-–](\d+))?", part)
        if m:
            out.extend(range(int(m[1]), int(m[2] or m[1]) + 1))
    return out


def full_scores(html: str) -> list[dict] | None:
    """The race-by-race table: one entry per team, best first.

    {place, school, team, sailor, finishes: {"A": {1: "5", 2: "DNF"}, ...}}
    None when it isn't a fleet race table (team racing, or no scores yet).
    """
    page = _read(html)
    if page.info.get("Scoring", "").strip().lower() == "team":
        return None
    table = next((t for t in page.tables if {"results", "coordinate"} <= set(t["cls"])), None)
    if not table or not table["rows"]:
        return None
    head = [c["text"] for c in table["rows"][0]["cells"]]
    races = {i: int(t) for i, t in enumerate(head) if t.isdigit()}  # column -> race number
    many = "Div." in head
    teams: list[dict] = []
    for row in table["rows"][1:]:
        div = next((c[3:] for c in row["cls"] if re.fullmatch(r"div[A-D]", c)), None)
        cells = row["cells"]
        if not div or len(cells) < 4:
            continue
        name = cells[2]
        if cells[1]["text"].isdigit():  # a team's first row
            teams.append({
                "place": int(cells[1]["text"]), "school": _school(name["href"]), "team": None, "sailor": None, "finishes": {},
            })
            if not many:
                # One division: "Hoyas 1" or, singlehanded, the sailor's name.
                first = name["text"].split("\n")[0].strip()
                teams[-1]["team"] = first
                teams[-1]["sailor"] = person(first)
        if not teams:
            continue
        if many and div == "B":
            teams[-1]["team"] = name["text"]
        teams[-1]["finishes"][div] = {
            n: cells[i]["text"] for i, n in races.items() if i < len(cells) and cells[i]["text"]
        }
    return teams or None


def sailor_entries(html: str) -> list[dict]:
    """The registrations table: one entry per sailor, division and role.

    {name, school, team, div, div_place, role, races}; races is None when they
    sailed every race of that division.
    """
    page = _read(html)
    table = next((t for t in page.tables if "sailors" in t["cls"]), None)
    out: list[dict] = []
    school = team = div = rank = None
    for row in (table["rows"] if table else []):
        if "reserves-row" in row["cls"]:
            continue
        people = []
        for c in row["cells"]:
            if "schoolname" in c["cls"]:
                school = _school(c["href"])
            elif "teamname" in c["cls"]:
                team = c["text"]
            elif "division-cell" in c["cls"]:
                div = c["text"] or "A"
            elif "rank-cell" in c["cls"]:
                rank = int(c["text"]) if c["text"].isdigit() else None
            else:
                people.append(c)
        # What's left is always skipper, races, crew, races.
        for role, who in (("skipper", 0), ("crew", 2)):
            if len(people) > who + 1 and people[who]["text"] and div:
                out.append({
                    "name": person(people[who]["text"]), "school": school, "team": team, "div": div,
                    "div_place": rank, "role": role, "races": race_numbers(people[who + 1]["text"]) or None,
                })
    return out


def regatta_start(html: str) -> str | None:
    """When the regatta starts, local time: "2026-09-19T11:00"."""
    return _read(html).start


# ---------- your results ----------


def sailing_order(race: str) -> tuple:
    """Sorts races ("3B") in the order they're usually sailed: college
    divisions take turns, two races each (1A 2A 1B 2B 3A 4A ...)."""
    n, div = int(race[:-1]), race[-1]
    return ((n - 1) // 2, div, n)


def results_for(sailor: str, scores_html: str | None, sailors_html: str | None) -> dict | None:
    """Your results in one regatta, or None when they aren't up (yet).

    {"v": 1, "place": 12, "teams": 12, "team": "Retrievers",
     "finishes": {"A": {"1": "12", ...}, "B": {...}},     your team's, every race
     "mine": [{"div": "A", "role": "crew", "races": [1, 2], "place": 12, "boats": 12}, ...],
     "races": ["1A", "2A", "3B", "4B"]}                   the ones you sailed, in order
    """
    teams = full_scores(scores_html) if scores_html else None
    if not teams:
        return None
    me = person(sailor)
    entries = [e for e in sailor_entries(sailors_html or "") if e["name"] == me]
    if entries:
        key = (entries[0]["school"], entries[0]["team"])
        entries = [e for e in entries if (e["school"], e["team"]) == key]
        team = next((t for t in teams if (t["school"], t["team"]) == key), None)
        # Singlehanded: teams are listed under the sailor's own name there.
        team = team or next((t for t in teams if t["sailor"] == me), None)
        # A school's only team, in case the name is written differently.
        same = [t for t in teams if t["school"] == key[0]]
        team = team or (same[0] if len(same) == 1 else None)
    else:
        team = next((t for t in teams if t["sailor"] == me), None)
        if team:
            entries = [{"div": "A", "role": "skipper", "races": None, "div_place": team["place"]}]
    if not team:
        return None
    combined = _read(scores_html).info.get("Scoring", "").strip().lower() == "combined"
    boats = len(teams) * (len(team["finishes"]) if combined else 1)
    mine, races = [], set()
    for e in entries:
        sailed = team["finishes"].get(e["div"], {})
        nums = [n for n in (e["races"] or sorted(sailed)) if n in sailed]
        mine.append({"div": e["div"], "role": e["role"], "races": nums, "place": e["div_place"], "boats": boats})
        races.update(f"{n}{e['div']}" for n in nums)
    return {
        "v": VERSION,
        "place": team["place"],
        "teams": len(teams),
        "team": entries[0].get("team") or team["team"],
        "finishes": {d: {str(n): p for n, p in f.items()} for d, f in team["finishes"].items()},
        "mine": mine,
        "races": sorted(races, key=sailing_order),
    }

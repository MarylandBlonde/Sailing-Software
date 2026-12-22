from datetime import datetime, timedelta, timezone

import pytest

from sailing import sync, techscore

INFO = """<ul id="page-info"><li><span class="page-info-key">Date</span><span class="page-info-value">
<time datetime="2026-09-19T11:00" itemprop="startDate">September 19, 2026</time></span></li>
<li><span class="page-info-key">Scoring</span><span class="page-info-value">%s</span></li></ul>"""


def scores_page(scoring="2 Divisions"):
    def team(place, slug, name, a, b, extra=""):
        cells = lambda ps: "".join(f'<td title="" class="right">{p}</td>' for p in ps)
        return (
            f'<tr class="divA"><td title=""></td><td>{place}</td><td><a href="/schools/{slug}/f26/">{slug}</a></td>'
            f'<td class="strong">A</td>{cells(a)}<td></td><td class="right">9</td></tr>'
            f'<tr class="divB"><td></td><td></td><td>{name}</td><td class="strong">B</td>{cells(b)}<td></td><td class="right">9</td></tr>'
            f'<tr class="totalrow"><td></td><td></td><td class="burgee-cell"></td><td></td><td class="right sum">3</td></tr>'
        )

    return (
        INFO % scoring
        + '<table class="results coordinate"><thead><tr><th></th><th></th><th>Team</th><th>Div.</th>'
        + "".join(f'<th class="right">{n}</th>' for n in (1, 2, 3, 4))
        + '<th></th><th class="right">TOT</th></tr></thead><tbody>'
        + team(1, "bay", "Gulls 2", "1111", "2222")
        + team(2, "bay", "Gulls 1", "2222", "1111")
        + team(3, "creek", "Herons", ["DNF", "3", "3", "3"], ["3", "3", "OCS", "2"])
        + "</tbody></table>"
    )


SAILORS = """<table class="coordinate sailors"><thead><tr><th>School</th></tr></thead><tbody>
<tr class="topborder row0"><td class="schoolname" rowspan="2"><a href="/schools/bay/f26/">Bay University</a></td>
<td class="teamname" rowspan="2">Gulls 1</td><td class="division-cell">A</td><td class="rank-cell">2</td>
<td>Pat Reed '27</td><td></td><td>Sam Oar '28</td><td></td></tr>
<tr class="row0"><td class="division-cell">B</td><td class="rank-cell">1</td><td>Kim Jib '29</td><td></td><td>Lee Tack '29</td><td></td></tr>
<tr class="topborder row1"><td class="schoolname" rowspan="4"><a href="/schools/creek/f26/">Creek College</a></td>
<td class="teamname" rowspan="4">Herons</td><td rowspan="2" class="division-cell">A</td><td rowspan="2" class="rank-cell">3</td>
<td>Ari Helm '29</td><td class="races"></td><td><a href="/sailors/x/">Jo O'Dell &#039;30</a></td><td class="races">1-2</td></tr>
<tr class="row1"><td></td><td></td><td>Max Keel '29 *</td><td class="races">3-4</td></tr>
<tr class="row1"><td rowspan="2" class="division-cell">B</td><td rowspan="2" class="rank-cell">3</td>
<td>Max Keel '29</td><td class="races">1-2</td><td>Bo Sheet '29</td><td class="races"></td></tr>
<tr class="row1"><td>Jo O'Dell '30</td><td class="races">3-4</td><td></td><td></td></tr>
<tr class="reserves-row row1"><td title="Reserves">Reserves</td><td class="reserves-cell">Jo O'Dell '30</td></tr>
</tbody></table>"""


@pytest.mark.parametrize("url, path", [
    ("https://scores.collegesailing.org/f26/john-quinn/", "/f26/john-quinn/"),
    ("scores.collegesailing.org/F26/john-quinn", "/f26/john-quinn/"),
    ("http://scores.collegesailing.org/f26/mccurdy/full-scores/#x", "/f26/mccurdy/"),
    ("https://scores.collegesailing.org/sailors/jo/", None),
    ("https://example.com/scores.collegesailing.org/f26/a/", None),
    ("https://scores.collegesailing.org.example.com/f26/a/", None),
    ("", None),
    (None, None),
])
def test_regatta_path(url, path):
    assert techscore.regatta_path(url) == path


def test_results_for_a_sailor_who_swapped_divisions():
    r = techscore.results_for("jo o'dell", scores_page(), SAILORS)
    assert (r["place"], r["teams"], r["team"]) == (3, 3, "Herons")
    assert r["races"] == ["1A", "2A", "3B", "4B"]
    assert [(m["div"], m["role"], m["races"], m["place"], m["boats"]) for m in r["mine"]] == [
        ("A", "crew", [1, 2], 3, 3), ("B", "skipper", [3, 4], 3, 3),
    ]
    assert r["finishes"]["A"]["1"] == "DNF" and r["finishes"]["B"] == {"1": "3", "2": "3", "3": "OCS", "4": "2"}


def test_second_team_of_a_school_and_every_race():
    r = techscore.results_for("Lee Tack", scores_page("Combined"), SAILORS)
    assert (r["place"], r["team"], r["races"]) == (2, "Gulls 1", ["1B", "2B", "3B", "4B"])
    assert r["mine"][0]["boats"] == 6  # combined: every division on one line


def test_races_sort_in_the_order_they_are_sailed():
    assert sorted(["2B", "3A", "1B", "10A", "1A"], key=techscore.sailing_order) == ["1A", "1B", "2B", "3A", "10A"]


def test_singlehanded():
    page = INFO % "Singlehanded" + """<table class="results coordinate"><tr><th></th><th></th><th>Team</th><th>1</th><th>2</th><th></th><th>TOT</th></tr>
    <tr class="divA"><td></td><td>1</td><td class="strong">Al Boom '27<br /><a href="/schools/bay/f26/">Bay</a></td><td>1</td><td>2</td><td></td><td>3</td></tr>
    <tr class="divA"><td></td><td>2</td><td class="strong">Jo O'Dell '30<br /><a href="/schools/creek/f26/">Creek</a></td><td>2</td><td>1</td><td></td><td>3</td></tr></table>"""
    r = techscore.results_for("Jo O'Dell", page, None)
    assert (r["place"], r["teams"], r["races"], r["finishes"]) == (2, 2, ["1A", "2A"], {"A": {"1": "2", "2": "1"}})


def test_no_results_yet_team_racing_and_not_sailing():
    assert techscore.results_for("Jo O'Dell", None, None) is None
    assert techscore.results_for("Jo O'Dell", scores_page("Team"), SAILORS) is None
    assert techscore.results_for("Some One Else", scores_page(), SAILORS) is None


class FakeStore:
    def __init__(self, rows):
        self.rows, self.saved = rows, {}

    def list_regattas(self):
        return self.rows

    def update_regatta(self, rid, fields):
        self.saved[rid] = fields


URL = "https://scores.collegesailing.org/f26/john-quinn/"
NOW = datetime(2026, 9, 20, tzinfo=timezone.utc)


def row(**kw):
    return {"id": "r1", "name": "Quinn", "techscore_url": URL, "results": None, "results_checked_at": None, **kw}


def fetch(path):
    return {"/f26/john-quinn/full-scores/": scores_page(), "/f26/john-quinn/sailors/": SAILORS}.get(path)


def test_sync_saves_results_and_survives_a_bad_page(monkeypatch):
    monkeypatch.setenv("TECHSCORE_SAILOR", "Jo O'Dell")

    def flaky(path):
        if "broken" in path:
            raise RuntimeError("down")
        return fetch(path)

    store = FakeStore([
        row(id="bad", techscore_url="https://scores.collegesailing.org/f26/broken/"), row(id="none", techscore_url=None), row(),
    ])
    assert sync.regatta_results(store, flaky, NOW) == 1
    assert list(store.saved) == ["r1"]
    saved = store.saved["r1"]["results"]
    assert (saved["path"], saved["start"], saved["place"]) == ("/f26/john-quinn/", "2026-09-19T11:00", 3)


def test_sync_skips_without_a_name_or_the_new_columns(monkeypatch):
    monkeypatch.delenv("TECHSCORE_SAILOR", raising=False)
    assert sync.regatta_results(FakeStore([row()]), fetch, NOW) == 0
    monkeypatch.setenv("TECHSCORE_SAILOR", "Jo O'Dell")
    store = FakeStore([{"id": "r1", "name": "Quinn", "techscore_url": URL}])
    assert sync.regatta_results(store, fetch, NOW) == 0 and not store.saved


def test_when_results_are_looked_at_again():
    path = "/f26/john-quinn/"
    start = datetime(2026, 9, 19, 11, tzinfo=timezone.utc)

    def due(after_days, checked_hours_ago, races=("1A",), **kw):
        now = start + timedelta(days=after_days)
        saved = {"v": techscore.VERSION, "path": path, "start": "2026-09-19T11:00", "races": list(races), **kw}
        checked = (now - timedelta(hours=checked_hours_ago)).isoformat()
        return sync.results_due(row(results=saved, results_checked_at=checked), path, now)

    assert sync.results_due(row(), path, NOW)
    assert due(1, 2)  # regatta weekend: every sync
    assert not due(5, 2) and due(5, 24)  # then once a day
    assert not due(15, 200)  # then never
    assert due(15, 24, races=()) and not due(31, 24, races=())  # you're not in them yet
    assert not due(-5, 2) and due(-5, 24)  # link added before the regatta
    assert due(200, 2, path="/f26/other/")  # the link was changed

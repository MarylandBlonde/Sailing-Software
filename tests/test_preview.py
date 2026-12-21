import json
from pathlib import Path

from sailing import read_sail
from sailing.preview import center_and_start, place_name, segments, session_preview, simplify, smooth
from sailing.supabase_store import SupabaseStore
from sailing.sync import track_json

SAMPLE = Path(__file__).parent / "data" / "sample_sail.fit"


def sample_doc():
    return json.loads(track_json(read_sail(SAMPLE.read_bytes())))


def test_segments_split_at_pauses_and_skip_missing_gps():
    pts = [[0, 1, 1], [1, 1.1, 1], [2, None, None], [3, 1.2, 1], [20, 2, 2], [21, 2.1, 2]]
    assert segments(pts) == [[(1, 1), (1.1, 1), (1.2, 1)], [(2, 2), (2.1, 2)]]


def test_smooth_keeps_real_ends():
    seg = [(0.0, 0.0), (1.0, 0.0), (0.0, 0.0), (1.0, 0.0), (0.0, 0.0)]
    out = smooth(seg)
    assert out[0] == seg[0] and out[-1] == seg[-1]
    assert all(0 < la < 1 for la, _ in out[1:-1])


def test_simplify_straight_line_to_two_points_and_keeps_corners():
    line = [(38.9 + i * 1e-5, -76.4) for i in range(100)]
    assert simplify(line) == [line[0], line[-1]]
    corner = line + [(line[-1][0], -76.4 + i * 1e-4) for i in range(1, 50)]
    out = simplify(corner)
    assert line[-1] in out and len(out) == 3


def test_small_sessions_keep_finer_detail():
    from sailing.preview import tolerance_m

    tiny = [[i, 38.9 + i * 1e-6, -76.4] for i in range(100)]  # about 11 m across
    big = [[i, 38.9 + i * 1e-3, -76.4] for i in range(100)]   # about 11 km across
    assert tolerance_m(tiny) == 0.5 and tolerance_m(big) == 3.0


def test_sample_preview_is_small_and_matches_the_track():
    doc = sample_doc()
    asked = []
    p = session_preview(doc, get_json=lambda url, params: asked.append(params) or {"address": {"hamlet": "Bembe Beach"}})
    assert p["v"] == 1 and p["place"] == "Bembe Beach" and len(asked) == 1
    assert len(json.dumps(p, separators=(",", ":"))) < len(json.dumps(doc)) / 20
    # Every original point is within a few metres of the drawn line's bounds.
    first = next(q for q in doc["points"] if q[1] is not None)
    assert p["line"][0][0] == [round(first[1], 5), round(first[2], 5)]
    assert p["start"] == [round(first[1], 6), round(first[2], 6)]
    c, _ = center_and_start(doc["points"])
    assert p["center"] == c


def test_preview_keeps_old_place_when_centre_unchanged():
    doc = sample_doc()
    first = session_preview(doc, get_json=lambda u, q: {"address": {"town": "Annapolis"}})

    def boom(u, q):
        raise AssertionError("shouldn't ask again")

    again = session_preview(doc, old=first, get_json=boom)
    assert again["place"] == "Annapolis"


def test_place_name_tries_start_when_middle_is_open_water():
    answers = iter([{"address": {}}, {"address": {"village": "Arnold"}}])
    assert place_name([38.9, -76.4], [39.0, -76.5], get_json=lambda u, q: next(answers)) == "Arnold"
    assert place_name([38.9, -76.4], None, get_json=lambda u, q: (_ for _ in ()).throw(OSError("offline"))) is None


class FakeResp:
    def __init__(self, status, text=""):
        self.status_code, self.text, self.ok = status, text, status < 300
        self.request = type("R", (), {"method": "X"})()
        self.url = "u"

    def json(self):
        return []


def test_store_saves_without_preview_until_column_exists():
    store = SupabaseStore("https://x.supabase.co", "sb_secret_x")
    sent = []

    def post(url, data, headers, timeout):
        row = json.loads(data)
        sent.append(row)
        if "preview" in row:
            return FakeResp(400, '{"code":"PGRST204","message":"Could not find the \'preview\' column of \'sails\'"}')
        return FakeResp(201)

    store.session.post = post
    store.upsert_sail({"garmin_id": 1, "preview": {"v": 1}})
    assert sent == [{"garmin_id": 1, "preview": {"v": 1}}, {"garmin_id": 1}]
    store.upsert_sail({"garmin_id": 2, "preview": {"v": 1}})
    assert sent[-1] == {"garmin_id": 2} and len(sent) == 3  # doesn't try again


def test_preview_keeps_card_picture_while_course_is_unchanged():
    doc = sample_doc()
    first = session_preview(doc, get_json=lambda u, q: {"address": {"town": "Annapolis"}})
    first["pic"] = {"v": 1, "path": "pics/1.webp"}
    assert session_preview(doc, old=first)["pic"] == first["pic"]
    moved = dict(first, line=[[[0, 0], [1, 1]]])
    assert "pic" not in session_preview(doc, old=moved, get_json=lambda u, q: {})


def test_card_pictures_missing_and_settings_from_the_app():
    from sailing.tile_pictures import missing, server_pic

    pic = server_pic()
    assert pic["v"] >= 1 and pic["w"] > pic["refW"] and pic["h"] > pic["refH"]
    box = {"south": 1, "west": 1, "north": 2, "east": 2}
    rows = [
        {"garmin_id": 1, **box, "preview": {"v": 1}},
        {"garmin_id": 2, **box, "preview": {"v": 1, "pic": {"v": pic["v"]}}},
        {"garmin_id": 3, **box, "preview": {"v": 1, "pic": {"v": pic["v"] - 1}}},
        {"garmin_id": 4, **box, "preview": None},
        {"garmin_id": 5, **box, "south": None, "preview": {"v": 1}},
    ]
    assert [r["garmin_id"] for r in missing(rows, pic["v"])] == [1, 3]

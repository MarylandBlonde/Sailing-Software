import json
from pathlib import Path

from sailing.fit_reader import read_sail
from sailing.sync import track_doc, track_json
from sailing.trackfile import pack_track, unpack_track

SAMPLE = Path(__file__).parent / "data" / "sample_sail.fit"


def sample_doc():
    return json.loads(track_json(read_sail(SAMPLE.read_bytes()), {"maneuvers": [{"t": 5, "kind": "tack"}]}))


def test_round_trip_is_exact():
    doc = sample_doc()
    assert unpack_track(pack_track(doc)) == doc


def test_much_smaller_than_plain_json():
    doc = sample_doc()
    assert len(pack_track(doc)) * 5 < len(json.dumps(doc, separators=(",", ":")))


def test_reads_old_plain_json():
    doc = sample_doc()
    assert unpack_track(json.dumps(doc).encode()) == doc


def test_nulls_and_negative_steps():
    doc = {"start_time": "2026-01-01T00:00:00+00:00", "fields": ["t", "lat", "lon", "kn", "hdg"], "pauses": [[2, 9]],
           "points": [[0, 38.97, -76.48, None, 350], [1, None, None, 2.5, None], [10, 38.969999, -76.480001, 0.0, 3]]}
    assert unpack_track(pack_track(doc)) == doc


def test_same_bytes_every_time():
    doc = track_doc(read_sail(SAMPLE.read_bytes()))
    assert pack_track(doc) == pack_track(doc)

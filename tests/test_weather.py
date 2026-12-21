"""Weather lookup, using real NOAA and Open-Meteo answers for the Oct 23 2026 sail
(saved here because the test machine can't reach those sites)."""

import json
from pathlib import Path

from sailing import read_sail
from sailing.sync import points_from_track, track_json, weather_extras
from sailing.weather import (
    COOPS_DATA,
    COOPS_STATIONS,
    OPEN_METEO,
    compass,
    distance_nm,
    nearby_stations,
    sail_weather,
)

SAMPLE = Path(__file__).parent / "data" / "sample_sail.fit"
NO_DATA = {"error": {"message": "No data was found. This product may not be offered at this station at the requested time."}}

STATIONS = {
    "count": 4,
    "stations": [
        {"id": "8574680", "name": "Baltimore", "lat": 39.266693, "lng": -76.57831},
        {"id": "8575437", "name": "Chesapeake Bay Bridge Visibility", "lat": 38.994804, "lng": -76.38811},
        {"id": "8575512", "name": "Annapolis", "lat": 38.983883, "lng": -76.480034},
        {"id": "9414290", "name": "San Francisco", "lat": 37.806, "lng": -122.465},
    ],
}

WIND_ANNAPOLIS = {
    "metadata": {"id": "8575512", "name": "Annapolis", "lat": "38.9839", "lon": "-76.48"},
    "data": [
        {"t": "2026-10-23 21:42", "s": "3.69", "d": "2.0", "dr": "N", "g": "4.86", "f": "0,0"},
        {"t": "2026-10-23 21:48", "s": "3.11", "d": "9.0", "dr": "N", "g": "5.64", "f": "0,0"},
        {"t": "2026-10-23 21:54", "s": "4.08", "d": "2.0", "dr": "N", "g": "5.25", "f": "0,0"},
        {"t": "2026-10-23 22:00", "s": "3.69", "d": "4.0", "dr": "N", "g": "5.05", "f": "0,0"},
    ],
}
AIR = {"data": [{"t": "2026-10-23 21:42", "v": "60.1"}, {"t": "2026-10-23 21:48", "v": "59.9"}, {"t": "2026-10-23 22:00", "v": "59.5"}]}
WATER = {"data": [{"t": "2026-10-23 21:42", "v": "64.0"}, {"t": "2026-10-23 22:00", "v": "63.9"}]}

MODEL = {
    "latitude": 38.990234,
    "longitude": -76.499596,
    "hourly": {
        "time": ["2026-10-23T20:00", "2026-10-23T21:00", "2026-10-23T22:00"],
        "temperature_2m": [61.4, 60.5, 58.3],
        "weather_code": [0, 0, 0],
        "cloud_cover": [1, 0, 0],
        "precipitation": [0, 0, 0],
    },
    "minutely_15": {
        "time": ["2026-10-23T21:30", "2026-10-23T21:45", "2026-10-23T22:00", "2026-10-23T22:15"],
        "wind_speed_10m": [5.3, 4.8, 3.5, 4.1],
        "wind_direction_10m": [24, 25, 7, 13],
        "wind_gusts_10m": [9.7, 10.3, 8.2, 8.7],
    },
}


def fake_noaa(station_data):
    calls = []

    def get_json(url, params):
        calls.append((url, dict(params)))
        if url == COOPS_STATIONS:
            return STATIONS
        if url == COOPS_DATA:
            return station_data.get((params["station"], params["product"]), NO_DATA)
        if url == OPEN_METEO:
            return MODEL
        raise AssertionError(url)

    get_json.calls = calls
    return get_json


ALL_ANNAPOLIS = {
    ("8575512", "wind"): WIND_ANNAPOLIS,
    ("8575512", "air_temperature"): AIR,
    ("8575512", "water_temperature"): WATER,
}


def test_helpers():
    assert compass(4) == "N" and compass(350) == "N" and compass(95) == "E" and compass(225) == "SW"
    # Annapolis station to the Bay Bridge station is about 4.4 nm.
    assert 4 < distance_nm(38.983883, -76.480034, 38.994804, -76.38811) < 5


def test_nearby_stations_sorted_and_limited():
    near = nearby_stations(38.97, -76.48, fake_noaa({}))
    assert [s["name"] for s in near] == ["Annapolis", "Chesapeake Bay Bridge Visibility", "Baltimore"]
    assert near[0]["distance_nm"] < 2


def test_sail_weather_uses_closest_station():
    sail = read_sail(SAMPLE)
    get_json = fake_noaa(ALL_ANNAPOLIS)
    w = sail_weather(sail.points, get_json)

    wind = w["wind"]
    assert wind["source"] == "station" and wind["station"]["name"] == "Annapolis"
    assert wind["from_text"] == "N" and (wind["from_deg"] <= 10 or wind["from_deg"] >= 355)
    assert 3 <= wind["avg_kn"] <= 4.2 and wind["gust_kn"] == 5.6
    assert len(wind["samples"]) == 4 and wind["samples"][0][0] < 0  # first sample just before the start
    assert w["air"]["f"] == 60 and w["water"]["f"] == 64
    assert w["sky"]["summary"] == "Clear"

    # Station data was asked for in GMT, padded around the sail.
    wind_call = next(p for u, p in get_json.calls if u == COOPS_DATA and p["product"] == "wind")
    assert wind_call["begin_date"] == "20261023 21:36" and wind_call["end_date"] == "20261023 22:12"


def test_skips_stations_without_data():
    sail = read_sail(SAMPLE)
    # Annapolis has no wind that day, so the next closest station with wind is used.
    data = {("8574680", "wind"): WIND_ANNAPOLIS, ("8575512", "water_temperature"): WATER}
    w = sail_weather(sail.points, fake_noaa(data))
    assert w["wind"]["station"]["name"] == "Baltimore"
    assert w["water"]["station"]["name"] == "Annapolis"
    assert w["air"] == {"f": 59, "station": None}  # from the weather model instead


def test_falls_back_to_model_when_no_station():
    sail = read_sail(SAMPLE)
    w = sail_weather(sail.points, fake_noaa({}))
    assert w["wind"]["source"] == "model" and w["wind"]["station"] is None
    assert 3.5 <= w["wind"]["avg_kn"] <= 5.3 and w["wind"]["from_text"] in ("N", "NNE")
    assert w["water"] is None


def test_survives_network_failure():
    def broken(url, params):
        raise ConnectionError("no network")

    sail = read_sail(SAMPLE)
    assert sail_weather(sail.points, broken)["wind"] is None


def test_weather_extras_labels_tacks_with_measured_wind():
    sail = read_sail(SAMPLE)
    extras = weather_extras(sail.points, fake_noaa(ALL_ANNAPOLIS))
    assert extras["wind_from_source"] == "station"
    kinds = sorted(m["type"] for m in extras["maneuvers"])
    assert kinds.count("tack") == 2 and kinds.count("gybe") == 1

    # Saved track round-trips back into points for later weather refreshes.
    doc = json.loads(track_json(sail, extras))
    assert doc["weather"]["wind"]["station"]["name"] == "Annapolis"
    points = points_from_track(doc)
    assert len(points) == len(sail.points) and points[0].time == sail.points[0].time


def test_regatta_weather_for_a_regatta_without_track():
    from sailing.sync import regatta_weather

    class Store:
        def __init__(self, rows):
            self.rows, self.updates = rows, []

        def list_regattas(self):
            return self.rows

        def update_regatta(self, rid, fields):
            self.updates.append((rid, fields))

    at = "2026-10-23T21:50:00+00:00"
    store = Store([
        {"id": "a", "name": "No time", "lat": 38.97, "lon": -76.48, "sailed_at": None},
        {"id": "b", "name": "Done", "lat": 38.97, "lon": -76.48, "sailed_at": at, "weather": {"x": 1}, "weather_for": at},
        {"id": "c", "name": "New", "lat": 38.97, "lon": -76.48, "sailed_at": at},
        {"id": "d", "name": "Time changed", "lat": 38.97, "lon": -76.48, "sailed_at": at,
         "weather": {"x": 1}, "weather_for": "2026-10-23T15:00:00+00:00"},
    ])
    assert regatta_weather(store, fake_noaa(ALL_ANNAPOLIS)) == 2
    assert [u[0] for u in store.updates] == ["c", "d"]
    fields = store.updates[0][1]
    assert fields["weather"]["wind"]["source"] == "station"
    assert fields["weather_for"] == at

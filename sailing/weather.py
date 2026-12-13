"""Wind and weather for a sail, from the measurements closest to where you sailed.

How it picks the data, in plain terms:

1. Work out the middle of the sail (the average of its GPS points).
2. Wind, air temperature and water temperature: look at NOAA's tide and
   weather stations (CO-OPS), nearest first, and use the closest one that
   actually recorded that measurement during the sail. NOAA stations log
   every 6 minutes. Each measurement can come from a different station, for
   example if the nearest station has no water thermometer.
3. Sky, rain and (if no station is close enough) wind: Open-Meteo's
   high-resolution weather model, for the grid point nearest the sail.

No API keys are needed. The sync job runs this from GitHub Actions; the
Claude sandbox can't reach these sites, so tests use saved responses.
"""

from __future__ import annotations

import logging
import math
from datetime import datetime, timedelta, timezone
from typing import Callable

from .fit_reader import TrackPoint
from .maneuvers import circular_mean

log = logging.getLogger("weather")

COOPS_STATIONS = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json"
COOPS_DATA = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"
OPEN_METEO = "https://historical-forecast-api.open-meteo.com/v1/forecast"

MAX_STATION_NM = 25  # ignore stations farther than this from the sail
STATIONS_TO_TRY = 5  # nearest stations to try for each measurement
PAD = timedelta(minutes=10)  # look a little before and after the sail

# What the weather codes mean (WMO codes, as Open-Meteo uses them).
WMO = {
    0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Overcast",
    45: "Fog", 48: "Fog", 51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle",
    56: "Freezing drizzle", 57: "Freezing drizzle", 61: "Light rain", 63: "Rain", 65: "Heavy rain",
    66: "Freezing rain", 67: "Freezing rain", 71: "Light snow", 73: "Snow", 75: "Heavy snow",
    77: "Snow grains", 80: "Light showers", 81: "Showers", 82: "Heavy showers",
    85: "Snow showers", 86: "Snow showers", 95: "Thunderstorm", 96: "Thunderstorm with hail",
    99: "Thunderstorm with hail",
}
COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]

GetJson = Callable[[str, dict], dict]


def http_get_json(url: str, params: dict) -> dict:
    import requests

    resp = requests.get(url, params=params, timeout=30, headers={"User-Agent": "sailing-data-app"})
    resp.raise_for_status()
    return resp.json()


def compass(deg: float | None) -> str | None:
    return None if deg is None else COMPASS[round(deg / 22.5) % 16]


def distance_nm(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in nautical miles."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * math.asin(math.sqrt(a)) * 3440.065


def sail_center(points: list[TrackPoint]) -> tuple[float, float]:
    return sum(p.lat for p in points) / len(points), sum(p.lon for p in points) / len(points)


def _num(v) -> float | None:
    try:
        return None if v in (None, "") else float(v)
    except (TypeError, ValueError):
        return None


def _avg(values: list[float | None]) -> float | None:
    vals = [v for v in values if v is not None]
    return sum(vals) / len(vals) if vals else None


def _r(v: float | None, nd: int = 1) -> float | None:
    return None if v is None else round(v, nd)


# NOAA CO-OPS stations


def nearby_stations(lat: float, lon: float, get_json: GetJson) -> list[dict]:
    """NOAA weather stations within MAX_STATION_NM, nearest first."""
    doc = get_json(COOPS_STATIONS, {"type": "met"})
    out = []
    for s in doc.get("stations", []):
        slat, slon = _num(s.get("lat")), _num(s.get("lng"))
        if slat is None or slon is None:
            continue
        d = distance_nm(lat, lon, slat, slon)
        if d <= MAX_STATION_NM:
            out.append({"id": str(s["id"]), "name": s.get("name"), "distance_nm": round(d, 1)})
    return sorted(out, key=lambda s: s["distance_nm"])


def coops_rows(station: str, product: str, start: datetime, end: datetime, get_json: GetJson) -> list[dict]:
    """6-minute rows for one station and product, or [] if it has none."""
    fmt = "%Y%m%d %H:%M"
    doc = get_json(
        COOPS_DATA,
        {
            "product": product,
            "station": station,
            "begin_date": (start - PAD).astimezone(timezone.utc).strftime(fmt),
            "end_date": (end + PAD).astimezone(timezone.utc).strftime(fmt),
            "time_zone": "gmt",
            "units": "english",
            "format": "json",
            "application": "sailing-data-app",
        },
    )
    return doc.get("data") or []  # "No data" comes back as {"error": {...}}


def closest_with_data(stations: list[dict], product: str, start, end, get_json: GetJson):
    """(station, rows) for the nearest station that recorded `product` during the sail."""
    for st in stations[:STATIONS_TO_TRY]:
        try:
            rows = coops_rows(st["id"], product, start, end, get_json)
        except Exception as e:  # one station failing shouldn't stop the others
            log.warning("NOAA %s %s failed: %s", st["id"], product, e)
            continue
        if rows:
            return st, rows
    return None, []


def _row_time(t: str) -> datetime:
    return datetime.strptime(t, "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)


def station_wind(station: dict, rows: list[dict], start: datetime) -> dict | None:
    samples = []
    for r in rows:
        kn, deg, gust = _num(r.get("s")), _num(r.get("d")), _num(r.get("g"))
        if kn is None or deg is None:
            continue
        samples.append([round((_row_time(r["t"]) - start).total_seconds()), round(kn, 1), round(deg), _r(gust)])
    if not samples:
        return None
    return summarize_wind(
        samples,
        source="station",
        station={"id": station["id"], "name": station["name"], "distance_nm": station["distance_nm"]},
    )


def summarize_wind(samples: list[list], source: str, station: dict | None = None) -> dict:
    """samples: [seconds from sail start, knots, from degrees, gust knots]."""
    speeds = [s[1] for s in samples]
    # Circular mean, weighted by speed: 350 and 10 average to 0, not 180,
    # and a gusty minute counts for more than a near-calm one.
    from_deg = circular_mean([s[2] for s in samples], [max(k, 0.1) for k in speeds])
    gusts = [s[3] for s in samples if s[3] is not None]
    return {
        "source": source,
        "station": station,
        "avg_kn": _r(sum(speeds) / len(speeds)),
        "min_kn": _r(min(speeds)),
        "max_kn": _r(max(speeds)),
        "gust_kn": _r(max(gusts)) if gusts else None,
        "from_deg": None if from_deg is None else round(from_deg) % 360,
        "from_text": compass(from_deg),
        "samples": samples,
    }


def station_temp(station: dict | None, rows: list[dict]) -> dict | None:
    v = _avg([_num(r.get("v")) for r in rows])
    if station is None or v is None:
        return None
    return {"f": round(v), "station": {"id": station["id"], "name": station["name"], "distance_nm": station["distance_nm"]}}


# Open-Meteo weather model


def model_weather(lat: float, lon: float, start: datetime, end: datetime, get_json: GetJson) -> dict:
    s, e = (start - PAD).astimezone(timezone.utc), (end + PAD).astimezone(timezone.utc)
    doc = get_json(
        OPEN_METEO,
        {
            "latitude": round(lat, 4),
            "longitude": round(lon, 4),
            "start_date": s.date().isoformat(),
            "end_date": e.date().isoformat(),
            "hourly": "temperature_2m,weather_code,cloud_cover,precipitation",
            "minutely_15": "wind_speed_10m,wind_direction_10m,wind_gusts_10m",
            "temperature_unit": "fahrenheit",
            "wind_speed_unit": "kn",
            "precipitation_unit": "inch",
            "timezone": "GMT",
        },
    )

    def pick(block: dict, step: timedelta) -> list[int]:
        """Indexes of the time slots that overlap the sail."""
        times = [datetime.fromisoformat(t).replace(tzinfo=timezone.utc) for t in block.get("time", [])]
        idx = [i for i, t in enumerate(times) if t + step > start and t <= end]
        if not idx and times:  # very short sail: take the nearest slot
            idx = [min(range(len(times)), key=lambda i: abs((times[i] - start).total_seconds()))]
        return idx

    hourly = doc.get("hourly") or {}
    hi = pick(hourly, timedelta(hours=1))
    col = lambda name: [hourly.get(name, [None] * (max(hi, default=0) + 1))[i] for i in hi]
    codes = [c for c in col("weather_code") if c is not None]
    code = max(codes) if codes else None  # the "worst" sky during the sail, e.g. rain over cloudy
    precip = [p for p in col("precipitation") if p is not None]

    m15 = doc.get("minutely_15") or {}
    mi = pick(m15, timedelta(minutes=15))
    samples = []
    for i in mi:
        kn, deg = m15.get("wind_speed_10m", [])[i], m15.get("wind_direction_10m", [])[i]
        gust = (m15.get("wind_gusts_10m") or [None] * (i + 1))[i]
        if kn is None or deg is None:
            continue
        t = datetime.fromisoformat(m15["time"][i]).replace(tzinfo=timezone.utc)
        samples.append([round((t - start).total_seconds()), round(kn, 1), round(deg), _r(gust)])

    return {
        "air_f": None if (a := _avg(col("temperature_2m"))) is None else round(a),
        "cloud_pct": None if (c := _avg(col("cloud_cover"))) is None else round(c),
        "precip_in": round(sum(precip), 2) if precip else None,
        "code": code,
        "summary": WMO.get(code) if code is not None else None,
        "wind": summarize_wind(samples, source="model") if samples else None,
        "grid": {"lat": doc.get("latitude"), "lon": doc.get("longitude")},
    }


def sail_weather(points: list[TrackPoint], get_json: GetJson = http_get_json) -> dict:
    """Wind and weather for a sail. Parts that can't be fetched are left as None."""
    start, end = points[0].time, points[-1].time
    lat, lon = sail_center(points)
    out: dict = {"center": [round(lat, 5), round(lon, 5)], "wind": None, "air": None, "water": None, "sky": None}

    try:
        stations = nearby_stations(lat, lon, get_json)
    except Exception as e:
        log.warning("NOAA station list failed: %s", e)
        stations = []

    st, rows = closest_with_data(stations, "wind", start, end, get_json)
    if st:
        out["wind"] = station_wind(st, rows, start)
    out["air"] = station_temp(*closest_with_data(stations, "air_temperature", start, end, get_json))
    out["water"] = station_temp(*closest_with_data(stations, "water_temperature", start, end, get_json))

    try:
        model = model_weather(lat, lon, start, end, get_json)
    except Exception as e:
        log.warning("Open-Meteo failed: %s", e)
        model = None
    if model:
        out["sky"] = {k: model[k] for k in ("summary", "code", "cloud_pct", "precip_in")}
        if out["air"] is None and model["air_f"] is not None:
            out["air"] = {"f": model["air_f"], "station": None}
        if out["wind"] is None:
            out["wind"] = model["wind"]
    return out

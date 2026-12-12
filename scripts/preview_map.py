"""Draw a sail on a map as a standalone HTML file you can open in a browser.

Usage:  python scripts/preview_map.py path/to/activity.fit [output.html] [--wind-from DEG]

The track is coloured by speed: blue is slow, red is fast. Tacks, gybes and
other big turns are marked with dots you can hover over. Pass --wind-from with
the direction the wind blew from (0 = north, 90 = east) if you know it;
otherwise it is guessed from the track.
"""

import argparse
import json
from pathlib import Path

from sailing import read_sail
from sailing.maneuvers import detect_maneuvers, estimate_wind_from

MANEUVER_STYLE = {
    "tack": ("#e6007e", "Tack"),
    "gybe": ("#ff8c00", "Gybe"),
    "turn": ("#555555", "Turn"),
    "spin": ("#7b00d4", "Full circle"),
}

TEMPLATE = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>{title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>html,body,#map{{height:100%;margin:0}}
#info{{position:absolute;top:10px;right:10px;z-index:1000;background:#fff;padding:8px 12px;
border-radius:6px;font:14px system-ui;box-shadow:0 1px 4px rgba(0,0,0,.3)}}
.dot{{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:4px}}
.wind{{display:inline-block;font-size:18px;line-height:14px}}</style></head>
<body><div id="map"></div><div id="info">{info}</div><script>
const pts = {points};
const maxKn = {max_kn};
const maneuvers = {maneuvers};
const map = L.map('map');
L.tileLayer('https://{{s}}.tile.openstreetmap.org/{{z}}/{{x}}/{{y}}.png',
  {{attribution:'&copy; OpenStreetMap contributors', maxZoom:19}}).addTo(map);
function color(kn) {{
  const t = Math.max(0, Math.min(1, kn / maxKn));
  return `hsl(${{240 - 240 * t}}, 85%, 45%)`;
}}
for (let i = 1; i < pts.length; i++) {{
  L.polyline([pts[i-1].slice(0,2), pts[i].slice(0,2)], {{color: color(pts[i][2]), weight: 4}}).addTo(map);
}}
for (const m of maneuvers) {{
  L.circleMarker([m.lat, m.lon], {{radius:8, color:'#fff', weight:2, fillColor:m.color, fillOpacity:1}})
    .bindTooltip(m.label).addTo(map);
}}
L.circleMarker(pts[0], {{radius:6, color:'green'}}).bindTooltip('Start').addTo(map);
L.circleMarker(pts[pts.length-1], {{radius:6, color:'black'}}).bindTooltip('Finish').addTo(map);
map.fitBounds(pts.map(p => p.slice(0,2)), {{padding:[30,30]}});
</script></body></html>"""


def compass(deg: float) -> str:
    names = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
    return names[round(deg / 45) % 8]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("fit_path", type=Path)
    parser.add_argument("out", type=Path, nargs="?")
    parser.add_argument("--wind-from", type=float, help="wind direction in degrees, if known")
    args = parser.parse_args()

    fit_path = args.fit_path
    out = args.out or Path("output") / f"{fit_path.stem}.html"
    sail = read_sail(fit_path)
    pts = [[round(p.lat, 6), round(p.lon, 6), round(p.speed_kn or 0, 2)] for p in sail.points]

    wind_from = args.wind_from
    wind_note = "from you"
    if wind_from is None:
        wind_from = estimate_wind_from(sail.points)
        wind_note = "guessed from track"
    maneuvers = detect_maneuvers(sail.points, wind_from=wind_from)
    marks = []
    for m in maneuvers:
        color, name = MANEUVER_STYLE[m.kind]
        side = "right" if m.turn_deg > 0 else "left"
        marks.append(
            {
                "lat": round(m.lat, 6),
                "lon": round(m.lon, 6),
                "color": color,
                "label": (
                    f"<b>{name}</b> at {m.time:%H:%M:%S}<br>"
                    f"{m.heading_before:.0f}&deg; &rarr; {m.heading_after:.0f}&deg; "
                    f"({abs(m.turn_deg):.0f}&deg; to the {side})<br>"
                    f"speed {m.speed_before_kn:.1f} &rarr; {m.min_speed_kn:.1f} &rarr; {m.speed_after_kn:.1f} kn"
                ),
            }
        )

    counts = {k: sum(m.kind == k for m in maneuvers) for k in MANEUVER_STYLE}
    legend = " &nbsp;".join(
        f'<span class="dot" style="background:{color}"></span>{counts[k]} {name.lower()}{"s" if counts[k] != 1 and k != "spin" else ""}'
        for k, (color, name) in MANEUVER_STYLE.items()
        if counts[k] or k in ("tack", "gybe")
    )
    if wind_from is None:
        wind = "Wind: unknown"
    else:
        # The arrow points the way the wind blows (opposite to where it comes from).
        wind = (
            f'Wind from {compass(wind_from)} ({wind_from:.0f}&deg;, {wind_note}) '
            f'<span class="wind" style="transform:rotate({wind_from + 90:.0f}deg)">&#10140;</span>'
        )

    minutes = (sail.duration_s or 0) / 60
    info = (
        f"<b>{sail.activity_name or 'Sail'}</b> {sail.start_time:%Y-%m-%d}<br>"
        f"{minutes:.0f} min · {(sail.distance_m or 0) / 1852:.2f} nm<br>"
        f"avg {sail.avg_speed_kn or 0:.1f} kn · max {sail.max_speed_kn or 0:.1f} kn<br>"
        f"{wind}<br>{legend}"
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        TEMPLATE.format(
            title=f"{sail.activity_name} {sail.start_time:%Y-%m-%d}",
            info=info,
            points=json.dumps(pts),
            maneuvers=json.dumps(marks),
            max_kn=max(p[2] for p in pts) or 1,
        )
    )
    print(f"Wrote {out}")
    for m in maneuvers:
        print(f"  {m.time:%H:%M:%S} {m.kind:5} {m.heading_before:3.0f} -> {m.heading_after:3.0f} ({m.turn_deg:+.0f})")


if __name__ == "__main__":
    main()

"""Draw a sail on a map as a standalone HTML file you can open in a browser.

Usage:  python scripts/preview_map.py path/to/activity.fit [output.html]

The track is coloured by speed: blue is slow, red is fast.
"""

import json
import sys
from pathlib import Path

from sailing import read_sail

TEMPLATE = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>{title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>html,body,#map{{height:100%;margin:0}}
#info{{position:absolute;top:10px;right:10px;z-index:1000;background:#fff;padding:8px 12px;
border-radius:6px;font:14px system-ui;box-shadow:0 1px 4px rgba(0,0,0,.3)}}</style></head>
<body><div id="map"></div><div id="info">{info}</div><script>
const pts = {points};
const maxKn = {max_kn};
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
L.circleMarker(pts[0], {{radius:6, color:'green'}}).bindTooltip('Start').addTo(map);
L.circleMarker(pts[pts.length-1], {{radius:6, color:'black'}}).bindTooltip('Finish').addTo(map);
map.fitBounds(pts.map(p => p.slice(0,2)), {{padding:[30,30]}});
</script></body></html>"""


def main() -> None:
    fit_path = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("output") / f"{fit_path.stem}.html"
    sail = read_sail(fit_path)
    pts = [[round(p.lat, 6), round(p.lon, 6), round(p.speed_kn or 0, 2)] for p in sail.points]
    minutes = (sail.duration_s or 0) / 60
    info = (
        f"<b>{sail.activity_name or 'Sail'}</b> {sail.start_time:%Y-%m-%d}<br>"
        f"{minutes:.0f} min · {(sail.distance_m or 0) / 1852:.2f} nm<br>"
        f"avg {sail.avg_speed_kn or 0:.1f} kn · max {sail.max_speed_kn or 0:.1f} kn"
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        TEMPLATE.format(
            title=f"{sail.activity_name} {sail.start_time:%Y-%m-%d}",
            info=info,
            points=json.dumps(pts),
            max_kn=max(p[2] for p in pts) or 1,
        )
    )
    print(f"Wrote {out}")


if __name__ == "__main__":
    main()

"""Draw a sail on a map as a standalone HTML file you can open in a browser.

Usage:  python scripts/preview_map.py path/to/activity.fit [output.html]

The track is coloured by speed: blue is slow, red is fast, blending smoothly
in between. Under the map is a
timeline of speed over ground (SOG) for the whole sail. Hover or drag on it to
see the speed at that moment and where the boat was on the map (a small
boat icon pointing the way it was heading). The settings
above the timeline switch units (knots, mph, km/h) and smoothing.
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
<style>
:root{{--surface:#fff;--text:#191919;--text2:#666;--grid:#e7e7e7;--axis:#c2c2c2;--line:#257de0}}
@media (prefers-color-scheme: dark){{
  :root{{--surface:#191919;--text:#efefef;--text2:#9c9c9c;--grid:#303030;--axis:#474747;--line:#338ced}}
}}
html,body{{height:100%;margin:0;font:14px system-ui,sans-serif;color:var(--text);background:var(--surface)}}
body{{display:flex;flex-direction:column}}
#map{{flex:1;min-height:200px}}
#info{{position:absolute;top:10px;right:10px;z-index:1000;background:#fff;color:#191919;padding:8px 12px;
border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.3)}}
#timeline{{flex:0 0 auto;padding:6px 12px 8px;border-top:1px solid var(--axis);background:var(--surface)}}
#tl-bar{{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:2px}}
#tl-bar b{{font-weight:600}}
#tl-bar label{{color:var(--text2)}}
#tl-bar select{{font:inherit;color:var(--text);background:var(--surface);border:1px solid var(--axis);border-radius:4px;padding:1px 4px}}
#tl-readout{{margin-left:auto;font-variant-numeric:tabular-nums;color:var(--text2);min-height:1.2em}}
#tl-wrap{{position:relative;height:130px;touch-action:none;cursor:crosshair}}
#tl-canvas{{width:100%;height:100%;display:block}}
</style></head>
<body><div id="map"></div><div id="info">{info}</div>
<div id="timeline">
  <div id="tl-bar">
    <b>Speed over ground <span id="tl-unit" style="font-weight:400;color:var(--text2)"></span></b>
    <label>Units <select id="tl-units">
      <option value="kn">knots</option><option value="mph">mph</option><option value="kmh">km/h</option>
    </select></label>
    <label>Smoothing <select id="tl-smooth">
      <option value="1">off</option><option value="5" selected>5 s</option>
      <option value="15">15 s</option><option value="30">30 s</option>
    </select></label>
    <span id="tl-readout"></span>
  </div>
  <div id="tl-wrap"><canvas id="tl-canvas" aria-label="Speed over ground over time"></canvas></div>
</div>
<script>
// Each point: [lat, lon, speed in knots, seconds since start, heading in degrees or null]
const pts = {points};
const startMs = {start_ms};

// ---- Map ----
const map = L.map('map');
L.tileLayer('https://{{s}}.tile.openstreetmap.org/{{z}}/{{x}}/{{y}}.png',
  {{attribution:'&copy; OpenStreetMap contributors', maxZoom:19}}).addTo(map);
// Track colour: slow = blue, through teal, green and yellow, to fast = red.
// Colours blend smoothly between these stops, and the speed behind them is
// averaged over at least 10 seconds so GPS jitter doesn't make it flicker.
const STOPS = [[43,108,216], [31,179,196], [92,207,90], [242,194,48], [232,83,43]];
const BINS = 40;  // enough steps to look continuous, few enough to keep the map fast
function color(t) {{
  t = Math.max(0, Math.min(1, t)) * (STOPS.length - 1);
  const i = Math.min(Math.floor(t), STOPS.length - 2), f = t - i;
  const c = STOPS[i].map((v, k) => Math.round(v + (STOPS[i+1][k] - v) * f));
  return `rgb(${{c.join(',')}})`;
}}
const trackLayer = L.layerGroup().addTo(map);
function drawTrack(kn) {{
  trackLayer.clearLayers();
  const top = Math.max(...kn) || 1;
  const bin = v => Math.round(v / top * BINS);
  // Join neighbouring seconds that share a colour into one line.
  let run = [pts[0].slice(0,2)], b = bin(kn[0]);
  for (let i = 1; i < pts.length; i++) {{
    run.push(pts[i].slice(0,2));
    const nb = i + 1 < pts.length ? bin(kn[i+1]) : null;
    if (nb !== b) {{
      L.polyline(run, {{color: color(b / BINS), weight: 4, lineCap: 'round', lineJoin: 'round'}}).addTo(trackLayer);
      run = [pts[i].slice(0,2)]; b = nb;
    }}
  }}
}}
L.circleMarker(pts[0].slice(0,2), {{radius:6, color:'green'}}).bindTooltip('Start').addTo(map);
L.circleMarker(pts[pts.length-1].slice(0,2), {{radius:6, color:'black'}}).bindTooltip('Finish').addTo(map);
map.fitBounds(pts.map(p => p.slice(0,2)), {{padding:[30,30]}});
// Top-down boat that points the way the boat was heading. Where the watch
// was too slow to give a heading, keep the last known one.
const headings = [];
for (let i = 0, last = 0; i < pts.length; i++) headings.push(last = pts[i][4] ?? last);
const boatIcon = L.divIcon({{
  className: '', iconSize: [18, 30], iconAnchor: [9, 15],
  html: '<svg id="boat-svg" width="18" height="30" viewBox="0 0 18 30" style="overflow:visible;filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))">' +
        '<path d="M9 1 C14 7 16 15 15 29 L3 29 C2 15 4 7 9 1 Z" fill="#191919" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>' +
        '<line x1="9" y1="9" x2="9" y2="24" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/></svg>'
}});
const boat = L.marker(pts[0].slice(0,2), {{icon: boatIcon, interactive: false, zIndexOffset: 1000}});

// ---- Speed timeline ----
const UNITS = {{kn: [1, 'kn'], mph: [1.150779, 'mph'], kmh: [1.852, 'km/h']}};
const GAP_S = 10;  // break the line where the watch lost GPS for longer than this
const unitsEl = document.getElementById('tl-units');
const smoothEl = document.getElementById('tl-smooth');
const readout = document.getElementById('tl-readout');
const wrap = document.getElementById('tl-wrap');
const canvas = document.getElementById('tl-canvas');
const ctx = canvas.getContext('2d');
const totalS = pts[pts.length-1][3] || 1;
let speeds = [], hover = null;

try {{
  const saved = JSON.parse(localStorage.getItem('sogTimeline') || '{{}}');
  if (saved.units in UNITS) unitsEl.value = saved.units;
  if ([...smoothEl.options].some(o => o.value === saved.smooth)) smoothEl.value = saved.smooth;
}} catch (e) {{}}

// Average over a window of N seconds centred on each point (time-based, so
// missing seconds don't skew it).
function smooth(windowS) {{
  if (windowS <= 1) return pts.map(p => p[2]);
  const half = windowS / 2, out = new Array(pts.length);
  let lo = 0, hi = 0, sum = 0;
  for (let i = 0; i < pts.length; i++) {{
    const t = pts[i][3];
    while (hi < pts.length && pts[hi][3] <= t + half) sum += pts[hi++][2];
    while (pts[lo][3] < t - half) sum -= pts[lo++][2];
    out[i] = sum / (hi - lo);
  }}
  return out;
}}

function css(name) {{ return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }}
function niceStep(max) {{
  const raw = max / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  return [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
}}
function fmtElapsed(s) {{
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  return h ? `${{h}}:${{String(m).padStart(2,'0')}}:${{String(sec).padStart(2,'0')}}` : `${{m}}:${{String(sec).padStart(2,'0')}}`;
}}
function fmtClock(s) {{
  return new Date(startMs + s * 1000).toLocaleTimeString([], {{hour:'numeric', minute:'2-digit'}});
}}

const PAD = {{l: 34, r: 10, t: 8, b: 20}};
let geom = null;

function draw() {{
  const dpr = window.devicePixelRatio || 1;
  const w = wrap.clientWidth, h = wrap.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const [factor, label] = UNITS[unitsEl.value];
  document.getElementById('tl-unit').textContent = `(${{label}})`;
  const vals = speeds.map(v => v * factor);
  const step = niceStep(Math.max(...vals, 0.5));
  const yMax = Math.ceil(Math.max(...vals, 0.5) / step) * step;
  const pw = w - PAD.l - PAD.r, ph = h - PAD.t - PAD.b;
  const x = s => PAD.l + s / totalS * pw;
  const y = v => PAD.t + ph - v / yMax * ph;
  geom = {{x, pw}};

  ctx.font = '11px system-ui, sans-serif';
  ctx.lineWidth = 1;
  // Horizontal gridlines + y labels
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let v = 0; v <= yMax + 1e-9; v += step) {{
    ctx.strokeStyle = v === 0 ? css('--axis') : css('--grid');
    ctx.beginPath(); ctx.moveTo(PAD.l, Math.round(y(v)) + .5); ctx.lineTo(w - PAD.r, Math.round(y(v)) + .5); ctx.stroke();
    ctx.fillStyle = css('--text2');
    ctx.fillText(+v.toFixed(2), PAD.l - 4, y(v));
  }}
  // Time labels along the bottom (elapsed minutes)
  const tStep = [60, 120, 300, 600, 900, 1800, 3600, 7200].find(s => totalS / s <= Math.max(2, pw / 80)) || 7200;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let s = 0; s <= totalS; s += tStep) ctx.fillText(fmtElapsed(s), x(s), h - PAD.b + 5);

  // Speed line, broken where GPS was lost
  ctx.strokeStyle = css('--line'); ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {{
    const gap = i === 0 || pts[i][3] - pts[i-1][3] > GAP_S;
    (gap ? ctx.moveTo : ctx.lineTo).call(ctx, x(pts[i][3]), y(vals[i]));
  }}
  ctx.stroke();

  // Crosshair
  if (hover !== null) {{
    const px = x(pts[hover][3]), py = y(vals[hover]);
    ctx.strokeStyle = css('--text2'); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(Math.round(px) + .5, PAD.t); ctx.lineTo(Math.round(px) + .5, PAD.t + ph); ctx.stroke();
    ctx.fillStyle = css('--line'); ctx.strokeStyle = css('--surface'); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(px, py, 4.5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
    readout.innerHTML = `<b style="color:var(--text)">${{vals[hover].toFixed(1)}} ${{label}}</b> · ${{fmtElapsed(pts[hover][3])}} into the sail · ${{fmtClock(pts[hover][3])}}`;
  }} else {{
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    readout.textContent = `avg ${{avg.toFixed(1)}} · max ${{Math.max(...vals).toFixed(1)}} ${{label}} · hover to explore`;
  }}
}}

function nearest(clientX) {{
  const r = canvas.getBoundingClientRect();
  const s = Math.max(0, Math.min(totalS, (clientX - r.left - PAD.l) / geom.pw * totalS));
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {{ const mid = (lo + hi) >> 1; if (pts[mid][3] < s) lo = mid; else hi = mid; }}
  return s - pts[lo][3] <= pts[hi][3] - s ? lo : hi;
}}
function setHover(i) {{
  hover = i;
  if (i === null) boat.remove();
  else {{
    boat.setLatLng(pts[i].slice(0, 2)).addTo(map);
    const svg = document.getElementById('boat-svg');
    if (svg) svg.style.transform = `rotate(${{headings[i]}}deg)`;
  }}
  draw();
}}
wrap.addEventListener('pointermove', e => setHover(nearest(e.clientX)));
wrap.addEventListener('pointerdown', e => setHover(nearest(e.clientX)));
wrap.addEventListener('pointerleave', e => {{ if (e.pointerType === 'mouse') setHover(null); }});

function update() {{
  speeds = smooth(+smoothEl.value);
  drawTrack(smooth(Math.max(10, +smoothEl.value)));
  try {{ localStorage.setItem('sogTimeline', JSON.stringify({{units: unitsEl.value, smooth: smoothEl.value}})); }} catch (e) {{}}
  draw();
}}
unitsEl.addEventListener('change', update);
smoothEl.addEventListener('change', update);
new ResizeObserver(() => {{ draw(); map.invalidateSize(); }}).observe(wrap);
update();
</script></body></html>"""


def build_html(fit_path: Path) -> str:
    """Return the map + speed timeline page for one .FIT file."""
    sail = read_sail(fit_path)
    t0 = sail.points[0].time
    pts = [
        [
            round(p.lat, 6),
            round(p.lon, 6),
            round(p.speed_kn or 0, 2),
            round((p.time - t0).total_seconds(), 1),
            None if p.heading_deg is None else round(p.heading_deg),
        ]
        for p in sail.points
    ]
    minutes = (sail.duration_s or 0) / 60
    info = (
        f"<b>{sail.activity_name or 'Sail'}</b> {sail.start_time:%Y-%m-%d}<br>"
        f"{minutes:.0f} min · {(sail.distance_m or 0) / 1852:.2f} nm<br>"
        f"avg {sail.avg_speed_kn or 0:.1f} kn · max {sail.max_speed_kn or 0:.1f} kn"
    )
    return TEMPLATE.format(
        title=f"{sail.activity_name} {sail.start_time:%Y-%m-%d}",
        info=info,
        points=json.dumps(pts),
        start_ms=int(t0.timestamp() * 1000),
    )


def main() -> None:
    fit_path = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("output") / f"{fit_path.stem}.html"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(build_html(fit_path))
    print(f"Wrote {out}")


if __name__ == "__main__":
    main()

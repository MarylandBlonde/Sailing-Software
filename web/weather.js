// Wind and weather for a sail, plus its tacks and gybes on the map.
//
// The sync job saves track.weather (closest NOAA station / weather model),
// track.wind_from and track.maneuvers. This module listens for app.js's
// "sail-loaded" event and draws:
//   - the weather button in the top-right corner of the map. It shows the
//     sky (sun, cloud, rain...) and a wind arrow. Tap it to open a small card with the air
//     temperature, wind (arrow points the way the wind blows) and gusts.
//   - a small T (tack) or G (gybe) marker on the course for each maneuver

const MARK = { tack: ["T", "#7b3fd1", "Tack"], gybe: ["G", "#d1495b", "Gybe"] };

let layer = null;

document.addEventListener("sail-loaded", (e) => {
  const { track, map } = e.detail;
  renderWeatherButton(document.getElementById("wx"), track);
  drawOnMap(map, track);
});

const fmtKn = (v) => (v == null ? "?" : v.toFixed(1));

export function windText(wind) {
  if (!wind) return null;
  let s = `${fmtKn(wind.avg_kn)} kn from ${wind.from_text ?? "?"}`;
  if (wind.from_deg != null) s += ` (${wind.from_deg}°)`;
  if (wind.gust_kn != null) s += `, gusts ${fmtKn(wind.gust_kn)}`;
  return s;
}

export function sourceText(part) {
  if (!part) return "";
  if (part.station) return `${part.station.name} station, ${part.station.distance_nm} nm away`;
  return "weather model";
}

// Which picture to show for the sky. `code` is the WMO weather code from
// Open-Meteo (0 clear ... 3 overcast, 45 fog, 51-67 and 80-82 rain, 71-77 and
// 85-86 snow, 95+ thunderstorm).
export function skyKind(sky) {
  if (!sky) return "unknown";
  const c = sky.code;
  if (c != null) {
    if (c >= 95) return "storm";
    if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) return "rain";
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return "snow";
    if (c === 45 || c === 48) return "fog";
    if (c === 3) return "cloud";
    if (c === 2) return "partly";
    return "sun";
  }
  if (sky.precip_in) return "rain";
  if (sky.cloud_pct == null) return "unknown";
  return sky.cloud_pct < 25 ? "sun" : sky.cloud_pct < 70 ? "partly" : "cloud";
}

const SUN = '<circle cx="12" cy="12" r="4.2" fill="#f2b630"/><g stroke="#f2b630" stroke-width="2" stroke-linecap="round">' +
  [0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<line x1="12" y1="2.5" x2="12" y2="4.8" transform="rotate(${a} 12 12)"/>`).join("") + "</g>";
const CLOUD = (dx = 0, dy = 0) =>
  `<path transform="translate(${dx} ${dy})" d="M7.5 19h9.2a3.8 3.8 0 0 0 .3-7.6 5.2 5.2 0 0 0-9.9 1.1A3.3 3.3 0 0 0 7.5 19z" fill="#e9eef3" stroke="#7d8b99" stroke-width="1.5" stroke-linejoin="round"/>`;
const ICONS = {
  sun: SUN,
  partly: `<g transform="translate(-3 -3) scale(.85)">${SUN}</g>${CLOUD(1.5, 1)}`,
  cloud: CLOUD(0, -1),
  fog: CLOUD(0, -4) + '<g stroke="#7d8b99" stroke-width="1.6" stroke-linecap="round"><line x1="5" y1="19" x2="19" y2="19"/><line x1="7" y1="22" x2="17" y2="22"/></g>',
  rain: CLOUD(0, -4) + '<g stroke="#2b7bd6" stroke-width="1.8" stroke-linecap="round"><line x1="9" y1="18" x2="8" y2="21.5"/><line x1="13" y1="18" x2="12" y2="21.5"/><line x1="17" y1="18" x2="16" y2="21.5"/></g>',
  snow: CLOUD(0, -4) + '<g fill="#7aa7d6"><circle cx="9" cy="19.5" r="1.2"/><circle cx="13" cy="21" r="1.2"/><circle cx="16.5" cy="19.5" r="1.2"/></g>',
  storm: CLOUD(0, -4) + '<path d="M13 16l-3 4h3l-1.5 3.5" fill="none" stroke="#f2b630" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  unknown: CLOUD(0, -1),
};
const icon = (kind, size = 26) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${ICONS[kind] || ICONS.unknown}</svg>`;

// The arrow is drawn pointing down (south), which is the way a north wind
// blows, so rotating it by the "from" direction makes it point downwind.
const windArrow = (fromDeg) =>
  `<svg class="wx-wind" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" style="transform:rotate(${fromDeg ?? 0}deg)">` +
  '<path d="M12 3v16M6.5 13.5L12 20l5.5-6.5" fill="none" stroke="#0b3d5c" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// Wind direction at `t` seconds into the sail: a blend of the station readings
// within 9 minutes, nearer ones counting more (the same rule the sync uses to
// label tacks and gybes). Falls back to the sail's average.
const WIND_WINDOW_S = 9 * 60;
export function windAt(wind, t) {
  if (!wind) return null;
  let x = 0, y = 0;
  for (const [st, , deg] of wind.samples || []) {
    const w = 1 - Math.abs(t - st) / WIND_WINDOW_S;
    if (deg == null || w <= 0) continue;
    x += w * Math.sin((deg * Math.PI) / 180);
    y += w * Math.cos((deg * Math.PI) / 180);
  }
  if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9) return wind.from_deg ?? null;
  return Math.round(((Math.atan2(x, y) * 180) / Math.PI + 360) % 360);
}

// While scrubbing the speed timeline, turn the wind arrows to the wind at that
// moment; when the scrubber is let go, go back to the average for the sail.
let currentWind = null;
document.addEventListener("timeline-hover", (e) => {
  if (!currentWind || currentWind.from_deg == null) return;
  const t = e.detail && e.detail.t;
  const deg = t == null ? currentWind.from_deg : windAt(currentWind, t);
  for (const svg of document.querySelectorAll("svg.wx-wind")) svg.style.transform = `rotate(${deg}deg)`;
});

function renderWeatherButton(btn, track) {
  currentWind = (track.weather && track.weather.wind) || null;
  const w = track.weather;
  btn.hidden = false;
  const kind = skyKind(w && w.sky);
  const rows = [];
  if (w && w.air) rows.push([icon(kind, 22), `${Math.round(w.air.f)}°F`, "air"]);
  if (w && w.wind) {
    rows.push([w.wind.from_deg != null ? windArrow(w.wind.from_deg) : "", `${fmtKn(w.wind.avg_kn)} kts`, w.wind.from_text ? `from ${w.wind.from_text}` : "wind"]);
    if (w.wind.gust_kn != null) rows.push(["", `${fmtKn(w.wind.gust_kn)} kts`, "gusts"]);
  }
  const body = rows.length
    ? rows.map(([ic, v, k]) => `<div class="wx-row"><span class="wx-ic">${ic}</span><b>${v}</b><span class="wx-k">${k}</span></div>`).join("")
    : `<div class="wx-none">No weather saved for this sail yet.</div>`;
  // Closed, the button shows the sky picture and, when the wind direction is
  // known, a wind arrow next to it.
  const closedArrow = w && w.wind && w.wind.from_deg != null ? `<span class="wx-arrow">${windArrow(w.wind.from_deg)}</span>` : "";
  btn.classList.toggle("has-arrow", !!closedArrow);
  btn.innerHTML = `<span class="wx-icon">${icon(kind)}${closedArrow}</span><span class="wx-body">${body}</span>`;
  btn.title = w && w.wind ? windText(w.wind) : "Weather";
  setOpen(btn, btn.getAttribute("aria-expanded") === "true");
  btn.onclick = () => setOpen(btn, btn.getAttribute("aria-expanded") !== "true");
}

function setOpen(btn, open) {
  btn.setAttribute("aria-expanded", open);
  btn.classList.toggle("open", open);
}

// Tack and gybe marks: an on/off button (remembered), and small dots when
// zoomed out so a practice with dozens of turns doesn't bury the track.
const MARKS_KEY = "sails.marks.v1";
const SMALL_BELOW_ZOOM = 16;
const marksOn = () => localStorage.getItem(MARKS_KEY) !== "off";
let marksMap = null;

function showMarks() {
  if (!layer || !marksMap) return;
  if (marksOn()) layer.addTo(marksMap);
  else layer.remove();
  const btn = document.getElementById("marks-btn");
  if (btn) {
    btn.classList.toggle("on", marksOn());
    btn.setAttribute("aria-pressed", marksOn());
    btn.setAttribute("aria-label", marksOn() ? "Hide tack and gybe marks" : "Show tack and gybe marks");
  }
}

function sizeMarks() {
  if (marksMap) marksMap.getContainer().classList.toggle("mv-small", marksMap.getZoom() < SMALL_BELOW_ZOOM);
}

const marksBtn = document.getElementById("marks-btn");
if (marksBtn) {
  marksBtn.onclick = () => {
    localStorage.setItem(MARKS_KEY, marksOn() ? "off" : "on");
    showMarks();
  };
}

function drawOnMap(map, track) {
  if (layer) layer.remove();
  layer = L.layerGroup();
  if (marksMap !== map) {
    marksMap = map;
    map.on("zoomend", sizeMarks);
  }

  for (const m of track.maneuvers || []) {
    const mark = MARK[m.type];
    if (!mark) continue; // plain turns and spins aren't marked
    const [letter, color, label] = mark;
    L.marker([m.lat, m.lon], {
      icon: L.divIcon({ className: "mv-icon", html: `<span style="background:${color}">${letter}</span>`, iconSize: [20, 20] }),
    })
      .bindTooltip(`${label} · ${Math.abs(m.turn)}° to ${m.turn > 0 ? "starboard" : "port"}`)
      .addTo(layer);
  }
  if (marksBtn) marksBtn.hidden = layer.getLayers().length === 0;
  showMarks();
  sizeMarks();
}

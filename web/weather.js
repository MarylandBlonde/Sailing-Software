// Wind and weather for a sail, plus its tacks and gybes on the map.
//
// The sync job saves track.weather (closest NOAA station / weather model),
// track.wind_from and track.maneuvers. This module listens for app.js's
// "sail-loaded" event and draws:
//   - a conditions strip under the stats (wind, gusts, air/water temp, sky)
//   - a wind arrow in the map corner, pointing the way the wind blows
//   - a small T (tack) or G (gybe) marker on the course for each maneuver

const MARK = { tack: ["T", "#7b3fd1", "Tack"], gybe: ["G", "#d1495b", "Gybe"] };

let layer = null;
let arrow = null;

document.addEventListener("sail-loaded", (e) => {
  const { track, map } = e.detail;
  renderConditions(document.getElementById("conditions"), track);
  drawOnMap(map, track);
});

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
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

function renderConditions(el, track) {
  const w = track.weather;
  if (!w) {
    el.innerHTML = `<div class="cond-none">No wind or weather saved for this sail yet.</div>`;
    return;
  }
  const rows = [];
  if (w.wind) {
    rows.push(["Wind", windText(w.wind), sourceText(w.wind)]);
  }
  const temps = [];
  if (w.air) temps.push(`air ${w.air.f}°F`);
  if (w.water) temps.push(`water ${w.water.f}°F`);
  if (temps.length) {
    const a = w.air && sourceText(w.air), b = w.water && sourceText(w.water);
    const src = a && b && a !== b ? `air: ${a}; water: ${b}` : a || b;
    rows.push(["Temp", temps.join(", "), src]);
  }
  if (w.sky && w.sky.summary) {
    const extra = w.sky.precip_in ? `, ${w.sky.precip_in}" rain` : "";
    rows.push(["Sky", w.sky.summary + extra, w.sky.cloud_pct != null ? `${w.sky.cloud_pct}% cloud` : ""]);
  }
  const counts = { tack: 0, gybe: 0 };
  for (const m of track.maneuvers || []) if (m.type in counts) counts[m.type]++;
  if (track.maneuvers) rows.push(["Moves", `${plural(counts.tack, "tack")}, ${plural(counts.gybe, "gybe")}`, track.wind_from_source === "guessed" ? "wind direction guessed" : ""]);

  el.replaceChildren(
    ...rows.map(([k, v, src]) => {
      const div = document.createElement("div");
      div.className = "cond-row";
      div.innerHTML = `<span class="cond-k"></span><span class="cond-v"></span><span class="cond-src"></span>`;
      div.querySelector(".cond-k").textContent = k;
      div.querySelector(".cond-v").textContent = v;
      div.querySelector(".cond-src").textContent = src;
      return div;
    })
  );
}

function drawOnMap(map, track) {
  if (layer) layer.remove();
  if (arrow) arrow.remove();
  layer = L.layerGroup().addTo(map);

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

  const wind = track.weather && track.weather.wind;
  if (wind && wind.from_deg != null) {
    const Arrow = L.Control.extend({
      onAdd() {
        const div = L.DomUtil.create("div", "wind-arrow");
        // The arrow is drawn pointing down (south), which is the way a north
        // wind blows, so rotating it by the "from" direction makes it point downwind.
        div.innerHTML = `<svg viewBox="0 0 40 40" width="40" height="40" style="transform:rotate(${wind.from_deg}deg)">
            <path d="M20 4 L20 30 M12 22 L20 32 L28 22" fill="none" stroke="#0b3d5c" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <div>${fmtKn(wind.avg_kn)} kn</div>`;
        div.title = `Wind from ${wind.from_text}`;
        return div;
      },
    });
    arrow = new Arrow({ position: "topright" }).addTo(map);
  }
}

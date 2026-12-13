// Speed over ground (SOG) timeline under the map, plus a little boat on the
// map that shows where you were and which way you were pointing.
//
// app.js fires a "sail-loaded" event with { sail, track, map } once a sail is
// on screen; track.points is [[seconds, lat, lon, knots, heading], ...].
// This module draws into <div id="timeline">.

const UNITS = { kn: [1, "kn"], mph: [1.150779, "mph"], kmh: [1.852, "km/h"] };
const SMOOTHING = [["1", "off"], ["5", "5 s"], ["15", "15 s"], ["30", "30 s"]];
const GAP_S = 10; // break the line where the watch lost GPS for longer than this
const PAD = { l: 30, r: 8, t: 8, b: 20 };
const STORE = "sogTimeline";

let cleanup = null;

document.addEventListener("sail-loaded", (e) => {
  if (cleanup) cleanup();
  cleanup = render(document.getElementById("timeline"), e.detail.track.points, e.detail.map);
});

// Average speed over a window of N seconds centred on each point. Time-based,
// so missing seconds don't skew it.
export function smoothSpeeds(points, windowS) {
  const kn = points.map((p) => p[3] ?? 0);
  if (windowS <= 1) return kn;
  const half = windowS / 2, out = new Array(points.length);
  let lo = 0, hi = 0, sum = 0;
  for (let i = 0; i < points.length; i++) {
    const t = points[i][0];
    while (hi < points.length && points[hi][0] <= t + half) sum += kn[hi++];
    while (points[lo][0] < t - half) sum -= kn[lo++];
    out[i] = Math.max(0, sum / (hi - lo));  // running sums can drift a hair below 0, which shows as "-0.0"
  }
  return out;
}

function render(root, points, map) {
  if (!root || !points?.length) return () => {};
  const off = new AbortController();
  const sig = { signal: off.signal };

  root.innerHTML = `
    <div class="tl-bar">
      <b>Speed <span class="tl-unit"></span></b>
      <select class="tl-units" aria-label="Units">
        <option value="kn">knots</option><option value="mph">mph</option><option value="kmh">km/h</option>
      </select>
      <select class="tl-smooth" aria-label="Smoothing">
        ${SMOOTHING.map(([v, l]) => `<option value="${v}">${v === "1" ? "no smoothing" : `smooth ${l}`}</option>`).join("")}
      </select>
    </div>
    <div class="tl-readout"></div>
    <div class="tl-wrap"><canvas aria-label="Speed over ground over time"></canvas></div>`;
  const q = (s) => root.querySelector(s);
  const unitsEl = q(".tl-units"), smoothEl = q(".tl-smooth"), readout = q(".tl-readout");
  const wrap = q(".tl-wrap"), canvas = q("canvas"), ctx = canvas.getContext("2d");
  const totalS = points[points.length - 1][0] - points[0][0] || 1;
  const t0 = points[0][0];

  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "{}");
    if (saved.units in UNITS) unitsEl.value = saved.units;
    smoothEl.value = SMOOTHING.some(([v]) => v === saved.smooth) ? saved.smooth : "5";
  } catch { smoothEl.value = "5"; }

  // Heading for the boat: where the watch was too slow to give one, keep the last known.
  const headings = [];
  for (let i = 0, last = 0; i < points.length; i++) headings.push((last = points[i][4] ?? last));
  const boat = L.marker([points[0][1], points[0][2]], {
    interactive: false,
    zIndexOffset: 1000,
    icon: L.divIcon({
      className: "", iconSize: [18, 30], iconAnchor: [9, 15],
      html:
        '<svg class="tl-boat" width="18" height="30" viewBox="0 0 18 30">' +
        '<path d="M9 1 C14 7 16 15 15 29 L3 29 C2 15 4 7 9 1 Z" fill="#1b2733" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>' +
        '<line x1="9" y1="9" x2="9" y2="24" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/></svg>',
    }),
  });

  let speeds = [], hover = null, geom = null;
  const css = (n) => getComputedStyle(root).getPropertyValue(n).trim();
  const niceStep = (max) => {
    const raw = max / 3, mag = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  };
  const fmtElapsed = (s) => {
    s = Math.round(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
  };

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const w = wrap.clientWidth, h = wrap.clientHeight;
    if (!w || !h) return;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const [factor, label] = UNITS[unitsEl.value];
    q(".tl-unit").textContent = `(${label})`;
    const vals = speeds.map((v) => v * factor);
    const top = Math.max(...vals, 0.5), step = niceStep(top), yMax = Math.ceil(top / step) * step;
    const pw = w - PAD.l - PAD.r, ph = h - PAD.t - PAD.b;
    const x = (s) => PAD.l + ((s - t0) / totalS) * pw;
    const y = (v) => PAD.t + ph - (v / yMax) * ph;
    geom = { pw };

    ctx.font = "11px system-ui, sans-serif";
    ctx.lineWidth = 1;
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (let v = 0; v <= yMax + 1e-9; v += step) {
      ctx.strokeStyle = css(v === 0 ? "--tl-axis" : "--tl-grid");
      ctx.beginPath(); ctx.moveTo(PAD.l, Math.round(y(v)) + 0.5); ctx.lineTo(w - PAD.r, Math.round(y(v)) + 0.5); ctx.stroke();
      ctx.fillStyle = css("--tl-text2");
      ctx.fillText(+v.toFixed(2), PAD.l - 4, y(v));
    }
    const tStep = [60, 120, 300, 600, 900, 1800, 3600, 7200].find((s) => totalS / s <= Math.max(2, pw / 70)) || 7200;
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (let s = 0; s <= totalS; s += tStep) ctx.fillText(fmtElapsed(s), x(t0 + s), h - PAD.b + 5);

    ctx.strokeStyle = css("--tl-line"); ctx.lineWidth = 2; ctx.lineJoin = "round";
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const gap = i === 0 || points[i][0] - points[i - 1][0] > GAP_S;
      gap ? ctx.moveTo(x(points[i][0]), y(vals[i])) : ctx.lineTo(x(points[i][0]), y(vals[i]));
    }
    ctx.stroke();

    if (hover !== null) {
      const px = x(points[hover][0]), py = y(vals[hover]);
      ctx.strokeStyle = css("--tl-text2"); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(px) + 0.5, PAD.t); ctx.lineTo(Math.round(px) + 0.5, PAD.t + ph); ctx.stroke();
      ctx.fillStyle = css("--tl-line"); ctx.strokeStyle = css("--tl-surface"); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px, py, 4.5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      readout.innerHTML = `<b>${vals[hover].toFixed(1)} ${label}</b> · ${fmtElapsed(points[hover][0] - t0)} in`;
    } else {
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      readout.textContent = `avg ${avg.toFixed(1)} · max ${Math.max(...vals).toFixed(1)} ${label} · touch the chart to explore`;
    }
  }

  function nearest(clientX) {
    const r = canvas.getBoundingClientRect();
    const s = t0 + Math.max(0, Math.min(totalS, ((clientX - r.left - PAD.l) / geom.pw) * totalS));
    let lo = 0, hi = points.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid][0] < s) lo = mid; else hi = mid; }
    return s - points[lo][0] <= points[hi][0] - s ? lo : hi;
  }
  function setHover(i) {
    hover = i;
    if (i === null) boat.remove();
    else {
      boat.setLatLng([points[i][1], points[i][2]]).addTo(map);
      const svg = boat.getElement()?.querySelector(".tl-boat");
      if (svg) svg.style.transform = `rotate(${headings[i]}deg)`;
    }
    draw();
  }
  function update() {
    speeds = smoothSpeeds(points, +smoothEl.value);
    try { localStorage.setItem(STORE, JSON.stringify({ units: unitsEl.value, smooth: smoothEl.value })); } catch {}
    draw();
  }

  wrap.addEventListener("pointermove", (e) => setHover(nearest(e.clientX)), sig);
  wrap.addEventListener("pointerdown", (e) => setHover(nearest(e.clientX)), sig);
  wrap.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") setHover(null); }, sig);
  unitsEl.addEventListener("change", update, sig);
  smoothEl.addEventListener("change", update, sig);
  const ro = new ResizeObserver(() => draw());
  ro.observe(wrap);
  update();

  return () => { off.abort(); ro.disconnect(); boat.remove(); };
}

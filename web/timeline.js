// Speed over ground (SOG) timeline under the map, plus a little boat on the
// map that shows where you were and which way you were pointing.
//
// app.js fires a "sail-loaded" event with { sail, track, map } once a sail is
// on screen; track.points is [[seconds, lat, lon, knots, heading], ...].
// This module draws into <div id="timeline">.

// 5 s smoothing irons out GPS jitter but keeps the few-second speed dip
// through a dinghy tack or gybe visible; longer windows blur it away.
const SMOOTH_S = 5;
const GAP_S = 10; // break the line where the watch lost GPS for longer than this
const PAD = { l: 30, r: 8, t: 8, b: 20 };

let cleanup = null;

document.addEventListener("sail-loaded", (e) => {
  if (cleanup) cleanup();
  cleanup = render(document.getElementById("timeline"), e.detail.track.points, e.detail.map, e.detail.canEdit, e.detail.track.pauses || [], e.detail.bands, e.detail.canMark);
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

// canEdit: drag across the chart with the mouse to pick a stretch, then the
// trash button asks app.js (a "trim-request" event) to cut it out.
// canMark (a regatta): a flag button too, to say which race the stretch is
// (a "race-request" event).
// pauses: [[from, to], ...] seconds when the watch was paused; the line
// stops there and leaves a gap.
// races: [[start, finish, label], ...] seconds, drawn as bands (finish null =
// not marked). Without a label they are numbered.
function render(root, points, map, canEdit = false, pauses = [], races = [], canMark = false) {
  if (!root || !points?.length) return () => {};
  const off = new AbortController();
  const sig = { signal: off.signal };

  root.innerHTML = `
    <div class="tl-readout"></div>
    <div class="tl-wrap"><canvas aria-label="Speed over ground over time"></canvas>
      <button class="tl-trash" hidden aria-label="Cut this stretch out of the session" title="Cut this stretch out">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></g></svg>
      </button>
      <button class="tl-trash tl-flag" hidden aria-label="Mark this stretch as a race" title="Mark this stretch as a race">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></g></svg>
      </button></div>`;
  const q = (s) => root.querySelector(s);
  const readout = q(".tl-readout");
  const wrap = q(".tl-wrap"), canvas = q("canvas"), ctx = canvas.getContext("2d");
  const totalS = points[points.length - 1][0] - points[0][0] || 1;
  const t0 = points[0][0];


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

  let speeds = [], lineVals = [], hover = null, geom = null;
  let pick = null; // the spot chosen while fixing races (races.js)
  let sel = null, dragFrom = null, dragX = 0, selLine = null; // picked stretch: { a, b } point indexes
  const trash = q(".tl-trash"), flag = q(".tl-flag");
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

    const vals = speeds;
    const top = Math.max(...vals, 0.5), step = niceStep(top), yMax = Math.ceil(top / step) * step;
    const pw = w - PAD.l - PAD.r, ph = h - PAD.t - PAD.b;
    const x = (s) => PAD.l + ((s - t0) / totalS) * pw;
    const y = (v) => PAD.t + ph - (v / yMax) * ph;
    geom = { pw, x };

    if (sel) {
      const xa = x(points[sel.a][0]), xb = x(points[sel.b][0]);
      ctx.fillStyle = "rgba(220,53,69,.13)";
      ctx.fillRect(xa, PAD.t, Math.max(1, xb - xa), ph);
      ctx.strokeStyle = "rgba(220,53,69,.75)"; ctx.lineWidth = 1;
      for (const xx of [xa, xb]) { ctx.beginPath(); ctx.moveTo(Math.round(xx) + 0.5, PAD.t); ctx.lineTo(Math.round(xx) + 0.5, PAD.t + ph); ctx.stroke(); }
    }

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

    // Races: a light band from start to finish, under the speed line.
    const clampT = (t) => Math.max(t0, Math.min(t0 + totalS, t));
    for (const [from, to] of races) {
      const xa = x(clampT(from));
      ctx.strokeStyle = css("--tl-race"); ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
      for (const xx of to === null ? [xa] : [xa, x(clampT(to))]) { ctx.beginPath(); ctx.moveTo(xx, PAD.t); ctx.lineTo(xx, PAD.t + ph); ctx.stroke(); }
      ctx.setLineDash([]);
      if (to === null) continue;
      ctx.globalAlpha = 0.1; ctx.fillStyle = css("--tl-race");
      ctx.fillRect(xa, PAD.t, x(clampT(to)) - xa, ph);
      ctx.globalAlpha = 1;
    }

    // The line itself: a long sail packs many seconds into each pixel on a
    // phone, which looks like a jagged comb. For drawing only, average over
    // about 1.5 pixels' worth of time (never less than the 5 s data), group
    // the points into 2 px columns, and join them with gentle curves. The
    // axis scale and the readout still use the 5 s speeds.
    const drawWindow = Math.max(SMOOTH_S, (totalS / pw) * 1.5);
    lineVals = drawWindow > SMOOTH_S ? smoothSpeeds(points, drawWindow) : vals.slice();
    // The top speed (best 5 s, the app's Max) must show on the line, so pin
    // the line to it there instead of letting the extra averaging shave it off.
    let maxIdx = 0;
    for (let i = 1; i < vals.length; i++) if (vals[i] > vals[maxIdx]) maxIdx = i;
    // Around the top speed, use the 5 s values so the peak rises naturally
    // to it instead of a one-pixel spike.
    const tMax = points[maxIdx][0];
    for (let i = 0; i < vals.length; i++) if (Math.abs(points[i][0] - tMax) <= drawWindow) lineVals[i] = vals[i];
    let pin = null;
    ctx.strokeStyle = css("--tl-line"); ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.beginPath();
    let run = [], col = null, sx = 0, sy = 0, n = 0;
    const flushCol = () => { if (pin) run.push(pin); else if (n) run.push([sx / n, sy / n]); sx = sy = n = 0; pin = null; };
    const strokeRun = () => {
      flushCol();
      if (!run.length) return;
      // A Catmull-Rom curve: smooth, and it passes through every column
      // point (so the top-speed point stays on the line). Control points
      // are kept inside the plot so the curve can't swing below 0.
      const clampY = (v) => Math.min(PAD.t + ph, Math.max(PAD.t, v));
      ctx.moveTo(run[0][0], run[0][1]);
      if (run.length === 1) ctx.lineTo(run[0][0] + 0.1, run[0][1]);
      for (let k = 0; k < run.length - 1; k++) {
        const p0 = run[Math.max(0, k - 1)], p1 = run[k], p2 = run[k + 1], p3 = run[Math.min(run.length - 1, k + 2)];
        ctx.bezierCurveTo(
          p1[0] + (p2[0] - p0[0]) / 6, clampY(p1[1] + (p2[1] - p0[1]) / 6),
          p2[0] - (p3[0] - p1[0]) / 6, clampY(p2[1] - (p3[1] - p1[1]) / 6),
          p2[0], p2[1],
        );
      }
      run = []; col = null;
    };
    for (let i = 0; i < points.length; i++) {
      if (i > 0 && (points[i][0] - points[i - 1][0] > GAP_S || pauses.some(([a, b]) => a < points[i][0] && b > points[i - 1][0]))) strokeRun();
      const px = x(points[i][0]), c = Math.floor((px - PAD.l) / 2);
      if (c !== col) { flushCol(); col = c; }
      sx += px; sy += y(lineVals[i]); n++;
      if (i === maxIdx) pin = [px, y(vals[i])];
    }
    strokeRun();
    ctx.stroke();

    // Each race's name at its start: a number matching the badge on the map,
    // or a regatta's race number matching its button.
    ctx.font = "700 10px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    races.forEach(([from, , label], i) => {
      const lx = x(clampT(from));
      const cy = PAD.t + ph - 8;
      ctx.fillStyle = css("--tl-race");
      const text = String(label ?? i + 1), half = Math.max(7, ctx.measureText(text).width / 2 + 4);
      ctx.beginPath(); ctx.roundRect(lx - half, cy - 7, 2 * half, 14, 7); ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(text, lx, cy + 0.5);
    });

    // Mark the top speed so it's easy to find.
    if (vals[maxIdx] > 0) {
      const mx = x(points[maxIdx][0]), my = y(vals[maxIdx]);
      ctx.fillStyle = css("--tl-line"); ctx.strokeStyle = css("--tl-surface"); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(mx, my, 3, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      ctx.fillStyle = css("--tl-text2"); ctx.font = "11px system-ui, sans-serif"; ctx.textBaseline = "bottom";
      const label = `max ${vals[maxIdx].toFixed(1)}`, lw = ctx.measureText(label).width;
      ctx.textAlign = "center";
      ctx.fillText(label, Math.min(w - PAD.r - lw / 2, Math.max(PAD.l + lw / 2, mx)), Math.max(my - 4, 11));
    }

    if (sel) {
      readout.innerHTML = `Selected <b>${fmtElapsed(points[sel.b][0] - points[sel.a][0])}</b> · ${fmtElapsed(points[sel.a][0] - t0)} to ${fmtElapsed(points[sel.b][0] - t0)} in`;
      placeTrash();
    } else if (hover !== null) {
      const px = x(points[hover][0]), py = y(lineVals[hover]);
      ctx.strokeStyle = css("--tl-text2"); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(px) + 0.5, PAD.t); ctx.lineTo(Math.round(px) + 0.5, PAD.t + ph); ctx.stroke();
      ctx.fillStyle = css("--tl-line"); ctx.strokeStyle = css("--tl-surface"); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px, py, 4.5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      readout.innerHTML = `SOG <b>${vals[hover].toFixed(1)} kn</b> · ${fmtElapsed(points[hover][0] - t0)} in`;
    } else {
      readout.textContent = "SOG (kn)";
    }
  }

  function nearest(clientX) {
    const r = canvas.getBoundingClientRect();
    return nearestIndex(t0 + Math.max(0, Math.min(totalS, ((clientX - r.left - PAD.l) / geom.pw) * totalS)));
  }
  function nearestIndex(s) {
    let lo = 0, hi = points.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid][0] < s) lo = mid; else hi = mid; }
    return s - points[lo][0] <= points[hi][0] - s ? lo : hi;
  }
  function setHover(i) {
    hover = i;
    // Lets other parts of the page (the wind arrow) follow the scrubber.
    document.dispatchEvent(new CustomEvent("timeline-hover", { detail: { t: i === null ? null : points[i][0] } }));
    if (i === null) boat.remove();
    else {
      boat.setLatLng([points[i][1], points[i][2]]).addTo(map);
      const svg = boat.getElement()?.querySelector(".tl-boat");
      if (svg) svg.style.transform = `rotate(${headings[i]}deg)`;
    }
    draw();
  }
  function placeTrash() {
    const shown = sel && dragFrom === null;
    trash.hidden = !shown;
    flag.hidden = !shown || !canMark;
    if (!shown) return;
    const mid = (geom.x(points[sel.a][0]) + geom.x(points[sel.b][0])) / 2;
    const half = canMark ? 17 : 0; // side by side when there are two
    const at = Math.max(14 + half, Math.min(wrap.clientWidth - 14 - half, mid));
    trash.style.left = `${at + half}px`;
    flag.style.left = `${at - half}px`;
  }
  function setSel(s) {
    sel = s;
    if (selLine) { selLine.remove(); selLine = null; }
    if (sel) {
      // Show the picked stretch on the map too.
      const ll = points.slice(sel.a, sel.b + 1).filter((p) => p[1] != null).map((p) => [p[1], p[2]]);
      selLine = L.polyline(ll, { color: "#dc3545", weight: 9, opacity: 0.35, interactive: false }).addTo(map);
    }
    if (!sel) trash.hidden = flag.hidden = true;
    draw();
  }
  wrap.addEventListener("pointermove", (e) => {
    const i = nearest(e.clientX);
    if (dragFrom !== null && Math.abs(e.clientX - dragX) > 4) {
      sel = { a: Math.min(dragFrom, i), b: Math.max(dragFrom, i) };
      setSel(sel);
    }
    setHover(i);
  }, sig);
  wrap.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".tl-trash")) return;
    if (canEdit && e.pointerType === "mouse" && e.button === 0) {
      dragFrom = nearest(e.clientX); dragX = e.clientX;
      wrap.setPointerCapture(e.pointerId);
      if (sel) setSel(null);
    }
    setHover(nearest(e.clientX));
    document.dispatchEvent(new CustomEvent("timeline-pick", { detail: { t: points[hover][0] } }));
  }, sig);
  // While you fix races: show them as they are so far, and keep the boat and
  // the line on the spot you picked.
  document.addEventListener("races-draft", (e) => {
    races = e.detail.races;
    pick = e.detail.pick;
    setHover(pick === null ? null : nearestIndex(pick));
  }, sig);
  const endDrag = () => {
    if (dragFrom === null) return;
    dragFrom = null;
    if (sel && sel.b > sel.a) placeTrash(); else setSel(null);
  };
  wrap.addEventListener("pointerup", endDrag, sig);
  wrap.addEventListener("pointercancel", endDrag, sig);
  trash.addEventListener("click", () => {
    if (!sel) return;
    document.dispatchEvent(new CustomEvent("trim-request", { detail: { from: points[sel.a][0], to: points[sel.b][0] } }));
  }, sig);
  flag.addEventListener("click", () => {
    if (sel) document.dispatchEvent(new CustomEvent("race-request", { detail: { from: points[sel.a][0], to: points[sel.b][0] } }));
  }, sig);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sel) setSel(null); }, sig);
  document.addEventListener("trim-cancel", () => setSel(null), sig);
  wrap.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") setHover(pick === null ? null : nearestIndex(pick)); }, sig);
  const ro = new ResizeObserver(() => draw());
  ro.observe(wrap);
  speeds = smoothSpeeds(points, SMOOTH_S);
  draw();

  return () => { off.abort(); ro.disconnect(); boat.remove(); if (selLine) selLine.remove(); };
}

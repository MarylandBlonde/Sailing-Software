// The list of races under the speed timeline: time, distance and average
// speed from the start press to the finish press of the watch's lap button.
// Tap a race to move the map to it. track.races comes from cutTrack (edits.js).
//
// With the edit login, "Fix races" lets you add a forgotten press or remove a
// stray one. sail-loaded's detail.fix says what is on screen (null = can't
// fix): { sails, tracks (uncut), cut, offsets, found }, one of each per
// session, where a session's own second t is shown at t + offsets[i]. found
// (regattas only) is the races the app found by itself. detail.bands is what
// the speed chart shows when you aren't fixing anything. Saving fires
// "presses-save", which app.js handles.
import { acrossPause, meters, pairPresses, pressesOf } from "./edits.js";

// Time and distance between two moments of a track.
export function raceStats(points, [from, to], pauses = []) {
  const pts = points.filter((p) => p[1] != null && p[0] >= from && p[0] <= to);
  let distance_m = 0;
  for (let i = 1; i < pts.length; i++) {
    if (!acrossPause(pts[i - 1][0], pts[i][0], pauses)) distance_m += meters(pts[i - 1], pts[i]);
  }
  const time_s = to - from;
  return { time_s, distance_m, avg_kn: time_s ? (distance_m / time_s) * (3600 / 1852) : 0 };
}

function fmtTime(s) {
  const pad = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

const el = (tag, className, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
function button(text, className, onclick, label = "") {
  const b = Object.assign(el("button", className, text), { type: "button", onclick });
  if (label) b.setAttribute("aria-label", label);
  return b;
}

// What you start fixing from: every press. A regatta session without any
// starts from the races the app found, so that adding a missed one keeps them.
export function pressesToFix({ sails, tracks, found }) {
  const presses = pressesOf(sails, tracks);
  const guessed = (found || []).flatMap(({ races }, i) => (sails[i].laps || tracks[i].laps?.length ? []
    : races.flatMap((r) => [r.from, r.to]).map((t) => ({ i, t: Math.round(t) }))));
  return [...presses, ...guessed].sort((a, b) => a.i - b.i || a.t - b.t);
}

// Move the map to these points, clear of the panel.
function fit(map, points) {
  const ll = points.filter((p) => p[1] != null).map((p) => [p[1], p[2]]);
  if (ll.length) map.fitBounds(ll, { animate: false, paddingTopLeft: [24, 72], paddingBottomRight: [24, document.getElementById("sheet").offsetHeight + 24] });
}

let onPick = null; // set while fixing: gets the spot tapped on the timeline
document.addEventListener("timeline-pick", (e) => onPick?.(e.detail.t));
document.addEventListener("sail-loaded", (e) => showList(e.detail));

function showList(detail) {
  const { track, map, fix } = detail;
  onPick = null;
  const rows = (track.races || []).map(([from, to], i) => {
    const row = button("", "race-row", () => {
      const last = to ?? Infinity;
      fit(map, track.points.filter((p) => p[0] >= from && p[0] <= last));
    }, `Show race ${i + 1} on the map`);
    row.append(el("span", "race-no", i + 1));
    if (to === null) row.append(el("span", "race-none", "No finish press"));
    else {
      const s = raceStats(track.points, [from, to], track.pauses);
      row.append(el("b", "", fmtTime(s.time_s)), el("span", "", `${(s.distance_m / 1852).toFixed(2)} nm`), el("span", "", `${s.avg_kn.toFixed(1)} kn avg`));
    }
    return row;
  });
  const parts = [];
  if (rows.length) {
    parts.push(el("div", "race-rows"));
    parts[0].append(...rows);
  }
  if (fix) parts.push(button(pressesToFix(fix).length ? "Fix races" : "Mark races", "race-btn link", () => startFix(detail)));
  document.getElementById("races").replaceChildren(...parts);
}

function startFix(detail) {
  const { sails, tracks, cut, offsets } = detail.fix;
  const root = document.getElementById("races");
  const first = (i) => (cut[i].points[0]?.[0] ?? 0) + offsets[i];
  const pts = detail.track.points;
  const start = pts[0][0], end = pts[pts.length - 1][0];
  let presses = pressesToFix(detail.fix);
  let pick = null, touched = new Set(), toWatch = false;

  function draw() {
    const races = pairPresses(presses, sails.length);
    document.dispatchEvent(new CustomEvent("races-draft", {
      detail: { races: races.map((r) => [r.from + offsets[r.i], r.to === null ? null : r.to + offsets[r.i]]), pick },
    }));
    const add = el("div", "race-add");
    if (pick === null) add.append(el("p", "race-tip", "Tap the chart where a press is missing."));
    else {
      const nudge = (s) => { pick = Math.max(start, Math.min(end, pick + s)); draw(); };
      add.append(
        button("−5 s", "race-btn", () => nudge(-5), "5 seconds earlier"), el("b", "", fmtTime(pick - start)),
        button("+5 s", "race-btn", () => nudge(5), "5 seconds later"), button("Add press", "race-btn main", addPress),
      );
    }
    const list = el("div", "race-rows");
    races.forEach((r, n) => [["Start", r.from], ["Finish", r.to]].forEach(([what, t]) => {
      if (t === null) return;
      const row = el("div", "race-press");
      row.append(
        el("span", `race-no${what === "Finish" ? " race-end" : ""}`, n + 1), el("span", "", what), el("b", "", fmtTime(Math.max(0, t + offsets[r.i] - start))),
        button("×", "race-x", () => change(r.i, presses.filter((p) => p.i !== r.i || p.t !== t)), `Remove race ${n + 1} ${what.toLowerCase()}`),
      );
      list.append(row);
    }));
    const foot = el("div", "race-foot");
    foot.append(button("Cancel", "race-btn", stop));
    if (sails.some((s) => s.laps)) foot.append(button("Use watch's presses", "race-btn link", () => {
      presses = tracks.flatMap((tr, i) => (tr.laps || []).map((t) => ({ i, t })));
      toWatch = true; touched = new Set();
      draw();
    }));
    foot.append(button("Save", "race-btn main", save));
    root.replaceChildren(add, list, foot);
  }
  function change(i, next) {
    presses = next.sort((a, b) => a.i - b.i || a.t - b.t);
    touched.add(i);
    draw();
  }
  function addPress() {
    let i = 0; // the session that is on screen at that moment
    while (i + 1 < sails.length && first(i + 1) <= pick) i++;
    const t = Math.round(pick - offsets[i]);
    pick = null;
    if (presses.some((p) => p.i === i && p.t === t)) return draw();
    change(i, [...presses, { i, t }]);
  }
  function save() {
    const changes = sails.flatMap((s, i) => {
      if (touched.has(i)) return [{ id: s.garmin_id, laps: presses.filter((p) => p.i === i).map((p) => p.t) }];
      return toWatch && s.laps ? [{ id: s.garmin_id, laps: null }] : [];
    });
    if (changes.length) document.dispatchEvent(new CustomEvent("presses-save", { detail: changes }));
    else stop();
  }
  function stop() {
    document.dispatchEvent(new CustomEvent("races-draft", { detail: { races: detail.bands, pick: null } }));
    showList(detail);
  }
  onPick = (t) => { pick = t; draw(); };
  draw();
  fit(detail.map, pts); // the panel just grew: keep the course (and the boat on it) in view
}

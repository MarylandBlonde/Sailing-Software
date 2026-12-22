// The list of races under the speed timeline: time, distance and average
// speed from the start press to the finish press of the watch's lap button.
// Tap a race to move the map to it. track.races comes from cutTrack (edits.js).
import { acrossPause, meters } from "./edits.js";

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

document.addEventListener("sail-loaded", (e) => {
  const { track, map } = e.detail;
  document.getElementById("races").replaceChildren(...(track.races || []).map(([from, to], i) => {
    const row = document.createElement("button");
    row.className = "race-row";
    row.setAttribute("aria-label", `Show race ${i + 1} on the map`);
    const cells = [`<span class="race-no">${i + 1}</span>`];
    if (to === null) cells.push('<span class="race-none">No finish press</span>');
    else {
      const s = raceStats(track.points, [from, to], track.pauses);
      cells.push(`<b>${fmtTime(s.time_s)}</b>`, `<span>${(s.distance_m / 1852).toFixed(2)} nm</span>`, `<span>${s.avg_kn.toFixed(1)} kn avg</span>`);
    }
    row.innerHTML = cells.join("");
    row.onclick = () => {
      const last = to ?? Infinity;
      const ll = track.points.filter((p) => p[1] != null && p[0] >= from && p[0] <= last).map((p) => [p[1], p[2]]);
      if (ll.length) map.fitBounds(ll, { animate: false, paddingTopLeft: [24, 72], paddingBottomRight: [24, document.getElementById("sheet").offsetHeight + 24] });
    };
    return row;
  }));
});

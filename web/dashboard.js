// v2 dashboard (desktop and phone): season picker, days and hours sailed, activity
// calendar, overview map and the Recent Sessions cards.
//
// app.js calls renderDashboard() once the sails are loaded, and showAgain()
// when you come back from a sail. On a phone, style.css stacks it in one column.

import { lightLayer, cardStyle } from "./basemap.js";
import { cutPoints, regattaOf, groupRegattas } from "./edits.js";
import { resultsOf, finishIn, ordinal } from "./regatta-races.js";
import { cardView, mercX, mercY, latOf, SERVER_PIC } from "./cardview.js";

const $ = (id) => document.getElementById(id);
const BOAT = "UMBC FJ"; // fixed for now; there will be a way to change it later
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

let ctx = null;          // { sails, loadTrack, open, remove, tag }
let season = null;       // the picked season { key, label, start, end }
let type = "all";        // the picked type: all, practice or regatta
let overview = null;     // Leaflet map
let markerLayer = null;

// ---------- small helpers ----------

const pad = (n) => String(n).padStart(2, "0");
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const longDate = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const dayDate = (d) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const kts = (v) => (v != null ? `${v.toFixed(1)} kts` : "–");
const shortDate = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
const dur = (s) => {
  const m = Math.round((s || 0) / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${m}m`;
};
const nm = (m) => (m ? `${(m / 1852).toFixed(1)} nm` : "–");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const startOf = (s) => new Date(s.start_time);

const ICON = {
  pin: `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" fill="#e5376b"/><circle cx="12" cy="10" r="2.6" fill="#fff"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M10 2h4"/></g></svg>`,
  dots: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><g fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></g></svg>`,
  trash: `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></g></svg>`,
  // A small sailboat, for the phone tiles
  boat: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#e8f0fc"/><path d="M12.6 4.5v10h5.2z" fill="#2f7fe6"/><path d="M11.4 7v7.5H7.2z" fill="#7fb0f0"/><path d="M5.5 16h13l-1.8 2.6H7.3z" fill="#1b2733"/></svg>`,
  wind: `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 8h10.5a2.5 2.5 0 1 0-2.5-2.5"/><path d="M3 12h15.5a2.5 2.5 0 1 1-2.5 2.5"/><path d="M3 16h7"/></g></svg>`,
  temp: `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10 13.5V5a2 2 0 1 1 4 0v8.5a4 4 0 1 1-4 0z"/><path d="M12 9v6"/></g></svg>`,
  flag: `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></g></svg>`,
  trophy: `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4h8v5a4 4 0 0 1-8 0V4zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8"/></g></svg>`,
  pencil: `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4"/></g></svg>`,
  ruler: `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="2" y="8" width="20" height="8" rx="1.5"/><path d="M6 8v3M10 8v4M14 8v3M18 8v4" stroke-linecap="round"/></g></svg>`,
};

// ---------- seasons ----------
// Spring = January to June, Fall = July to December, plus each whole year.

function seasonsFor(date) {
  const y = date.getFullYear();
  const half = date.getMonth() < 6
    ? { key: `spring-${y}`, label: `Spring ${y}`, start: new Date(y, 0, 1), end: new Date(y, 5, 30), order: y * 10 + 1 }
    : { key: `fall-${y}`, label: `Fall ${y}`, start: new Date(y, 6, 1), end: new Date(y, 11, 31), order: y * 10 + 2 };
  const year = { key: `year-${y}`, label: `${y}`, start: new Date(y, 0, 1), end: new Date(y, 11, 31), order: y * 10 + 3 };
  return [half, year];
}

// Only the seasons and years that have at least one sail, oldest first:
// Fall 2026, 2026, Spring 2027, 2027 ...
function seasonOptions(sails) {
  const all = new Map();
  for (const s of sails) for (const o of seasonsFor(startOf(s))) all.set(o.key, o);
  return [...all.values()].sort((a, b) => a.order - b.order);
}

const inSeason = (s, o) => {
  const d = startOf(s);
  return d >= o.start && d < new Date(o.end.getFullYear(), o.end.getMonth(), o.end.getDate() + 1);
};

// ---------- practice or regatta ----------

// The days a session covers: its start day, or every day of a regatta sailed
// without the watch.
const daysOf = (s) => (s.unrecorded ? s.days : [ymd(startOf(s))]);

const ofType = (sails) => (type === "all" ? sails : sails.filter((s) => s.kind === type));

// The small tag on a card: "Practice", or "Regatta" with the regatta's name.
function tagHTML(s) {
  if (s.kind === "practice") return `<span class="kind-tag kind-practice">Practice</span>`;
  if (s.kind === "regatta") {
    const name = regattaOf(s.regatta_id)?.name;
    return `<span class="kind-tag kind-regatta">Regatta${name ? ` · ${esc(name)}` : ""}</span>`;
  }
  return "";
}

// Regattas: " – Drexel" after the place, when the regatta has a host school.
const hostOf = (s) => {
  const h = s.kind === "regatta" ? regattaOf(s.regatta_id)?.host : null;
  return h ? ` – ${esc(h)}` : "";
};

// ---------- place names and sail centres (saved on this computer) ----------

const META_KEY = "sails.meta.v1";
let meta = {};
try { meta = JSON.parse(localStorage.getItem(META_KEY)) || {}; } catch { meta = {}; }
const saveMeta = () => { try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch { /* full or private */ } };

// Until a nearby place name is found, use Garmin's ("Annapolis Sailing" -> "Annapolis").
const placeOf = (s) => meta[s.garmin_id]?.place || (s.unrecorded ? s.place || "Place not set" : null) || (s.name || "").replace(/\s*Sailing$/i, "") || "Somewhere on the water";

// Average of all the GPS points, so the marker sits in the middle of the sail.
function meanCenter(points) {
  let la = 0, lo = 0, n = 0;
  for (const p of points) if (p[1] != null && p[2] != null) { la += p[1]; lo += p[2]; n++; }
  return n ? [la / n, lo / n] : null;
}

// The small preview the sync saves with each session (sailing/preview.py):
// course line, centre, start, wind, air and place name. Not used for a
// session you've cut, since the cut changes the line and the centre.
const preview = (s) => (s.preview?.v === 1 && !s.cuts?.length ? s.preview : null);

// Tracks: download each once, a few at a time. When several are waiting, the
// one for whatever is closest to the screen goes next (so the cards you've
// scrolled to come first), and nothing more starts while the dashboard is
// hidden (you're looking at a session, which needs the connection more).
const trackPromises = new Map();
const trackWaiting = new Map(); // garmin_id -> { run, els }
let active = 0;
let trackRetry = null;
function track(s, el = null) {
  const id = s.garmin_id;
  if (!trackPromises.has(id)) {
    trackPromises.set(id, new Promise((ok, fail) => {
      const run = () => {
        active++;
        ctx.loadTrack(s).then(ok, fail).finally(() => { active--; nextTrack(); });
      };
      if (active < 4 && !$("dash-view").hidden) run();
      else {
        trackWaiting.set(id, { run, els: new Set() });
        if (active < 4) nextTrack(); // only held back because the dashboard is hidden: check again soon
      }
    }));
  }
  if (el) trackWaiting.get(id)?.els.add(el);
  return trackPromises.get(id);
}
function nextTrack() {
  clearTimeout(trackRetry);
  while (active < 4 && trackWaiting.size) {
    if ($("dash-view").hidden) { trackRetry = setTimeout(nextTrack, 500); return; }
    const entries = [...trackWaiting];
    const i = nearest(entries.map(([, w]) => [...w.els]));
    const [id, w] = entries[i];
    trackWaiting.delete(id);
    w.run();
  }
}

// How far an element is from the visible part of the page, in pixels: 0 when
// any of it is on screen. Elements that aren't showing count as far away.
const FAR = 1e9;
function screenDistance(els) {
  let best = FAR;
  for (const el of els) {
    if (!el?.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    best = Math.min(best, r.bottom < 0 ? -r.bottom : r.top > window.innerHeight ? r.top - window.innerHeight : 0);
  }
  return best;
}
// Index of the closest one; the earliest one wins a tie.
function nearest(elLists) {
  let best = 0, bestD = Infinity;
  elLists.forEach((els, i) => {
    const d = screenDistance(els);
    if (d < bestD) { best = i; bestD = d; }
  });
  return best;
}

// Name the spot from the map (OpenStreetMap's Nominatim), like "Bembe Beach"
// or "Oceanport": the closest neighbourhood, hamlet or town to the middle of
// the sail, or to where it started if the middle is out on open water.
// Nominatim allows one request a second, and each answer is kept for good.
const PLACE_FIELDS = ["neighbourhood", "hamlet", "suburb", "quarter", "isolated_dwelling", "village", "town", "city_district", "city", "municipality"];
let geoChain = Promise.resolve();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function reverse([lat, lon]) {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=16&accept-language=en&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`place lookup ${res.status}`);
  const a = (await res.json()).address || {};
  for (const f of PLACE_FIELDS) if (a[f]) return a[f];
  return null;
}

function lookupPlace(s, center, start) {
  geoChain = geoChain.then(async () => {
    if (meta[s.garmin_id]?.place) return;
    try {
      let place = await reverse(center);
      if (!place && start) { await sleep(1100); place = await reverse(start); }
      if (place) {
        meta[s.garmin_id] = { ...meta[s.garmin_id], place };
        saveMeta();
        for (const el of document.querySelectorAll(`[data-place="${s.garmin_id}"]`)) el.textContent = place;
      }
    } catch (e) { console.warn("Couldn't name this sail's spot", e); }
    await sleep(1100);
  });
}

// Fill in the centre (and place name) for every sail, then put the markers up.
async function ensureMeta(s, el = null) {
  if (s.unrecorded) {
    // No track: its pin is the place you typed, named like the other
    // sessions (the nearest neighbourhood or town, not the street address).
    if (!s.center) return null;
    const m = meta[s.garmin_id];
    if (m?.c?.[0] === s.center[0] && m?.c?.[1] === s.center[1]) { if (!m.place) lookupPlace(s, m.c, null); return m; }
    meta[s.garmin_id] = { c: s.center }; // new, or moved: look the name up again
    saveMeta();
    lookupPlace(s, s.center, null);
    return meta[s.garmin_id];
  }
  const m = meta[s.garmin_id];
  const pv = preview(s);
  if (pv?.center) {
    // The sync worked these out already (see sailing/preview.py): no track
    // download, and no place lookup unless the sync couldn't find a name.
    const moved = m?.c?.[0] !== pv.center[0] || m?.c?.[1] !== pv.center[1];
    const place = pv.place || (moved ? null : m?.place) || null;
    meta[s.garmin_id] = { ...m, c: pv.center, st: pv.start, place };
    if (moved || place !== m?.place) saveMeta();
    if (!place) lookupPlace(s, pv.center, pv.start);
    return meta[s.garmin_id];
  }
  if (m?.c) { if (!m.place) lookupPlace(s, m.c, m.st); return m; }
  const t = await track(s, el);
  const pts = cutPoints(t.points || [], s.cuts);
  const c = meanCenter(pts);
  if (!c) return null;
  const first = pts.find((p) => p[1] != null);
  meta[s.garmin_id] = { ...m, c, st: first ? [first[1], first[2]] : null };
  saveMeta();
  lookupPlace(s, c, meta[s.garmin_id].st);
  return meta[s.garmin_id];
}

// ---------- the hover card (calendar squares and map markers) ----------

let hoverTimer = null;
function sailCardHTML(s) {
  const d = startOf(s);
  return `<div class="hc-title">${ymd(d)}</div>
    <div class="hc-line hc-muted">${longDate(d)}</div>
    <div class="hc-line">${ICON.pin}<span><span data-place="${s.garmin_id}">${esc(placeOf(s))}</span>${hostOf(s)}</span></div>
    <div class="hc-line">${ICON.clock}<span>${s.unrecorded ? "No track recorded" : dur(s.duration_s)}</span></div>
    <span class="boat-chip">${BOAT}</span>${s.kind ? ` ${tagHTML(s)}` : ""}`;
}

function showHover(target, html) {
  clearTimeout(hoverTimer);
  const card = $("hover-card");
  card.innerHTML = html;
  card.hidden = false;
  card.classList.remove("show", "below");
  const r = target.getBoundingClientRect();
  const w = card.offsetWidth, h = card.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  let top = r.top - h - 14;
  if (top < 8) { top = r.bottom + 14; card.classList.add("below"); }
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.setProperty("--arrow-x", `${r.left + r.width / 2 - left}px`);
  requestAnimationFrame(() => card.classList.add("show"));
}
function hideHover() {
  clearTimeout(hoverTimer);
  const card = $("hover-card");
  card.classList.remove("show");
  hoverTimer = setTimeout(() => (card.hidden = true), 160);
}

// ---------- stats card: days and hours ----------

function renderStats(sails) {
  const days = new Set(sails.flatMap(daysOf)).size;
  const hours = sails.reduce((a, s) => a + (s.duration_s || 0), 0) / 3600;

  // Hours adding up over the season, drawn as a rising line.
  const W = 300, H = 70;
  const t0 = season.start.getTime(), t1 = new Date(season.end.getFullYear(), season.end.getMonth(), season.end.getDate() + 1).getTime();
  const x = (t) => ((t - t0) / (t1 - t0)) * W;
  const y = (h) => H - 2 - (hours ? (h / hours) * (H - 6) : 0);
  const sorted = [...sails].sort((a, b) => startOf(a) - startOf(b));
  let acc = 0;
  const pts = [[0, y(0)]];
  for (const s of sorted) {
    const t = startOf(s).getTime();
    pts.push([x(t), y(acc)]);
    acc += (s.duration_s || 0) / 3600;
    pts.push([x(t + (s.duration_s || 0) * 1000), y(acc)]);
  }
  const endX = Math.min(W, x(Math.min(Date.now(), t1)));
  pts.push([Math.max(endX, pts[pts.length - 1][0]), y(acc)]);
  const line = pts.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(" ");
  const area = `0,${H} ${line} ${pts[pts.length - 1][0].toFixed(1)},${H}`;

  $("stats-card").innerHTML = `
    <div class="stat"><span class="stat-k">Days sailing</span><b class="stat-v">${days}</b></div>
    <div class="stat stat-hours">
      <div class="stat-top"><span class="stat-k">Hours sailed</span><b class="stat-v">${hours < 10 ? hours.toFixed(1) : Math.round(hours)}</b></div>
      <svg class="hours-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Hours sailed adding up over ${esc(season.label)}">
        <polygon points="${area}" fill="rgba(47,127,230,.12)"/>
        <polyline points="${line}" fill="none" stroke="#2f7fe6" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
      </svg>
      <div class="hours-axis"><span>${MONTHS[season.start.getMonth()]}</span><span>${MONTHS[season.end.getMonth()]}</span></div>
    </div>`;
}

// ---------- activity calendar ----------

// On a phone the calendar is split into rows of three months (Jul-Sep,
// Oct-Dec ...), so each day square is big enough to tap. A desktop shows the
// whole season in one row.
const phone = window.matchMedia("(max-width: 899px)");
let calSails = [];

function calendarBlocks() {
  const first = season.start, last = season.end;
  if (!phone.matches) return [[first, last]];
  const blocks = [];
  for (let m = first.getMonth(); m <= last.getMonth() + (last.getFullYear() - first.getFullYear()) * 12; m += 3) {
    const from = new Date(first.getFullYear(), m, 1);
    const to = new Date(first.getFullYear(), m + 3, 0);
    blocks.push([from < first ? first : from, to > last ? last : to]);
  }
  return blocks;
}

function calendarGrid(first, last, byDay) {
  const gridStart = new Date(first.getFullYear(), first.getMonth(), first.getDate() - first.getDay()); // the Sunday before
  const weeks = Math.ceil(((last - gridStart) / 864e5 + 1) / 7);
  const cells = [];
  // Month names across the top, over the week each month starts in.
  for (let d1 = new Date(first.getFullYear(), first.getMonth(), 1); d1 <= last; d1 = new Date(d1.getFullYear(), d1.getMonth() + 1, 1)) {
    const col = Math.max(0, Math.floor((d1 - gridStart) / 864e5 / 7)) + 2;
    cells.push(`<span class="cal-month" style="grid-column:${col} / span 4">${MONTHS[d1.getMonth()]}</span>`);
  }
  ["S", "M", "T", "W", "T", "F", "S"].forEach((l, i) => cells.push(`<span class="cal-day" style="grid-row:${i + 2}">${l}</span>`));
  for (let w = 0; w < weeks; w++) {
    for (let dow = 0; dow < 7; dow++) {
      const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + w * 7 + dow);
      if (d < first || d > last) continue;
      const k = ymd(d);
      const sailed = byDay.has(k);
      const regatta = sailed && byDay.get(k).some((x) => x.kind === "regatta"); // dark green
      cells.push(`<button class="cal-cell${sailed ? " sailed" : ""}${regatta ? " regatta" : ""}" style="grid-column:${w + 2};grid-row:${dow + 2}" data-day="${k}"${sailed ? "" : ' tabindex="-1"'} aria-label="${esc(shortDate(d))}${sailed ? (regatta ? ", regatta" : ", sailed") : ""}"></button>`);
    }
  }
  return `<div class="calendar" style="--weeks:${weeks}">${cells.join("")}</div>`;
}

function renderCalendar(sails) {
  calSails = sails;
  const byDay = new Map();
  for (const s of [...sails].sort((a, b) => startOf(a) - startOf(b))) {
    for (const k of daysOf(s)) {
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(s);
    }
  }
  const cal = $("calendar");
  cal.innerHTML = calendarBlocks().map(([a, b]) => calendarGrid(a, b, byDay)).join("");
  sizeCalendar();

  for (const el of cal.querySelectorAll(".cal-cell")) {
    const day = byDay.get(el.dataset.day);
    const [Y, M, D] = el.dataset.day.split("-").map(Number);
    const html = day
      ? sailCardHTML(day[0]) + (day.length > 1 ? `<div class="hc-more">+${day.length - 1} more that day</div>` : "")
      : `<div class="hc-title hc-small">${shortDate(new Date(Y, M - 1, D))}</div>`;
    el.addEventListener("mouseenter", () => showHover(el, html));
    el.addEventListener("focus", () => showHover(el, html));
    el.addEventListener("mouseleave", hideHover);
    el.addEventListener("blur", hideHover);
    // Several sails on one day: open the first one.
    // (A regatta with no track has nothing to open.)
    const real = day?.find((x) => !x.unrecorded);
    if (real) el.addEventListener("click", () => { hideHover(); ctx.open(real); });
  }
}
phone.addEventListener("change", () => { if (season) renderCalendar(calSails); });

// Square size: as big as fits the card's width (up to 26 px), so squares
// stay square whatever the season. Every row uses the same size, set by the
// widest one.
function sizeCalendar() {
  const cal = $("calendar");
  const width = cal.clientWidth;
  if (!width) return;
  const weeks = Math.max(1, ...[...cal.querySelectorAll(".calendar")].map((g) => +g.style.getPropertyValue("--weeks") || 1));
  const per = (width - 22) / weeks;            // room for one square plus its gap
  const gap = Math.max(2, Math.min(6, Math.round(per * 0.22)));
  const cell = Math.max(8, Math.min(26, Math.floor(per - gap)));
  cal.style.setProperty("--gap", `${gap}px`);
  cal.style.setProperty("--cell", `${cell}px`);
}
if ("ResizeObserver" in window) new ResizeObserver(sizeCalendar).observe(document.getElementById("calendar"));
window.addEventListener("resize", sizeCalendar);

// ---------- overview map ----------

// Runs fn once el is on screen, after the browser has
// painted. Hidden (another view showing), it waits until shown.
function whenOnScreen(el, fn) {
  const later = () => requestAnimationFrame(() => setTimeout(fn, 0));
  if (!("IntersectionObserver" in window)) return later();
  const io = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    io.disconnect();
    later();
  }, { rootMargin: "100% 0px" });
  io.observe(el);
}

async function renderOverview(sails) {
  if (!overview) {
    overview = L.map("overview-map", { zoomControl: true, maxZoom: 18, worldCopyJump: true });
    overview.attributionControl.setPrefix(false);
    overview.setView([39, -76.4], 8);
    // The map background needs the 1 MB MapLibre library. Start it only once
    // the page has drawn and the map is on screen: on a phone it sits
    // below the numbers and calendar. Pins don't wait for it.
    whenOnScreen($("overview-map"), () => lightLayer().then((l) => l.addTo(overview)));
    markerLayer = L.layerGroup().addTo(overview);
    overview.on("movestart", hideHover);
  }
  markerLayer.clearLayers();
  const mine = season.key;
  const placed = [];
  const fit = () => {
    if (!placed.length) return;
    overview.fitBounds(L.latLngBounds(placed), { padding: [40, 40], maxZoom: 13 });
  };
  await Promise.all(sails.map(async (s) => {
    let m;
    try { m = await ensureMeta(s, $("overview-map")); } catch (e) { console.warn("Track didn't load", e); return; }
    if (!m?.c || season.key !== mine) return;
    const icon = L.divIcon({ className: s.kind === "regatta" ? "sail-pin regatta" : "sail-pin", html: "<span></span>", iconSize: [34, 34] });
    const mk = L.marker(m.c, { icon, keyboard: true, alt: ymd(startOf(s)), riseOnHover: true }).addTo(markerLayer);
    mk.on("mouseover", () => showHover(mk.getElement(), sailCardHTML(s)));
    mk.on("mouseout", hideHover);
    mk.on("click", () => { hideHover(); if (!s.unrecorded) ctx.open(s); });
    placed.push(m.c);
    fit();
  }));
}

// ---------- Recent Sessions cards ----------

// Each card's map is a picture. It is drawn once, then kept on this device
// (in the browser's database), so it shows straight away on every later
// visit, even after the app was closed. It is drawn again only when the
// session changes (a cut) or the card has grown a lot bigger.
//
// One hidden map draws all the pictures, moving from session to session.
// That is much quicker than starting a new map for every card, and sessions
// in the same area reuse the map squares already loaded. The cards closest
// to what you've scrolled to are drawn first (checked again before each one),
// and until its picture is ready a card shows its course line on grey.
const PIC_VERSION = 7; // v7: kept on the device, no labels; v6 smoothed the track line
const picKey = (s) => (s.group
  ? s.group.map((x) => `${x.garmin_id}:${picKey(x)}`).join("+")
  : `${PIC_VERSION}|${JSON.stringify(s.cuts || [])}|${s.duration_s}|${s.distance_m}`);
const pics = new Map(); // String(garmin_id) -> { key, w, url, line }, for this visit
const snapQueue = [];
let snapping = false;

// Pictures from before (kept only until the tab closed): clear them out.
try { for (const k of Object.keys(sessionStorage)) if (k.startsWith("sails.snap.")) sessionStorage.removeItem(k); } catch { /* blocked */ }

// The browser's database (IndexedDB), one entry per session:
// { key, w, h, line, blob }. If it can't be opened (some private windows),
// pictures are just kept for this visit.
let picDbPromise = null;
function picDb() {
  picDbPromise ??= new Promise((ok, fail) => {
    const req = indexedDB.open("mdsails-pictures", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("cards");
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  }).catch((e) => { console.warn("Card pictures won't be kept on this device", e); return null; });
  return picDbPromise;
}
async function picStore(mode, fn) {
  const db = await picDb();
  if (!db) return null;
  return new Promise((ok) => {
    try {
      const req = fn(db.transaction("cards", mode).objectStore("cards"));
      req.onsuccess = () => ok(req.result ?? null);
      req.onerror = () => ok(null);
    } catch { ok(null); }
  });
}
const picGet = (id) => picStore("readonly", (st) => st.get(String(id)));
const picPut = (id, rec) => picStore("readwrite", (st) => st.put(rec, String(id)));
const picDelete = (id) => picStore("readwrite", (st) => st.delete(String(id)));

// A kept picture is good if it was drawn for this version of the session and
// for a card about this size (a much bigger card would look blurry).
const fits = (rec, s, el) => rec && rec.key === picKey(s) && (!el.clientWidth || el.clientWidth <= rec.w * 1.25);

function remember(id, rec) {
  id = String(id);
  const old = pics.get(id);
  if (old?.url) URL.revokeObjectURL(old.url);
  const p = { key: rec.key, w: rec.w, url: URL.createObjectURL(rec.blob), line: rec.line };
  pics.set(id, p);
  return p;
}

// The course line for a card. From the preview when there is one (already
// smoothed by the sync, and framed by the session's saved bounds, so the
// card looks just as it does when drawn from the full track); otherwise
// from the downloaded track.
async function cardSegs(s, el) {
  if (s.group) {
    // Several sessions on one card: all their lines, framed together.
    const parts = await Promise.all(s.group.map((x) => cardSegs(x, el)));
    if (parts.every((p) => p.smoothed)) {
      const boxes = parts.map((p) => p.bounds);
      const bounds = boxes.every(Boolean)
        ? [0, 1].map((i) => [0, 1].map((j) => Math[i ? "max" : "min"](...boxes.map((b) => b[i][j])))) : null;
      return { segs: parts.flatMap((p) => p.segs), smoothed: true, bounds };
    }
    const tracks = await Promise.all(s.group.map((x) => track(x, el)));
    return { segs: tracks.flatMap((t, i) => trackSegments(cutPoints(t.points, s.group[i].cuts))), smoothed: false, bounds: null };
  }
  const pv = preview(s);
  if (pv?.line?.length) {
    const bounds = s.south != null ? [[s.south, s.west], [s.north, s.east]] : null;
    return { segs: pv.line, smoothed: true, bounds };
  }
  const t = await track(s, el);
  return { segs: trackSegments(cutPoints(t.points, s.cuts)), smoothed: false, bounds: null };
}

function trackSegments(points) {
  const segs = [];
  let seg = [], prev = null;
  for (const p of points || []) {
    if (p[1] == null) continue;
    if (prev && p[0] - prev[0] > 10) { if (seg.length) segs.push(seg); seg = []; }
    seg.push([p[1], p[2]]);
    prev = p;
  }
  if (seg.length) segs.push(seg);
  return segs;
}

// The course line (calendar colors: blue, or green for a regatta; see
// .sess-track in style.css) as an SVG over the picture, so it stays sharp on any
// screen (a JPEG blurs thin coloured lines into blocks). "slice" crops the
// line the same way object-fit: cover crops the picture.
function lineSvg(line) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "sess-line-svg");
  svg.setAttribute("viewBox", `0 0 ${line.w} ${line.h}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid slice");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = `<path d="${line.d}" class="sess-track" fill="none" stroke-opacity=".95" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
  return svg;
}
const sameLine = (svg, line) => svg?.getAttribute("viewBox") === `0 0 ${line.w} ${line.h}` && svg.firstChild?.getAttribute("d") === line.d;

// While the map picture is being drawn: just the course line on grey.
function showLine(el, line) {
  if (!line.d || el.querySelector(".sess-pic") || sameLine(el.querySelector(".sess-line-svg"), line)) return;
  el.replaceChildren(lineSvg(line));
}

function showPicture(el, url, line) {
  const img = Object.assign(new Image(), { src: url, alt: "", className: "sess-pic", draggable: false });
  const drawn = el.querySelector(".sess-line-svg");
  if (line && sameLine(drawn, line)) {
    // The line is already showing: slide the map in under it.
    for (const k of [...el.children]) if (k !== drawn) k.remove();
    el.insertBefore(img, drawn);
  } else {
    el.replaceChildren(...(line ? [img, lineSvg(line)] : [img]));
  }
}

// The smoothed course line in the card's own pixels. A preview line is
// already smoothed, so it only gets the merging and rounded corners.
function cardLine(segs, view, w, h, smoothed = false) {
  const k = 256 * 2 ** view.zoom;
  const px = segs.map((seg) => seg.map(([la, lo]) => ({ x: (mercX(lo) - view.cx) * k + w / 2, y: (mercY(la) - view.cy) * k + h / 2 })));
  return { w, h, d: smoothPath(px, smoothed ? 0 : 4) };
}

// Turns screen points into a smooth SVG path: each point is averaged with its
// neighbours (about 9 seconds of track), points closer than ~1.5 px are merged,
// and the corners are rounded with curves through the midpoints.
function smoothPath(segments, R = 4) { // R: neighbours on each side to average with
  let d = "";
  for (const pts of segments) {
    if (!pts.length) continue;
    const avg = pts.map((_, i) => {
      let x = 0, y = 0, n = 0;
      for (let j = Math.max(0, i - R); j <= Math.min(pts.length - 1, i + R); j++) { x += pts[j].x; y += pts[j].y; n++; }
      return { x: x / n, y: y / n };
    });
    avg[0] = pts[0]; avg[avg.length - 1] = pts[pts.length - 1]; // keep the real start and end
    const kept = [avg[0]];
    for (let i = 1; i < avg.length - 1; i++) {
      const l = kept[kept.length - 1];
      if (Math.hypot(avg[i].x - l.x, avg[i].y - l.y) >= 1.5) kept.push(avg[i]);
    }
    if (avg.length > 1) kept.push(avg[avg.length - 1]);
    const f = (v) => v.toFixed(1);
    d += `M${f(kept[0].x)} ${f(kept[0].y)}`;
    if (kept.length === 2) d += `L${f(kept[1].x)} ${f(kept[1].y)}`;
    for (let i = 1; i < kept.length - 1; i++) {
      const p = kept[i], q = kept[i + 1];
      const end = i === kept.length - 2 ? q : { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      d += `Q${f(p.x)} ${f(p.y)} ${f(end.x)} ${f(end.y)}`;
    }
  }
  return d;
}

function queueCardMap(s, el) {
  const mem = pics.get(String(s.garmin_id));
  if (fits(mem, s, el)) return showPicture(el, mem.url, mem.line);
  picGet(s.garmin_id).then((rec) => {
    if (!el.isConnected) return;
    if (fits(rec, s, el)) {
      const p = remember(s.garmin_id, rec);
      return showPicture(el, p.url, p.line);
    }
    // Not drawn yet: show the course line as soon as its track is here,
    // and line the card up for its map picture.
    cardSegs(s, el).then(({ segs, smoothed, bounds }) => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!el.isConnected || !w || !h) return;
      showLine(el, cardLine(segs, cardView(segs, w, h, bounds), w, h, smoothed));
    }).catch(() => {});
    snapQueue.push([s, el]);
    if (!snapping) drainSnaps();
  });
}

async function drainSnaps() {
  snapping = true;
  while (snapQueue.length) {
    // Cards that were rebuilt meanwhile are dropped.
    for (let i = snapQueue.length - 1; i >= 0; i--) if (!snapQueue[i][1].isConnected) snapQueue.splice(i, 1);
    if (!snapQueue.length) break;
    // Wait while the dashboard is hidden (you're looking at a session, or
    // the app is in the background).
    if ($("dash-view").hidden || document.hidden) { await sleep(500); continue; }
    const [s, el] = snapQueue.splice(nearest(snapQueue.map(([, e]) => [e])), 1)[0];
    if (!el.clientWidth) { snapQueue.push([s, el]); await sleep(500); continue; } // not showing yet
    try { await drawCardMap(s, el); } catch (e) { console.warn("Card map failed", e); }
  }
  snapping = false;
  dropSnapMapSoon();
}

// The hidden map. It lives off screen at the card's size, and is put away
// a little while after the last picture so it doesn't hold on to memory.
let snapMap = null, snapMapTimer = null;
async function getSnapMap(w, h) {
  clearTimeout(snapMapTimer);
  if (!snapMap) {
    const style = await cardStyle(); // also loads MapLibre
    const box = document.createElement("div");
    box.setAttribute("aria-hidden", "true");
    box.style.cssText = `position:fixed;left:-10000px;top:0;width:${w}px;height:${h}px;pointer-events:none`;
    document.body.append(box);
    const gl = new maplibregl.Map({
      container: box, style, interactive: false, attributionControl: false, fadeDuration: 0,
      canvasContextAttributes: { preserveDrawingBuffer: true }, preserveDrawingBuffer: true,
      center: [-76.4, 39], zoom: 9,
    });
    snapMap = { gl, box, w, h, frames: 0 };
    gl.on("render", () => snapMap && snapMap.frames++);
  } else if (snapMap.w !== w || snapMap.h !== h) {
    Object.assign(snapMap.box.style, { width: `${w}px`, height: `${h}px` });
    snapMap.gl.resize();
    Object.assign(snapMap, { w, h });
  }
  return snapMap.gl;
}
function dropSnapMapSoon() {
  clearTimeout(snapMapTimer);
  snapMapTimer = setTimeout(() => {
    if (!snapMap || snapping) return;
    snapMap.gl.remove();
    snapMap.box.remove();
    snapMap = null;
  }, 20000);
}

const waitIdle = (gl, ms) => new Promise((ok) => {
  const t = setTimeout(ok, ms);
  const done = () => { clearTimeout(t); ok(); };
  if (gl.loaded() && gl.areTilesLoaded()) setTimeout(done, 50);
  else gl.once("idle", done);
});

// True once the map canvas has something on it. An unpainted canvas is
// see-through, which turns black when saved as a picture.
function hasPicture(src) {
  try {
    const c = Object.assign(document.createElement("canvas"), { width: 12, height: 12 });
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(src, 0, 0, 12, 12);
    const px = g.getImageData(0, 0, 12, 12).data;
    let painted = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 200 && px[i] + px[i + 1] + px[i + 2] > 60) painted++;
    return painted > 100; // most of the 144 samples show map, not black
  } catch { return true; } // can't check: carry on as before
}

// True once the map has really drawn land or water. The map paints its plain
// background colour first and the land and water a moment later; on a slow
// phone connection a picture taken in between is an empty grey box (only the
// track showed on it). So also ask the map whether it has drawn any shapes.
function hasMapShapes(gl) {
  try {
    if (!gl.areTilesLoaded()) return false;
    return gl.queryRenderedFeatures().some((f) => f.layer?.type !== "background");
  } catch { return true; } // can't ask: fall back to the colour check
}
// (since, for the hidden card map: only once it has drawn again after moving)
const mapReady = (gl, since = null) => (since == null || snapMap?.frames > since) && hasPicture(gl.getCanvas()) && hasMapShapes(gl);

// The map canvas, on the card's grey, as a small picture file (WebP where
// the browser can make one, else JPEG).
async function takePicture(gl) {
  const src = gl.getCanvas();
  const c = Object.assign(document.createElement("canvas"), { width: src.width, height: src.height });
  const g = c.getContext("2d");
  g.fillStyle = "#f2f3f5"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0);
  const encode = (type, q) => new Promise((ok) => c.toBlob(ok, type, q));
  let blob = await encode("image/webp", 0.85);
  if (blob?.type !== "image/webp") blob = await encode("image/jpeg", 0.88);
  return blob && blob.size > 200 ? blob : null; // tiny = nothing drawn
}

async function drawCardMap(s, el) {
  const { segs, smoothed, bounds } = await cardSegs(s, el);
  const w = el.clientWidth, h = el.clientHeight;
  if (!el.isConnected) return;
  if (!w || !h) { snapQueue.push([s, el]); return; } // hidden meanwhile: later
  const view = cardView(segs, w, h, bounds);
  const line = cardLine(segs, view, w, h, smoothed);
  showLine(el, line);

  // The sync may have drawn this map already: cut the card's part out of it.
  const synced = await syncPicture(s, view, w, h);
  if (synced) return keepPicture(s, el, { key: picKey(s), w, h, line, blob: synced });

  let gl;
  try { gl = await getSnapMap(w, h); } catch (e) {
    console.warn("Light map didn't load, using a live card map", e);
    return liveCardMap(el, segs);
  }
  // Move to this card's view and wait until it's drawn there. (MapLibre
  // counts zoom in 512 px squares, Leaflet in 256 px ones: one less.)
  const settled = new Promise((ok) => { const tm = setTimeout(ok, 8000); gl.once("idle", () => { clearTimeout(tm); ok(); }); });
  const since = snapMap.frames;
  gl.jumpTo({ center: [view.cx * 360 - 180, latOf(view.cy)], zoom: view.zoom - 1 });
  gl.triggerRepaint();
  await settled;
  // The map can report "done" a moment before it has actually painted, and a
  // picture taken then comes out black or empty grey. Check that something
  // is drawn, and give it a few more chances if not.
  for (let i = 0; i < 8 && el.isConnected && !mapReady(gl, since); i++) {
    gl.triggerRepaint();
    await new Promise((ok) => { const tm = setTimeout(ok, 1500); gl.once("render", () => { clearTimeout(tm); setTimeout(ok, 50); }); });
    await waitIdle(gl, 4000);
  }
  if (!el.isConnected) return;
  // Still not drawn (slow connection): leave this one card as a live map that
  // fills in by itself, and try for a picture again next visit.
  if (!mapReady(gl, since)) return liveCardMap(el, segs);
  let blob = null;
  try { blob = await takePicture(gl); } catch (e) { console.warn("Couldn't save the card map as a picture", e); }
  if (!blob) return liveCardMap(el, segs);
  keepPicture(s, el, { key: picKey(s), w, h, line, blob });
}

function keepPicture(s, el, rec) {
  const p = remember(s.garmin_id, rec);
  if (el.isConnected) showPicture(el, p.url, rec.line);
  picPut(s.garmin_id, rec);
}

// The card's map from the picture the sync drew (see SERVER_PIC in
// cardview.js), as a picture file the size of this card. That picture is
// centred where the card is and drawn at a typical card's zoom, so this card
// shows the middle of it, scaled to its own zoom. Null when there isn't one,
// or it wouldn't cover the card or would look soft: the card is then drawn
// here as usual.
async function syncPicture(s, view, w, h) {
  if (s.group) return null; // it only shows one of the sessions
  const pic = preview(s)?.pic;
  if (!pic?.path || pic.v !== SERVER_PIC.v || !ctx.loadPicture || s.south == null) return null;
  const scale = 2 ** (view.zoom - pic.z); // card pixels per picture pixel
  const dpr = window.devicePixelRatio || 1;
  if (pic.w * scale < w || pic.h * scale < h || (dpr * scale) / pic.dpr > 1.25) return null;
  try {
    const img = await createImageBitmap(await ctx.loadPicture(pic.path));
    const k = img.width / pic.w; // file pixels per picture pixel
    const sw = (w / scale) * k, sh = (h / scale) * k;
    const c = Object.assign(document.createElement("canvas"), { width: Math.round(w * dpr), height: Math.round(h * dpr) });
    const g = c.getContext("2d");
    g.fillStyle = "#f2f3f5"; g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = "high";
    g.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, c.width, c.height);
    img.close?.();
    const encode = (type, q) => new Promise((ok) => c.toBlob(ok, type, q));
    let blob = await encode("image/webp", 0.85);
    if (blob?.type !== "image/webp") blob = await encode("image/jpeg", 0.88);
    return blob && blob.size > 200 ? blob : null;
  } catch (e) {
    console.warn("Couldn't use the synced card picture", e);
    return null;
  }
}

// The way cards used to be: a small live map with the line on it. Only used
// when a picture can't be made.
async function liveCardMap(el, segs) {
  if (!el.isConnected) return;
  el.replaceChildren();
  const map = L.map(el, {
    zoomControl: false, attributionControl: false, maxZoom: 18, zoomSnap: 0.25, fadeAnimation: false, zoomAnimation: false,
    dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false,
  });
  const line = L.polyline(segs, { className: "sess-track", weight: 2.5, opacity: 0.95, interactive: false });
  if (segs.length) map.fitBounds(line.getBounds(), { padding: [18, 18] });
  else map.setView([39, -76.4], 10);
  (await lightLayer()).addTo(map);
  line.addTo(map);
}

// Wind and air temperature for a tile, from the sail's weather (saved in its
// track file by the sync). Kept with the place names, so it loads once.
function fillWeather(s, card) {
  const put = (w, f) => {
    card.querySelector(".sx-wind").textContent = w != null ? `${Math.round(w)} kts` : "–";
    card.querySelector(".sx-temp").textContent = f != null ? `${Math.round(f)}°F` : "–";
  };
  const pv = s.preview?.v === 1 ? s.preview : null; // cuts don't change the weather
  if (pv && (pv.wind_kn != null || pv.air_f != null)) return put(pv.wind_kn, pv.air_f);
  const m = meta[s.garmin_id];
  // (No weather yet? Look again next time: the sync may add it later.)
  if (m?.wx?.some((v) => v != null)) return put(...m.wx);
  track(s, card).then((t) => {
    const wx = [t.weather?.wind?.avg_kn ?? null, t.weather?.air?.f ?? null];
    meta[s.garmin_id] = { ...meta[s.garmin_id], wx };
    saveMeta();
    put(...wx);
  }).catch(() => put(null, null));
}

// One card per session. Desktop shows the map on top with a few lines under
// it; a phone shows one full-width card: date, place and day, a row of
// numbers (duration, average and top speed, wind, air), then the map.
// Pending cards (not yet marked practice or regatta) also get two buttons.
function renderSessions(sails, box = $("sessions"), pending = false) {
  box.innerHTML = sails.map((s) => {
    const d = startOf(s);
    if (s.unrecorded) return unrecordedCardHTML(s);
    const days = [...new Set((s.group || [s]).map((x) => ymd(startOf(x))))];
    const range = days.length > 1 ? `${shortDate(d)} – ${longDate(startOf(s.group[s.group.length - 1]))}` : null;
    return `<article class="sess-card${pending ? " pending" : ""}${s.kind === "regatta" ? " is-regatta" : ""}" data-id="${s.garmin_id}" tabindex="0" aria-label="Open the session on ${ymd(d)}">
      <div class="sess-map"></div>
      <div class="sess-info">
        <div class="sess-title"><span class="sess-boat">${ICON.boat}</span>${ymd(d)}</div>
        <div class="sess-date">${range || longDate(d)}</div>
        <div class="sess-sub"><span><span data-place="${s.garmin_id}">${esc(placeOf(s))}</span>${hostOf(s)}</span> · ${range || dayDate(d)}</div>
        ${tagHTML(s) ? `<div class="sess-tag">${tagHTML(s)}</div>` : ""}
        <div class="sess-line sess-place">${ICON.pin}<span><span data-place="${s.garmin_id}">${esc(placeOf(s))}</span>${hostOf(s)}</span></div>
        <div class="sess-row">
          <span class="sess-line">${ICON.clock}<span>${dur(s.duration_s)}</span></span>
          <span class="sess-line">${ICON.ruler}<span>${nm(s.distance_m)}</span></span>
        </div>
        <div class="sess-stats">
          <div><span>Duration</span><b>${dur(s.duration_s)}</b></div>
          <div><span>SOG</span><b>${kts(s.avg_speed_kn)}</b></div>
          <div><span>Max</span><b>${kts(s.max_speed_kn)}</b></div>
          <div><span title="Wind" aria-label="Wind">${ICON.wind}</span><b class="sx-wind">…</b></div>
          <div><span title="Air temperature" aria-label="Air temperature">${ICON.temp}</span><b class="sx-temp">…</b></div>
        </div>
        ${resultsLink(s)}
        ${ctx.remove ? `<button class="sess-more" aria-label="More for this session" aria-haspopup="menu">${ICON.dots}</button>` : ""}
        ${pending ? `<div class="pend-btns"><button class="pend-btn" data-kind="practice">Practice</button><button class="pend-btn pend-regatta" data-kind="regatta">Regatta</button></div>` : ""}
      </div>
    </article>`;
  }).join("");
  for (const card of box.querySelectorAll(".sess-card")) {
    const s = sails.find((x) => String(x.garmin_id) === card.dataset.id);
    if (s.unrecorded) { wireUnrecorded(card, s); continue; }
    card.addEventListener("click", (e) => { if (!e.target.closest(".sess-more, .pend-btns, .unrec-link")) ctx.open(s); });
    for (const b of card.querySelectorAll(".pend-btn")) b.addEventListener("click", (e) => { e.stopPropagation(); ctx.tag.setKind(s, b.dataset.kind); });
    card.querySelector(".sess-more")?.addEventListener("click", (e) => { e.stopPropagation(); openMenu(e.currentTarget, s); });
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === card) ctx.open(s); });
    fillWeather(s, card);
    queueCardMap(s, card.querySelector(".sess-map"));
  }
}

// Your team's place, and "Results on TechScore" when the regatta has a link.
// (The card itself opens the session; only the link opens TechScore.)
function resultsLink(s) {
  const r = s.kind === "regatta" ? regattaOf(s.regatta_id) : null;
  if (!r?.techscore_url) return "";
  const res = resultsOf(r);
  return `<div class="sess-result">${res ? `<b>${ordinal(res.place)} of ${res.teams}</b>` : ""}<a class="sess-line unrec-link" href="${esc(r.techscore_url)}" target="_blank" rel="noopener">Results on TechScore ›</a></div>`;
}

// "Race 5B 9th · 6B 9th", for a regatta with no session to open.
function racesLine(r) {
  const res = resultsOf(r);
  if (!res?.races?.length) return "";
  return `<div class="sess-line unrec-wx">${ICON.trophy}<span>${esc(res.races.map((x) => `${x} ${ordinal(finishIn(res, x))}`).join(" · "))}</span></div>`;
}

// A regatta sailed without the watch: no map, just its name, days and place.
// Clicking it opens its TechScore page when it has one.
function unrecordedCardHTML(s) {
  const r = regattaOf(s.regatta_id);
  const first = startOf(s);
  const last = new Date(`${s.days[s.days.length - 1]}T12:00:00`);
  const when = s.days.length > 1 ? `${shortDate(first)} – ${longDate(last)}` : longDate(first);
  return `<article class="sess-card unrec-card" data-id="${s.garmin_id}" tabindex="0" aria-label="${esc(s.name)}, no track recorded">
      <div class="sess-map unrec-map"><b>No track recorded</b></div>
      <div class="sess-info">
        <div class="sess-title"><span class="sess-boat">${ICON.boat}</span>${ymd(first)}</div>
        <div class="sess-date">${when}</div>
        <div class="sess-sub"><span><span data-place="${s.garmin_id}">${esc(placeOf(s))}</span>${hostOf(s)}</span> · ${esc(when)}</div>
        <div class="sess-tag"><span class="kind-tag kind-regatta">Regatta · ${esc(s.name)}</span></div>
        <div class="sess-line sess-place">${ICON.pin}<span><span data-place="${s.garmin_id}">${esc(placeOf(s))}</span>${hostOf(s)}</span></div>
        ${unrecordedWeather(r)}
        ${racesLine(r)}
        ${resultsLink(s)}
        ${ctx.tag ? `<button class="sess-more" aria-label="More for this regatta" aria-haspopup="menu">${ICON.dots}</button>` : ""}
      </div>
    </article>`;
}

// Wind and air for the time you gave, filled in by the sync job.
function unrecordedWeather(r) {
  if (!r?.sailed_at) return "";
  const at = new Date(r.sailed_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const w = r.weather?.wind, air = r.weather?.air?.f;
  if (!r.weather || (r.weather_for && new Date(r.weather_for).getTime() !== new Date(r.sailed_at).getTime())) {
    return `<div class="sess-line unrec-wx">${ICON.wind}<span>Wind for ${at} comes with the next sync</span></div>`;
  }
  const bits = [];
  if (w?.avg_kn != null) bits.push(`${Math.round(w.avg_kn)} kts${w.from_text ? ` ${w.from_text}` : ""}${w.gust_kn != null ? `, gusts ${Math.round(w.gust_kn)}` : ""}`);
  if (air != null) bits.push(`${Math.round(air)}°F`);
  return `<div class="sess-line unrec-wx">${ICON.wind}<span>${bits.length ? `${esc(bits.join(" · "))} around ${at}` : `No weather found for ${at}`}</span></div>`;
}

function wireUnrecorded(card, s) {
  const url = regattaOf(s.regatta_id)?.techscore_url;
  const go = () => { if (url) window.open(url, "_blank", "noopener"); };
  if (!url) card.classList.add("no-link");
  card.addEventListener("click", (e) => { if (!e.target.closest(".sess-more, .unrec-link")) go(); });
  card.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === card) go(); });
  card.querySelector(".sess-more")?.addEventListener("click", (e) => { e.stopPropagation(); openMenu(e.currentTarget, s); });
}

// The little menu behind each card's three dots: change practice / regatta,
// edit the regatta, remove.
let menuEl = null;
function closeMenu() {
  if (!menuEl) return;
  menuEl.classList.remove("show");
  const el = menuEl; menuEl = null;
  setTimeout(() => el.remove(), 140);
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("keydown", escKey);
}
const outside = (e) => { if (menuEl && !menuEl.contains(e.target) && !e.target.closest(".sess-more")) closeMenu(); };
const escKey = (e) => { if (e.key === "Escape") closeMenu(); };
function openMenu(btn, s) {
  const again = menuEl?.dataset.id === String(s.garmin_id);
  closeMenu();
  if (again) return; // second click on the dots closes it
  menuEl = document.createElement("div");
  menuEl.className = "pop-menu";
  menuEl.dataset.id = s.garmin_id;
  menuEl.setAttribute("role", "menu");
  const items = [];
  if (s.unrecorded) {
    items.push(["edit", ICON.pencil, "Edit regatta"], ["delete", ICON.trash, "Delete regatta", "pop-danger"]);
  } else if (s.group) {
    // Several sessions: take one out (it goes back to Pending) to change it.
    if (ctx.tag) {
      items.push(["edit", ICON.pencil, "Edit regatta name or link"]);
      const time = (x) => startOf(x).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      s.group.forEach((x, i) => items.push([`out-${i}`, ICON.clock, `Move ${time(x)} to Pending`]));
    }
  } else if (ctx.tag) {
    if (s.kind !== "practice") items.push(["practice", ICON.flag, "Mark as practice"]);
    items.push(["regatta", ICON.trophy, s.kind === "regatta" ? "Change regatta" : "Mark as regatta"]);
    if (s.kind === "regatta" && regattaOf(s.regatta_id)) items.push(["edit", ICON.pencil, "Edit regatta name or link"]);
    if (s.kind) items.push(["pending", ICON.clock, "Move back to Pending"]);
  }
  if (!s.unrecorded && !s.group && ctx.remove) items.push(["remove", ICON.trash, "Remove", "pop-danger"]);
  menuEl.innerHTML = items.map(([a, icon, label, cls]) => `<button role="menuitem" data-a="${a}"${cls ? ` class="${cls}"` : ""}>${icon}<span>${label}</span></button>`).join("");
  menuEl.addEventListener("click", (e) => {
    const a = e.target.closest("button")?.dataset.a;
    if (!a) return;
    e.stopPropagation();
    closeMenu();
    if (a.startsWith("out-")) ctx.tag.setKind(s.group[+a.slice(4)], null);
    else if (a === "remove") ctx.remove(s);
    else if (a === "delete") ctx.tag.deleteUnrecorded(s);
    else if (a === "edit") ctx.tag.editRegatta(s);
    else ctx.tag.setKind(s, a === "pending" ? null : a);
  });
  document.body.append(menuEl);
  const r = btn.getBoundingClientRect();
  const w = menuEl.offsetWidth, h = menuEl.offsetHeight;
  const up = r.bottom + 6 + h > window.innerHeight - 8; // no room below: open upwards
  menuEl.style.left = `${Math.max(8, r.right - w)}px`;
  menuEl.style.top = `${up ? r.top - 6 - h : r.bottom + 6}px`;
  menuEl.style.transformOrigin = up ? "bottom right" : "top right";
  requestAnimationFrame(() => menuEl?.classList.add("show"));
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", escKey);
  menuEl.querySelector("button").focus();
}
window.addEventListener("scroll", closeMenu, true);

// A sail was cut: draw its card picture and centre again next time.
export function forgetSail(id) {
  const p = pics.get(String(id));
  if (p) { URL.revokeObjectURL(p.url); pics.delete(String(id)); }
  picDelete(id);
  if (meta[id]) { delete meta[id].c; saveMeta(); }
}

// ---------- putting it together ----------

function applySeason(key) {
  const opts = seasonOptions(ctx.sails);
  season = opts.find((o) => o.key === key) || opts[opts.length - 1];
  $("dash-title").textContent = `${season.label} Performance Log`;
  $("season-select").value = season.key;
  const inS = ofType(ctx.sails).filter((s) => inSeason(s, season));
  renderStats(inS);
  renderCalendar(inS);
  renderOverview(groupRegattas(inS));
}

// Pending: new sessions waiting for you to mark them practice or regatta
// (edit login only). Everyone else sees them with the rest, without a tag.
function renderPending() {
  const list = ctx.tag ? ctx.sails.filter((s) => !s.kind) : [];
  $("pending").hidden = !list.length;
  $("pending-count").textContent = list.length;
  $("pending-all").hidden = list.length < 2;
  $("pending-all").onclick = () => ctx.tag.allPractice(list);
  if (list.length) renderSessions(list, $("pending-cards"), true);
  else $("pending-cards").replaceChildren();
  return list;
}

function renderRecent() {
  $("add-regatta").hidden = !ctx.tag;
  $("add-regatta").onclick = () => ctx.tag.addUnrecorded();
  const pend = new Set(ctx.tag ? ctx.sails.filter((s) => !s.kind).map((s) => s.garmin_id) : []);
  const list = ofType(ctx.sails).filter((s) => !pend.has(s.garmin_id));
  $("sessions-none").hidden = list.length > 0;
  $("sessions-none").textContent = type === "practice" ? "No practice sessions yet." : type === "regatta" ? "No regatta sessions yet." : "Nothing here yet: mark the sessions above as practice or regatta.";
  renderSessions(groupRegattas(list));
}

// sails: newest first. loadTrack(sail) -> track JSON. open(sail) shows it.
// remove(sail): asks and removes it (left out for guest accounts).
// tag: { setKind(sail, kind), editRegatta(sail), allPractice(sails) } for the
// edit login, null for guests.
// loadPicture(path) -> a card picture the sync drew (a Blob).
export function renderDashboard(sails, loadTrack, open, remove = null, tag = null, loadPicture = null) {
  ctx = { sails, loadTrack, open, remove, tag, loadPicture };
  const tsel = $("type-select");
  tsel.value = type;
  tsel.onchange = () => { type = tsel.value; applySeason(season.key); renderRecent(); };
  const opts = seasonOptions(sails);
  const sel = $("season-select");
  sel.innerHTML = opts.map((o) => `<option value="${o.key}">${esc(o.label)}</option>`).join("");
  sel.onchange = () => applySeason(sel.value);
  $("dash-empty").hidden = sails.length > 0;
  $("dash-body").hidden = sails.length === 0;
  if (!sails.length) return;
  // Start on the season of the newest sail (Fall 2026 rather than all of 2026),
  // or stay on the one you picked when the dashboard is rebuilt.
  const keep = season && opts.some((o) => o.key === season.key) ? season.key : null;
  applySeason(keep || seasonsFor(startOf(sails[0]))[0].key);
  renderPending();
  renderRecent();
}

// Coming back from a sail: maps that were hidden need to re-measure.
export function showAgain() {
  if (overview) overview.invalidateSize();
}

// supabase-js, pinned and bundled into one file (see vendor/README.md)
import { createClient } from "./vendor/supabase-js-2.120.1.js";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./config.js";
import { applyBasemap, getSetting, saveSetting } from "./basemap.js";
import { smoothSpeeds as timelineSpeeds } from "./timeline.js";
import { renderDashboard, showAgain, ymd, forgetSail } from "./dashboard.js";
import { pickRegatta, editRegatta, unrecordedBox, pickRace } from "./regattas.js";
import { findRaces, matchRaces, myRaces, joinTracks, trackPart, resultsOf, finishIn, ordinal } from "./regatta-races.js";
import { isEditor, initEdits, editsSnapshot, restoreEdits, applyEdits, editOf, saveEdit, saveEdits, regattaOf, withUnrecorded, regattaSessions, saveRegatta, deleteRegatta, canEdit, cutTrack, mergeCuts, statsAfterCuts, savesCutMax, acrossPause, confirmBox, toast } from "./edits.js";

// Phones and desktops both get the v2 dashboard (style.css lays it out
// one column on a phone).

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const $ = (id) => document.getElementById(id);

const KN_PER_MPS = 3600 / 1852;
let map = null;
let trackLayer = null;
let sailsCache = null;
let sailsRaw = null; // straight from the database, before your removals and cuts
let trackBounds = null;
let trackCenter = null;

// Speed colours: a smooth blue -> teal -> green -> yellow -> red scale,
// relative to this sail's top speed.
const STOPS = [[43, 108, 216], [31, 179, 196], [92, 207, 90], [242, 194, 48], [232, 83, 43]];
export function speedColor(kn, maxKn) {
  const t = Math.max(0, Math.min(1, (kn ?? 0) / (maxKn || 1))) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(t));
  const f = t - i;
  const [r, g, b] = STOPS[i].map((c, k) => Math.round(c + (STOPS[i + 1][k] - c) * f));
  return `rgb(${r},${g},${b})`;
}

// Speed averaged over a time-centred window, so GPS jitter doesn't make the
// track flicker between colours.
export function smoothSpeeds(points, windowS = 10) {
  const half = windowS / 2;
  const out = new Array(points.length);
  let lo = 0, hi = 0, sum = 0, n = 0;
  for (let i = 0; i < points.length; i++) {
    const t = points[i][0];
    while (hi < points.length && points[hi][0] <= t + half) {
      if (points[hi][3] != null) { sum += points[hi][3]; n++; }
      hi++;
    }
    while (points[lo][0] < t - half) {
      if (points[lo][3] != null) { sum -= points[lo][3]; n--; }
      lo++;
    }
    out[i] = n ? Math.max(0, sum / n) : 0;  // running sums can drift a hair below 0, which shows as "-0.0"
  }
  return out;
}

function show(view, title) {
  // Remember where the dashboard was scrolled to, for coming back from a sail.
  if (!$("dash-view").hidden && view !== "dash-view") dashScroll = $("dash-view").scrollTop;
  for (const id of ["signin-view", "dash-view", "settings-view", "sail-view"]) $(id).hidden = id !== view;
  // The sail view is a full-screen map with its own floating buttons.
  document.querySelector("header").hidden = view === "sail-view" || view === "signin-view";
  $("settings-btn").hidden = view !== "dash-view";
  $("settings-back").hidden = view !== "settings-view";
  $("title").textContent = title;
}

let dashScroll = 0;
let dashBuiltFor = null;

function buildDashboard(sails) {
  if (dashBuiltFor !== sails) {
    renderDashboard(sails, loadTrack, (s) => (location.hash = `#sail/${s.garmin_id}`), canEdit() ? removeSail : null, canEdit() ? tagger : null, downloadPicture);
    dashBuiltFor = sails;
  } else {
    showAgain();
  }
}

async function showDashboard() {
  show("dash-view", "Dashboard");
  try {
    // First open: show the saved copy at once, then refresh it from the
    // database and redraw only if something changed.
    const saved = sailsCache ? null : await savedSails();
    if (saved) {
      buildDashboard(saved);
      $("dash-view").scrollTop = dashScroll;
      const before = dashData();
      sailsCache = null;
      let fresh;
      try { fresh = await loadSails(); } catch (e) {
        sailsCache = saved; // offline: keep showing the saved copy
        console.warn("Couldn't refresh the sessions", e);
        return;
      }
      if (dashData() === before) { dashBuiltFor = fresh; return; } // nothing new
      if ($("dash-view").hidden) return; // you've opened a session: redrawn when you come back
      const top = $("dash-view").scrollTop;
      buildDashboard(fresh);
      $("dash-view").scrollTop = top;
      return;
    }
    buildDashboard(await loadSails());
    $("dash-view").scrollTop = dashScroll;
  } catch (e) {
    $("dash-empty").hidden = false;
    $("dash-empty").textContent = `Couldn't load sessions: ${e.message}`;
  }
}

function fmtDuration(s) {
  if (!s) return "";
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
const fmtNm = (m) => (m ? `${(m / 1852).toFixed(2)} nm` : "");

// Sign in

// Supabase accounts need an email address, so an ID like "guest" is turned into
// "guest@mdsails.pages.dev" behind the scenes. No email is ever sent there.
// Anything with an @ is used as-is, so older email accounts still work.
const ID_DOMAIN = "mdsails.pages.dev";
function idToEmail(id) {
  id = id.trim().toLowerCase();
  return id.includes("@") ? id : `${id}@${ID_DOMAIN}`;
}

async function signIn(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  const submit = $("signin-submit");
  $("signin-error").textContent = "";
  if (!form.get("id").trim() || !form.get("password")) {
    $("signin-error").textContent = "Enter your ID and password.";
    return;
  }
  submit.disabled = true;
  submit.textContent = "Signing in…";
  // One ID, two passwords: the guest password signs in to <id>@..., the edit
  // password to the ID's twin account <id>.admin@..., which may remove and
  // cut sessions (see supabase/sail_edits.sql). Try the view one first.
  const email = idToEmail(form.get("id").trim());
  const password = form.get("password");
  let { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error?.message === "Invalid login credentials" && email.endsWith(`@${ID_DOMAIN}`)) {
    ({ error } = await supabase.auth.signInWithPassword({ email: email.replace("@", ".admin@"), password }));
  }
  submit.disabled = false;
  submit.textContent = "Sign in";
  if (error) {
    $("signin-error").textContent =
      error.message === "Invalid login credentials" ? "Wrong ID or password." : error.message;
  } else route();
}

function toggleReveal() {
  const input = $("signin-password"), btn = $("signin-reveal");
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  btn.textContent = show ? "Hide" : "Show";
  btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
  btn.setAttribute("aria-pressed", String(show));
}

// List of sails

// "preview" is the small per-session preview the sync saves (course line,
// centre, weather, place name), and the bounds frame the card's map. The
// preview column only exists once supabase/session_previews.sql has run.
const SAIL_COLUMNS = "garmin_id,name,start_time,duration_s,distance_m,avg_speed_kn,max_speed_kn,track_path,south,west,north,east";
let previewColumn = true;
async function fetchSails() {
  const ask = () => supabase
    .from("sails")
    .select(previewColumn ? `${SAIL_COLUMNS},preview` : SAIL_COLUMNS)
    .order("start_time", { ascending: false });
  let res = await ask();
  if (res.error && previewColumn && /preview/.test(res.error.message || "")) {
    previewColumn = false;
    res = await ask();
  }
  if (res.error) throw res.error;
  return res.data;
}

// The last sessions list is kept on this device, so the dashboard shows
// straight away next time while a fresh copy loads (see showDashboard).
const DASH_COPY_KEY = "mdsails.dashboard.v1";
async function signedInEmail() {
  const { data } = await supabase.auth.getSession();
  return data.session?.user?.email || "";
}
function readDashCopy(email) {
  try {
    const copy = JSON.parse(localStorage.getItem(DASH_COPY_KEY));
    return copy?.email === email && Array.isArray(copy.sails) ? copy : null;
  } catch { return null; }
}
let copyEmail = "";
function saveDashCopy(email = copyEmail) {
  copyEmail = email;
  if (!email || !sailsRaw) return;
  try {
    localStorage.setItem(DASH_COPY_KEY, JSON.stringify({ email, sails: sailsRaw, ...editsSnapshot() }));
  } catch { /* full or blocked: just no quick start next time */ }
}
const forgetDashCopy = () => { try { localStorage.removeItem(DASH_COPY_KEY); } catch { /* blocked */ } };
const dashData = () => JSON.stringify({ sails: sailsRaw, ...editsSnapshot() });

async function loadSails() {
  if (sailsCache) return sailsCache;
  // The sessions, your edits and the regattas are all asked for at once.
  const [data] = await Promise.all([fetchSails(), initEdits(supabase)]);
  sailsRaw = data;
  sailsCache = withUnrecorded(applyEdits(sailsRaw));
  saveDashCopy(await signedInEmail());
  return sailsCache;
}

// The saved copy, if there is one for this login. Used once per app start.
let triedDashCopy = false;
async function savedSails() {
  if (triedDashCopy) return null;
  triedDashCopy = true;
  const copy = readDashCopy(await signedInEmail());
  if (!copy) return null;
  copyEmail = copy.email;
  await restoreEdits(supabase, copy);
  sailsRaw = copy.sails;
  sailsCache = withUnrecorded(applyEdits(sailsRaw));
  return sailsCache;
}

// One sail on the map

// Always check for a newer copy of the track (the sync can add wind, weather
// and tacks to a sail after it was first saved). "no-cache" still lets the
// browser reuse its copy when the file hasn't changed.
async function downloadTrack(sail) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/tracks/${sail.track_path}`, {
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${data.session?.access_token}` },
    cache: "no-cache",
  });
  if (!res.ok) throw new Error(`track download failed (${res.status})`);
  const buf = await res.arrayBuffer();
  try {
    return await unpackTrack(buf);
  } catch (e) {
    // Say what actually arrived, so a bad file can be told from a bad unpack.
    const head = [...new Uint8Array(buf, 0, Math.min(4, buf.byteLength))].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    console.warn("Track", sail.track_path, res.headers.get("content-type"), res.headers.get("content-encoding"), buf.byteLength, "bytes, starts", head);
    throw new Error(`${e.message} (${sail.track_path}, ${buf.byteLength} bytes starting ${head || "empty"})`);
  }
}

// Tracks are saved packed (sailing/trackfile.py, keep the two in step): the
// JSON is gzipped, and the points are columns of differences from the value
// before, in whole units. This turns them back into rows of
// [seconds, lat, lon, knots, heading]. Older tracks are plain JSON rows.
const TRACK_COLUMNS = [["t", 1], ["lat", 1e6], ["lon", 1e6], ["kn", 100], ["hdg", 1]];
async function unpackTrack(buf) {
  let bytes = new Uint8Array(buf);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const doc = JSON.parse(new TextDecoder().decode(bytes));
  if (!doc.cols) return doc;
  const cols = TRACK_COLUMNS.map(([name, scale]) => {
    let last = 0;
    return doc.cols[name].map((d) => (d == null ? null : scale === 1 ? (last += d) : (last += d) / scale));
  });
  doc.fields = TRACK_COLUMNS.map(([name]) => name);
  doc.points = cols[0].map((_, i) => cols.map((c) => c[i]));
  delete doc.cols;
  delete doc.v;
  return doc;
}

// Tracks fetched in the last few minutes are reused, so opening a session the
// dashboard already downloaded (or that you just looked at) doesn't wait for
// the network again. Older than TRACK_FRESH_MS, it is checked again as above.
const TRACK_FRESH_MS = 10 * 60 * 1000;
const TRACKS_KEPT = 30;
const recentTracks = new Map(); // track_path -> { at, promise }, oldest first
function loadTrack(sail) {
  const key = sail.track_path;
  const hit = recentTracks.get(key);
  if (hit && Date.now() - hit.at < TRACK_FRESH_MS) {
    recentTracks.delete(key);
    recentTracks.set(key, hit); // now the most recent
    return hit.promise;
  }
  const promise = downloadTrack(sail);
  const entry = { at: Date.now(), promise };
  recentTracks.delete(key);
  recentTracks.set(key, entry);
  promise.catch(() => { if (recentTracks.get(key) === entry) recentTracks.delete(key); });
  while (recentTracks.size > TRACKS_KEPT) recentTracks.delete(recentTracks.keys().next().value);
  return promise;
}

// Start downloading a session's track the moment a finger or mouse button
// goes down on its card, before the click opens it.
document.addEventListener("pointerdown", (e) => {
  const card = e.target.closest?.(".sess-card[data-id]");
  if (!card || e.target.closest(".sess-more, .pend-btns, .unrec-link") || !sailsCache) return;
  const sail = sailsCache.find((s) => String(s.garmin_id) === card.dataset.id);
  if (sail?.track_path && !sail.unrecorded) loadTrack(sail).catch(() => { /* the click shows the error */ });
}, { passive: true });

// A session card picture the sync drew (in the tracks bucket, see
// sailing/tile_pictures.py). Asked for once per device; the dashboard keeps it.
async function downloadPicture(path) {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/tracks/${path}`, {
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${data.session?.access_token}` },
  });
  if (!res.ok) throw new Error(`picture download failed (${res.status})`);
  return res.blob();
}

// Settings page (choices are saved on this phone by basemap.js).

async function showSettings() {
  show("settings-view", "Settings");
  // Who is signed in, and whether it's the admin (edit) login.
  const { data } = await supabase.auth.getSession();
  const email = data.session?.user?.email || "";
  const admin = isEditor(email);
  const id = email.endsWith(`@${ID_DOMAIN}`) ? email.split("@")[0].replace(/\.admin$/, "") : email;
  $("account-id").textContent = `Signed in as ${id.charAt(0).toUpperCase()}${id.slice(1)}`;
  $("account-badge").textContent = admin ? "Admin" : "Guest";
  $("account-badge").classList.toggle("admin", admin);
  for (const r of document.querySelectorAll('input[name="source"]')) {
    r.checked = r.value === getSetting("source");
    r.onchange = () => saveSetting("source", r.value);
  }
  const marks = $("seamarks-setting");
  marks.checked = getSetting("seamarks") === "on";
  marks.onchange = () => saveSetting("seamarks", marks.checked ? "on" : "off");
}

// Satellite button: swaps the drawn map for satellite photos and back.
function updateSatButton() {
  const on = getSetting("satellite") === "on";
  $("sat-btn").setAttribute("aria-pressed", on);
  $("sat-btn").setAttribute("aria-label", on ? "Show map" : "Show satellite");
  $("sat-btn").classList.toggle("on", on);
}
$("sat-btn").onclick = () => {
  saveSetting("satellite", getSetting("satellite") === "on" ? "off" : "on");
  updateSatButton();
  if (map) applyBasemap(map, trackCenter);
};
updateSatButton();

function drawTrack(points, maxKn, pauses = [], races = []) {
  if (!map) {
    // No +/- buttons: pinch to zoom on the phone.
    map = L.map("map", { zoomControl: false, preferCanvas: true, maxZoom: 22 });
    // OpenStreetMap's licence needs its credit on the map; the "Leaflet" part doesn't.
    map.attributionControl.setPrefix(false);
    map.on("click", () => litPair && litPair()); // tapping the map un-lights a pause pair
  }
  const lats = points.map((p) => p[1]), lons = points.map((p) => p[2]);
  trackCenter = [(Math.min(...lats) + Math.max(...lats)) / 2, (Math.min(...lons) + Math.max(...lons)) / 2];
  applyBasemap(map, trackCenter);
  if (trackLayer) trackLayer.remove();
  trackLayer = L.layerGroup().addTo(map);

  // Join consecutive points of the same colour band into one line, so a
  // long sail draws quickly on a phone. Break the line across GPS gaps and
  // pauses (paused time is on the dock or the coach boat, not sailing).
  const BANDS = 40;
  const smooth = smoothSpeeds(points, 10);
  const band = (i) => Math.min(BANDS - 1, Math.floor((smooth[i] / (maxKn || 1)) * BANDS));
  let seg = [0];
  for (let i = 1; i < points.length; i++) {
    const gap = points[i][0] - points[i - 1][0] > 10 || acrossPause(points[i - 1][0], points[i][0], pauses);
    if (gap || band(i) !== band(seg[0])) {
      if (!gap) seg.push(i);
      flush(seg);
      seg = [i];
    } else seg.push(i);
  }
  flush(seg);

  function flush(idx) {
    if (idx.length < 2) return;
    const avg = idx.reduce((a, i) => a + smooth[i], 0) / idx.length;
    L.polyline(idx.map((i) => [points[i][1], points[i][2]]), { color: speedColor(avg, maxKn), weight: 4 }).addTo(trackLayer);
  }

  const first = points[0], last = points[points.length - 1];
  L.circleMarker([first[1], first[2]], { radius: 7, color: "#1b8a3a", fillOpacity: 1 }).bindTooltip("Start").addTo(trackLayer);
  L.circleMarker([last[1], last[2]], { radius: 7, color: "#000", fillOpacity: 1 }).bindTooltip("Finish").addTo(trackLayer);
  // Pause and resume: small round badges, smaller than Start and Finish.
  // Pauses under a minute (a stray button press) get no badges, to keep the map clean.
  for (const [a, b] of pauses) {
    if (b - a < MIN_PAUSE_BADGE_S) continue;
    let before = null, after = null;
    for (const p of points) {
      if (p[0] <= a) before = p;
      else if (p[0] >= b) { after = p; break; }
    }
    const pair = [];
    if (before) pair.push(pauseMarker(before, "pause", `Paused ${fmtClock(a, b)}`));
    if (after) pair.push(pauseMarker(after, "resume", `Resumed after ${fmtDuration(Math.max(60, b - a))}`));
    linkPair(pair);
  }
  // Races, numbered: a filled badge at the start, a hollow one at the finish.
  races.forEach(([from, to], i) => {
    raceMarker(from, i + 1, "start");
    if (to !== null) raceMarker(to, i + 1, "finish");
  });
  function raceMarker(t, n, end) {
    const p = points.reduce((best, q) => (Math.abs(q[0] - t) < Math.abs(best[0] - t) ? q : best));
    L.marker([p[1], p[2]], {
      icon: L.divIcon({ className: `race-badge race-${end}`, html: `<span>${n}</span>`, iconSize: [20, 20], iconAnchor: [10, 10] }),
      keyboard: false,
      zIndexOffset: end === "start" ? 610 : 600, // above the pause, tack and gybe badges
    }).bindTooltip(`Race ${n} ${end}`).addTo(trackLayer);
  }
  trackBounds = L.latLngBounds(points.map((p) => [p[1], p[2]]));
  map.invalidateSize();
  fitTrack();
}

const MIN_PAUSE_BADGE_S = 60;
const PAUSE_ICONS = {
  pause: '<svg viewBox="0 0 14 14" width="14" height="14"><circle cx="7" cy="7" r="6" fill="#fff" stroke="#e08a00" stroke-width="2"/><path d="M5.3 4.5v5M8.7 4.5v5" stroke="#1b2733" stroke-width="1.6" stroke-linecap="round"/></svg>',
  resume: '<svg viewBox="0 0 14 14" width="14" height="14"><circle cx="7" cy="7" r="6" fill="#fff" stroke="#1b8a3a" stroke-width="2"/><path d="M5.6 4.4v5.2L9.6 7z" fill="#1b2733"/></svg>',
};
function pauseMarker(p, kind, label) {
  return L.marker([p[1], p[2]], {
    icon: L.divIcon({ className: "pause-badge", html: PAUSE_ICONS[kind], iconSize: [14, 14], iconAnchor: [7, 7] }),
    keyboard: false,
    riseOnHover: true,
    zIndexOffset: 500, // above the tack and gybe badges, which are bigger
  }).bindTooltip(label).addTo(trackLayer);
}

// Hovering (or tapping, on a phone) a pause badge enlarges it and its
// partner and joins them with a dashed line, so you can see which resume
// goes with which pause.
let litPair = null;
function linkPair(pair) {
  if (pair.length < 2) return;
  const link = L.polyline(pair.map((m) => m.getLatLng()), { color: "#1b2733", weight: 2, dashArray: "5 6", opacity: 0.8, interactive: false });
  const on = () => {
    if (litPair && litPair !== off) litPair();
    for (const m of pair) { m.getElement()?.classList.add("lit"); m.setZIndexOffset(2000); }
    link.addTo(trackLayer);
    litPair = off;
  };
  function off() {
    for (const m of pair) { m.getElement()?.classList.remove("lit"); m.setZIndexOffset(500); }
    link.remove();
    if (litPair === off) litPair = null;
  }
  for (const m of pair) {
    m.on("mouseover", on).on("mouseout", off);
    m.on("click", (e) => { L.DomEvent.stopPropagation(e); litPair === off ? off() : on(); });
  }
}
// "for 25 min" for a pause from a to b seconds
function fmtClock(a, b) { return `for ${fmtDuration(Math.max(60, b - a))}`; }

// Fit the course into the part of the map the panels don't cover.
function fitTrack() {
  if (!map || !trackBounds) return;
  const sheetH = $("sheet").classList.contains("open") ? $("sheet").offsetHeight : peekHeight();
  map.fitBounds(trackBounds, { animate: false, paddingTopLeft: [24, 72], paddingBottomRight: [24, sheetH + 24] });
}

// Pull-up panel: tap the handle, or drag it up or down.
// Closed, the panel still shows its handle and the four stats.
function peekHeight() {
  return $("sheet-handle").offsetHeight + $("race-bar").offsetHeight + $("sail-stats").offsetHeight;
}
function updatePeek() {
  if (!$("sheet").classList.contains("open")) document.documentElement.style.setProperty("--peek-h", `${peekHeight()}px`);
}
window.addEventListener("resize", updatePeek);

function setSheet(open) {
  const sheet = $("sheet");
  sheet.style.transform = "";
  sheet.classList.toggle("open", open);
  updatePeek();
  $("sheet-handle").setAttribute("aria-expanded", open);
  $("sheet-handle").setAttribute("aria-label", open ? "Hide speed timeline" : "Show speed timeline");
  // Opening can cover the course, so move the map up if it would be hidden.
  if (open && map && trackBounds) {
    const visible = L.latLngBounds(
      map.containerPointToLatLng([0, 0]),
      map.containerPointToLatLng([map.getSize().x, map.getSize().y - sheet.offsetHeight])
    );
    if (!visible.contains(trackBounds)) fitTrack();
  }
}

function initSheet() {
  const sheet = $("sheet"), handle = $("sheet-handle");
  let startY = null, moved = 0, wasOpen = false;
  const closedOffset = () => sheet.offsetHeight - peekHeight();
  // Tapping the stats while closed opens the panel too.
  $("sail-stats").addEventListener("click", () => { if (!sheet.classList.contains("open")) setSheet(true); });
  handle.addEventListener("pointerdown", (e) => {
    startY = e.clientY; moved = 0; wasOpen = sheet.classList.contains("open");
    handle.setPointerCapture(e.pointerId);
    sheet.classList.add("dragging");
  });
  handle.addEventListener("pointermove", (e) => {
    if (startY === null) return;
    moved = e.clientY - startY;
    const base = wasOpen ? 0 : closedOffset();
    const y = Math.max(0, Math.min(closedOffset(), base + moved));
    sheet.style.transform = `translateY(${y}px)`;
  });
  const end = () => {
    if (startY === null) return;
    startY = null;
    sheet.classList.remove("dragging");
    // A tap toggles; a drag goes the way you pulled it.
    if (Math.abs(moved) < 8) setSheet(!wasOpen);
    else setSheet(moved < 0);
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  handle.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSheet(!sheet.classList.contains("open")); }
  });
}

// After a removal or cut: rebuild the list of sails from the saved edits.
function refreshSails() { sailsCache = withUnrecorded(applyEdits(sailsRaw)); saveDashCopy(); }

async function removeSail(s) {
  const ok = await confirmBox({
    title: "Remove this session?",
    text: `${ymd(new Date(s.start_time))} will disappear from your sessions, stats and calendar. New syncs won't bring it back.`,
    ok: "Remove",
  });
  if (!ok) return;
  try {
    await saveEdit(s.garmin_id, { removed: true });
  } catch (e) { return toast(`Couldn't remove it: ${e.message}`); }
  refreshSails();
  await showDashboard();
  toast("Session removed", async () => {
    await saveEdit(s.garmin_id, { removed: false });
    refreshSails();
    showDashboard();
  });
}

// Practice or regatta. kind null puts a session back in Pending.
async function setKind(s, kind) {
  const before = editOf(s.garmin_id) || {};
  const undoTo = { kind: before.kind || null, regatta_id: before.regatta_id || null };
  let regatta_id = null;
  if (kind === "regatta") {
    regatta_id = await pickRegatta(s, sailsCache || []);
    if (!regatta_id) return; // cancelled
  }
  try {
    await saveEdit(s.garmin_id, { kind, regatta_id });
  } catch (e) { return toast(`Couldn't save it: ${e.message}`); }
  refreshSails();
  await showDashboard();
  const day = ymd(new Date(s.start_time));
  const what = kind === "practice" ? "practice" : kind === "regatta" ? regattaOf(regatta_id)?.name || "regatta" : "Pending";
  toast(kind ? `${day} marked as ${what}` : `${day} moved back to Pending`, async () => {
    await saveEdit(s.garmin_id, undoTo);
    refreshSails();
    showDashboard();
  });
}

async function allPractice(list) {
  const ok = await confirmBox({
    title: `Mark all ${list.length} as practice?`,
    text: "Every session in Pending becomes a practice. You can still change any of them to a regatta from its card's menu.",
    ok: "Mark all",
  });
  if (!ok) return;
  const ids = list.map((s) => s.garmin_id);
  try {
    await saveEdits(ids, { kind: "practice", regatta_id: null });
  } catch (e) { return toast(`Couldn't save it: ${e.message}`); }
  refreshSails();
  await showDashboard();
  toast(`${ids.length} sessions marked as practice`, async () => {
    await saveEdits(ids, { kind: null, regatta_id: null });
    refreshSails();
    showDashboard();
  });
}

// A regatta sailed without the watch: add one, change it, or delete it.
async function addUnrecorded() {
  const r = await unrecordedBox();
  if (!r) return;
  refreshSails();
  await showDashboard();
  toast(`${r.name} added`);
}

async function deleteUnrecorded(s) {
  const ok = await confirmBox({
    title: "Delete this regatta?",
    text: `${s.name} will disappear from your calendar, map and sessions.`,
    ok: "Delete",
  });
  if (!ok) return;
  try { await deleteRegatta(s.regatta_id); } catch (e) { return toast(`Couldn't delete it: ${e.message}`); }
  refreshSails();
  await showDashboard();
  toast("Regatta deleted");
}

async function changeRegatta(s) {
  if (s.unrecorded ? await unrecordedBox(s.regatta_id) : await editRegatta(s.regatta_id)) {
    refreshSails();
    await showDashboard();
    toast("Regatta saved");
  }
}

const tagger = { setKind, allPractice, editRegatta: changeRegatta, addUnrecorded, deleteUnrecorded };

const fmtCut = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);

// What's on screen: { id, sails, tracks (uncut), cut (tracks with your cuts
// left out), track (all of them joined), offsets, regatta, races, race }.
// A regatta's sessions are shown together, so there can be several.
let current = null;

// A stretch of the joined track, as the parts of each session it covers:
// [{ i, from, to }] in that session's own seconds.
function sessionParts(from, to) {
  return current.cut.map((t, i) => {
    const first = t.points[0]?.[0] ?? 0, last = t.points[t.points.length - 1]?.[0] ?? 0;
    return { i, from: Math.max(first, from - current.offsets[i]), to: Math.min(last, to - current.offsets[i]) };
  }).filter((p) => p.to > p.from);
}

document.addEventListener("trim-request", async (e) => {
  if (!current || !canEdit()) return;
  const { from, to } = e.detail;
  const { id, sails, tracks } = current;
  const jobs = sessionParts(from, to).map((p) => {
    const sid = String(sails[p.i].garmin_id);
    const before = editOf(sid)?.cuts || [];
    return { sid, track: tracks[p.i], raw: sailsRaw.find((s) => String(s.garmin_id) === sid), before, cuts: mergeCuts([...before, [p.from, p.to]]) };
  });
  if (jobs.some((j) => cutTrack(j.track, j.cuts).points.filter((p) => p[1] != null).length < 10)) {
    return toast("That would cut the whole session. To get rid of it, use Remove on the dashboard instead.");
  }
  const ok = await confirmBox({
    title: "Cut this stretch?",
    text: `${fmtCut(to - from)} will be taken out of this session: the map, the speed chart and its time and distance. New syncs won't bring it back.`,
    ok: "Cut",
  });
  if (!ok) return document.dispatchEvent(new Event("trim-cancel"));
  const save = async (which) => {
    for (const j of jobs) {
      const cuts = j[which];
      const numbers = cuts.length ? statsAfterCuts(j.raw, j.track.points, cuts, j.track.pauses) : { duration_s: null, distance_m: null, avg_speed_kn: null };
      if (savesCutMax()) numbers.max_speed_kn = cuts.length ? bestSpeed(cutTrack(j.track, cuts).points) : null;
      await saveEdit(j.sid, { cuts, ...numbers });
      forgetSail(j.sid);
    }
    refreshSails();
    await showSail(id);
  };
  try { await save("cuts"); } catch (err) { return toast(`Couldn't save the cut: ${err.message}`); }
  toast(`Cut ${fmtCut(to - from)} from this session`, () => save("before"));
});

// Corrected lap presses from the race list (races.js): e.detail is
// [{ id, laps }, ...], one per session changed; laps null = the watch's own.
document.addEventListener("presses-save", async (e) => {
  if (!current || !canEdit()) return;
  const id = current.id;
  const before = e.detail.map((c) => ({ id: c.id, laps: editOf(c.id)?.laps ?? null }));
  const save = async (changes) => {
    for (const c of changes) await saveEdit(c.id, { laps: c.laps });
    refreshSails();
    if (current?.id !== id || $("sail-view").hidden) return;
    await showSail(id);
    setSheet(true);
  };
  try { await save(e.detail); } catch (err) {
    return toast(/laps/.test(err.message) ? "Fixing races needs one database step first: run supabase/race_presses.sql." : `Couldn't save the races: ${err.message}`);
  }
  toast("Races saved", () => save(before));
});

async function showSail(id) {
  const sails = await loadSails();
  const sail = sails.find((s) => String(s.garmin_id) === id);
  if (!sail) return showDashboard();
  const together = regattaSessions(sail, sails);
  const regatta = sail.kind === "regatta" ? regattaOf(sail.regatta_id) : null;
  show("sail-view", sail.name || "Sail");
  $("sail-date").textContent = ymd(new Date(together[0].start_time));
  if (sail.kind) {
    // A small Practice / Regatta tag beside the date (names are your own text).
    const tag = Object.assign(document.createElement("span"), { className: `kind-tag kind-${sail.kind}` });
    tag.textContent = sail.kind === "practice" ? "Practice" : regatta?.name || "Regatta";
    $("sail-date").append(tag);
  }
  current = null;
  $("race-bar").hidden = $("race-results").hidden = true;
  $("sail-stats").innerHTML = `<div class="stats-msg">Loading track…</div>`;
  $("timeline").replaceChildren();
  setSheet(false);
  try {
    const tracks = await Promise.all(together.map(loadTrack));
    const cut = tracks.map((t, i) => cutTrack(t, together[i].cuts, together[i].laps)); // your cuts left out
    current = { id, sails: together, tracks, cut, ...joinTracks(cut), regatta, races: [], race: null };
    if (regatta) {
      nameRaces();
      current.track = { ...current.track, races: [] }; // the race picker shows them here
    }
    showPart();
  } catch (e) {
    $("sail-stats").innerHTML = `<div class="stats-msg"></div>`;
    $("sail-stats").firstChild.textContent = `Couldn't load this track: ${e.message}`;
    setSheet(true);
  }
}

// ---------- a regatta's races ----------

// Find the races in the sessions on screen and put TechScore's numbers on them.
function nameRaces() {
  const c = current;
  c.regatta = regattaOf(c.regatta.id) || c.regatta;
  c.found ??= c.cut.map((t, i) => ({ id: c.sails[i].garmin_id, races: findRaces(t) }));
  c.races = matchRaces(c.found, resultsOf(c.regatta), c.regatta.race_times).map((r) => {
    const i = c.sails.findIndex((s) => String(s.garmin_id) === r.id);
    return i < 0 ? { ...r, i: null } : { ...r, i, from: r.from + c.offsets[i], to: r.to + c.offsets[i] };
  });
}

const canMark = () => canEdit() && !!resultsOf(current?.regatta);

// The races found in each session, without the ones you may have given up that
// didn't turn out to be needed (matchRaces).
const shownRaces = () => current.found?.map(({ id, races }, i) => ({
  id,
  races: races.filter((f) => !f.gaveUp || current.races.some((r) => r.i === i && r.from === f.from + current.offsets[i])),
}));

// The whole regatta or session, or just the race that's picked.
// Best 5 s average (same as the speed timeline), not a 1 s GPS spike.
const bestSpeed = (points) => Math.max(...timelineSpeeds(points, 5));

function showPart() {
  const { sails, track: whole, race } = current;
  const track = race ? trackPart(whole, race.from, race.to) : whole;
  const points = track.points; // [seconds, lat, lon, knots, heading]
  if (points.length < 2) throw new Error("no GPS points");
  const maxKn = bestSpeed(points) || 1;
  let { duration_s, distance_m } = race ? statsAfterCuts({}, points, [], track.pauses) : sails[0];
  if (race) duration_s -= (track.pauses || []).reduce((a, [f, t]) => a + Math.max(0, Math.min(t, race.to) - Math.max(f, race.from)), 0);
  else if (sails.length > 1) [duration_s, distance_m] = ["duration_s", "distance_m"].map((k) => sails.reduce((a, s) => a + (s[k] || 0), 0));
  const avg = race || sails.length > 1 ? (duration_s ? ((distance_m || 0) / duration_s) * KN_PER_MPS : 0) : sails[0].avg_speed_kn ?? 0;
  $("sail-stats").innerHTML = [
    ["Time", fmtDuration(duration_s)],
    ["Distance", fmtNm(distance_m)],
    ["Avg", `${avg.toFixed(1)} kn`],
    ["Max", `${maxKn.toFixed(1)} kn`],
  ].map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join("");
  // Fixing lap presses (races.js) needs the whole session on screen.
  const fix = canEdit() && !race ? { sails, tracks: current.tracks, cut: current.cut, offsets: current.offsets, found: shownRaces() } : null;
  drawRaceBar();
  updatePeek(); // before drawing, so the course is fitted above the stats
  drawTrack(points, maxKn, track.pauses || [], race ? [] : track.races);
  document.dispatchEvent(new CustomEvent("sail-loaded", { detail: { sail: sails[0], track, map, canEdit: canEdit(), canMark: canMark(), fix, bands: raceBands() } }));
}

// The races shaded on the speed chart, [from, to, label], when the whole
// session is on screen. A regatta's are labeled like their buttons.
function raceBands() {
  const { races, race, regatta, track } = current;
  if (race) return [];
  if (!regatta) return track.races || [];
  const unnamed = (n) => (resultsOf(regatta) ? "?" : String(n + 1));
  return races.map((r, n) => [r.from, r.to, r.race || unnamed(n), r.id]).filter((b) => b[3] != null);
}

// "3B 11th" for each race; races TechScore doesn't list are just numbered.
function drawRaceBar() {
  const { races, race, regatta } = current;
  const results = regatta && resultsOf(regatta);
  const bar = $("race-bar"), info = $("race-results");
  bar.hidden = !races.length;
  bar.replaceChildren();
  const chip = (label, place, on, click, cls = "") => {
    const b = Object.assign(document.createElement("button"), { type: "button", className: `race-chip ${cls}`, onclick: click });
    b.append(Object.assign(document.createElement("b"), { textContent: label }));
    if (place) b.append(` ${place}`);
    b.setAttribute("aria-pressed", String(on));
    bar.append(b);
    return b;
  };
  chip("All", "", !race, () => pick(null));
  races.forEach((r, n) => {
    const place = r.race && results ? ordinal(finishIn(results, r.race)) : "";
    if (r.id == null) return chip(r.race, place, false, () => missingRace(r.race), "missing");
    return chip(r.race || (results ? "Race ?" : `Race ${n + 1}`), place, r === race, () => pick(r));
  });
  if (race && canMark()) {
    const b = chip("Change", "", false, () => markRace(race.from, race.to, race), "race-fix");
    b.removeAttribute("aria-pressed");
  }
  // Bring the picked race into the bar's view. Not scrollIntoView: that also shifts the page.
  const on = bar.querySelector('[aria-pressed="true"]');
  if (on) bar.scrollLeft = on.offsetLeft - bar.offsetLeft - (bar.clientWidth - on.offsetWidth) / 2;

  info.hidden = !results;
  info.replaceChildren();
  if (!results) return;
  const bit = (label, value) => info.append(info.childNodes.length ? " · " : "", `${label} `, Object.assign(document.createElement("b"), { textContent: value }));
  bit("Team", `${ordinal(results.place)} of ${results.teams}`);
  for (const div of new Set(results.mine.map((m) => m.div))) {
    const m = results.mine.find((x) => x.div === div);
    if (m.place != null) bit(`${div} division (${m.role})`, `${ordinal(m.place)} of ${m.boats}`);
  }
  info.append(" · ", Object.assign(document.createElement("a"), { href: regatta.techscore_url, target: "_blank", rel: "noopener", textContent: "TechScore ›" }));
}

function pick(race) {
  current.race = race;
  showPart();
}

// Say which race a stretch is (or leave it to the app again). Saved on the
// regatta, where the sync never touches it.
async function markRace(from, to, was = null) {
  const c = current;
  const { regatta } = c;
  const results = resultsOf(regatta);
  const part = sessionParts(from, to).sort((a, b) => (b.to - b.from) - (a.to - a.from))[0];
  if (!part) return;
  const before = regatta.race_times || null;
  const mine = myRaces(results, before);
  // Your own races first, then the rest of your team's.
  const all = Object.entries(results.finishes).flatMap(([d, f]) => Object.keys(f).map((n) => `${n}${d}`));
  const options = [...mine, ...all.filter((r) => !mine.includes(r))]
    .map((r) => ({ race: r, label: `${r} (${ordinal(finishIn(results, r))})` }));
  const byHand = !!(was?.race && before?.[was.race]);
  const race = await pickRace(options, was?.race || mine.find((r) => !c.races.some((x) => x.race === r && x.id != null)), byHand);
  if (race == null || current !== c) return;
  const times = { ...before };
  if (was?.race) delete times[was.race];
  if (race) times[race] = { id: c.sails[part.i].garmin_id, from: Math.round(part.from), to: Math.round(part.to) };
  await saveRaceTimes(times, race, race ? `Marked as race ${race}` : "Back to the app's guess");
}

// Save which race is which (regattas.race_times), with an Undo; then show `race`.
async function saveRaceTimes(times, race, done) {
  const c = current;
  const { id, name, race_times: before = null } = c.regatta;
  const save = async (race_times) => {
    await saveRegatta({ id, name, race_times });
    refreshSails();
    if (current !== c) return;
    nameRaces();
    pick(c.races.find((x) => x.race === race && x.id != null) || null);
  };
  try { await save(Object.keys(times).length ? times : null); } catch (e) { return toast(`Couldn't save it: ${e.message}`); }
  toast(done, () => save(before));
}

// A race TechScore lists as yours that isn't in the track: say so, and with
// the edit login let you take it off the list if TechScore is wrong.
async function missingRace(race) {
  if (!canEdit()) return toast(`Race ${race} wasn't found in your track.`);
  const c = current;
  const wrong = await confirmBox({
    title: `Race ${race} wasn't found in your track`,
    text: "If you sailed it, cancel and press Fix races under the speed chart to add it. If TechScore is wrong, take it off your races.",
    ok: "I didn't sail it",
  });
  if (wrong && current === c) await saveRaceTimes({ ...c.regatta.race_times, [race]: null }, null, `Took off race ${race}`);
}
document.addEventListener("race-request", (e) => { if (canMark()) markRace(e.detail.from, e.detail.to); });

// Routing: #sail/<id> shows a sail, anything else shows the list.

async function route() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) return show("signin-view", "MD Sails");
  if (location.hash === "#settings") return showSettings();
  const m = location.hash.match(/^#sail\/(\d+)$/);
  if (m) return showSail(m[1]);
  return showDashboard();
}


$("signin-form").addEventListener("submit", signIn);
$("signin-reveal").addEventListener("click", toggleReveal);
$("back").onclick = () => (location.hash = "");
$("settings-back").onclick = () => (location.hash = "");
initSheet();
$("signout").onclick = async () => {
  await supabase.auth.signOut();
  forgetDashCopy();
  copyEmail = "";
  recentTracks.clear();
  sailsCache = null;
  sailsRaw = null;
  dashBuiltFor = null;
  location.hash = "";
  route();
};
window.addEventListener("hashchange", route);
route();

if ("serviceWorker" in navigator) keepUpToDate();

// The app opens from this device's saved copy (sw.js). When a new version has
// been saved, switch to it: right away if you haven't touched anything yet,
// otherwise the next time you leave the app.
async function keepUpToDate() {
  const sw = navigator.serviceWorker;
  let touched = false, waiting = false;
  for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { touched = true; }, { capture: true, once: true });
  const busy = () => document.querySelector(".modal, .race-foot"); // a box is open, or races are being fixed
  if (sw.controller) sw.addEventListener("controllerchange", () => {
    if (touched) waiting = true;
    else location.reload();
  }, { once: true });
  const reg = await sw.register("sw.js");
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) reg.update().catch(() => {}); // left open for days: look for a new version
    else if (waiting && !busy()) location.reload();
  });
}

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./config.js";

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const $ = (id) => document.getElementById(id);

const KN_PER_MPS = 3600 / 1852;
let map = null;
let trackLayer = null;
let sailsCache = null;

// Speed colours: blue (slow) to red (fast), relative to this sail's top speed.
export function speedColor(kn, maxKn) {
  const t = Math.max(0, Math.min(1, (kn ?? 0) / (maxKn || 1)));
  return `hsl(${Math.round(240 - 240 * t)}, 85%, 45%)`;
}

function show(view, title) {
  for (const id of ["signin-view", "list-view", "sail-view"]) $(id).hidden = id !== view;
  $("back").hidden = view !== "sail-view";
  $("signout").hidden = view === "signin-view";
  $("title").textContent = title;
}

function fmtDuration(s) {
  if (!s) return "";
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
const fmtNm = (m) => (m ? `${(m / 1852).toFixed(2)} nm` : "");
const fmtDate = (iso) =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// Sign in

async function signIn(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  $("signin-error").textContent = "";
  const { error } = await supabase.auth.signInWithPassword({
    email: form.get("email"),
    password: form.get("password"),
  });
  if (error) $("signin-error").textContent = error.message;
  else route();
}

// List of sails

async function loadSails() {
  if (sailsCache) return sailsCache;
  const { data, error } = await supabase
    .from("sails")
    .select("garmin_id,name,start_time,duration_s,distance_m,avg_speed_kn,max_speed_kn,track_path")
    .order("start_time", { ascending: false });
  if (error) throw error;
  sailsCache = data;
  return data;
}

async function showList() {
  show("list-view", "Sails");
  const list = $("sail-list");
  $("list-status").textContent = "Loading…";
  try {
    const sails = await loadSails();
    list.replaceChildren(
      ...sails.map((s) => {
        const li = document.createElement("li");
        li.innerHTML = `<div class="sail-name"></div><div class="sail-meta"></div>`;
        li.querySelector(".sail-name").textContent = s.name || "Sail";
        li.querySelector(".sail-meta").textContent = [
          fmtDate(s.start_time),
          fmtDuration(s.duration_s),
          fmtNm(s.distance_m),
          s.max_speed_kn ? `max ${s.max_speed_kn.toFixed(1)} kn` : "",
        ].filter(Boolean).join(" · ");
        li.onclick = () => (location.hash = `#sail/${s.garmin_id}`);
        return li;
      })
    );
    $("list-status").textContent = sails.length ? "" : "No sails yet. They appear here after the next sync.";
  } catch (e) {
    $("list-status").textContent = `Couldn't load sails: ${e.message}`;
  }
}

// One sail on the map

async function loadTrack(sail) {
  const { data, error } = await supabase.storage.from("tracks").download(sail.track_path);
  if (error) throw error;
  return JSON.parse(await data.text());
}

function drawTrack(points, maxKn) {
  if (!map) {
    map = L.map("map", { zoomControl: false, preferCanvas: true });
    L.control.zoom({ position: "bottomright" }).addTo(map);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(map);
  }
  if (trackLayer) trackLayer.remove();
  trackLayer = L.layerGroup().addTo(map);

  // Join consecutive points of the same colour band into one line, so a
  // long sail draws quickly on a phone. Break the line across GPS gaps.
  const BANDS = 12;
  const band = (kn) => Math.min(BANDS - 1, Math.floor(((kn ?? 0) / (maxKn || 1)) * BANDS));
  let seg = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const gap = p[0] - points[i - 1][0] > 10;
    if (gap || band(p[3]) !== band(seg[seg.length - 1][3])) {
      if (!gap) seg.push(p);
      flush(seg);
      seg = [p];
    } else seg.push(p);
  }
  flush(seg);

  function flush(s) {
    if (s.length < 2) return;
    const avg = s.reduce((a, p) => a + (p[3] ?? 0), 0) / s.length;
    L.polyline(s.map((p) => [p[1], p[2]]), { color: speedColor(avg, maxKn), weight: 4 }).addTo(trackLayer);
  }

  const first = points[0], last = points[points.length - 1];
  L.circleMarker([first[1], first[2]], { radius: 7, color: "#1b8a3a", fillOpacity: 1 }).bindTooltip("Start").addTo(trackLayer);
  L.circleMarker([last[1], last[2]], { radius: 7, color: "#000", fillOpacity: 1 }).bindTooltip("Finish").addTo(trackLayer);
  map.invalidateSize();
  map.fitBounds(points.map((p) => [p[1], p[2]]), { padding: [24, 24] });
}

async function showSail(id) {
  const sails = await loadSails();
  const sail = sails.find((s) => String(s.garmin_id) === id);
  if (!sail) return showList();
  show("sail-view", sail.name || "Sail");
  $("sail-stats").innerHTML = "<span>Loading track…</span>";
  $("legend").replaceChildren();
  $("timeline").replaceChildren();
  try {
    const track = await loadTrack(sail);
    const points = track.points; // [seconds, lat, lon, knots, heading]
    const maxKn = Math.max(...points.map((p) => p[3] ?? 0)) || 1;
    drawTrack(points, maxKn);
    $("sail-stats").innerHTML = [
      ["Time", fmtDuration(sail.duration_s)],
      ["Distance", fmtNm(sail.distance_m)],
      ["Avg", `${(sail.avg_speed_kn ?? 0).toFixed(1)} kn`],
      ["Max", `${maxKn.toFixed(1)} kn`],
    ].map(([k, v]) => `<div><b>${v}</b>${k}</div>`).join("");
    const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => speedColor(t * maxKn, maxKn)).join(",");
    $("legend").innerHTML = `0 kn <div class="bar" style="background:linear-gradient(to right,${stops})"></div> ${maxKn.toFixed(1)} kn`;
    document.dispatchEvent(new CustomEvent("sail-loaded", { detail: { sail, track, map } }));
  } catch (e) {
    $("sail-stats").textContent = `Couldn't load this track: ${e.message}`;
  }
}

// Routing: #sail/<id> shows a sail, anything else shows the list.

async function route() {
  const { data } = await supabase.auth.getSession();
  if (!data.session) return show("signin-view", "Sails");
  const m = location.hash.match(/^#sail\/(\d+)$/);
  return m ? showSail(m[1]) : showList();
}

$("signin-form").addEventListener("submit", signIn);
$("back").onclick = () => (location.hash = "");
$("signout").onclick = async () => {
  await supabase.auth.signOut();
  sailsCache = null;
  location.hash = "";
  route();
};
window.addEventListener("hashchange", route);
route();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");

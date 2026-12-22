// Your own fixes to sails, saved in the database table sail_edits (see
// supabase/sail_edits.sql). The sync never touches that table, so a removed
// sail stays removed and a cut stays cut after every sync.
//
//   removed   true hides a sail everywhere (e.g. a run saved as a sail)
//   cuts      [[fromS, toS], ...] stretches of the recording to leave out
//             (seconds from the start, same as the track's t), e.g. the car
//             ride home when you forgot to stop the watch
//   duration_s / distance_m / avg_speed_kn / max_speed_kn  the sail's numbers
//             after the cuts (max: supabase/cut_max_speed.sql)
//   kind      "practice" or "regatta"; empty = not confirmed yet (the session
//             waits in the dashboard's "Pending" box)
//   laps      lap button presses you corrected, in seconds from the start;
//             empty = the watch's own (supabase/race_presses.sql)
//   regatta_id  which regatta (table regattas) a regatta session belongs to

let supabase = null;
let canEditFlag = false;
const edits = new Map(); // garmin_id -> row
const regattas = new Map(); // id -> { id, name, techscore_url }

// Only the edit login (<id>.admin@mdsails.pages.dev, the ID's edit password)
// may remove and cut; the plain ID login only looks.
export const isEditor = (email) => /\.admin@mdsails\.pages\.dev$/i.test(email || "");
export async function initEdits(client) {
  supabase = client;
  const { data } = await supabase.auth.getSession();
  canEditFlag = isEditor(data.session?.user?.email);
  // Both asked at the same time, to save a round trip.
  const [res, r] = await Promise.all([supabase.from("sail_edits").select("*"), supabase.from("regattas").select("*")]);
  edits.clear();
  if (res.error) {
    // Table not set up yet: everything still works, just without edits.
    console.warn("No sail edits table yet", res.error.message);
    return;
  }
  for (const row of res.data) edits.set(String(row.garmin_id), row);
  regattas.clear();
  if (r.error) console.warn("No regattas table yet", r.error.message);
  else for (const row of r.data) regattas.set(row.id, row);
}

// The edits and regattas as plain rows, so the dashboard can be shown from
// a saved copy straight away next time (see loadSails in app.js).
export const editsSnapshot = () => ({ edits: [...edits.values()], regattas: [...regattas.values()] });
export async function restoreEdits(client, snap) {
  supabase = client;
  const { data } = await supabase.auth.getSession();
  canEditFlag = isEditor(data.session?.user?.email);
  edits.clear();
  regattas.clear();
  for (const row of snap?.edits || []) edits.set(String(row.garmin_id), row);
  for (const row of snap?.regattas || []) regattas.set(row.id, row);
}

export const canEdit = () => canEditFlag;
export const editOf = (id) => edits.get(String(id));

// Sails with edits applied: removed ones dropped, cut ones with new numbers,
// and each one's kind (practice / regatta / null = not confirmed yet).
export function applyEdits(sails) {
  return sails
    .filter((s) => !editOf(s.garmin_id)?.removed)
    .map((s) => {
      const e = editOf(s.garmin_id);
      const kind = e?.kind || null;
      const tagged = { ...s, laps: e?.laps ?? null, kind, regatta_id: kind === "regatta" ? e.regatta_id || null : null };
      if (!e?.cuts?.length) return tagged;
      return {
        ...tagged,
        cuts: e.cuts,
        duration_s: e.duration_s ?? s.duration_s,
        distance_m: e.distance_m ?? s.distance_m,
        avg_speed_kn: e.avg_speed_kn ?? s.avg_speed_kn,
        max_speed_kn: e.max_speed_kn ?? s.max_speed_kn,
      };
    });
}

// Whether the database has a place for the max speed after cuts yet.
export const savesCutMax = () => [...edits.values()].some((e) => "max_speed_kn" in e);

export async function saveEdit(id, patch) {
  const row = { ...(editOf(id) || { removed: false, cuts: [] }), ...patch, garmin_id: Number(id), updated_at: new Date().toISOString() };
  const { error } = await supabase.from("sail_edits").upsert(row);
  if (error) throw new Error(error.message);
  edits.set(String(id), row);
  return row;
}

// Same change for several sessions at once (e.g. "mark all as practice").
export async function saveEdits(ids, patch) {
  const now = new Date().toISOString();
  const rows = ids.map((id) => ({ ...(editOf(id) || { removed: false, cuts: [] }), ...patch, garmin_id: Number(id), updated_at: now }));
  const { error } = await supabase.from("sail_edits").upsert(rows);
  if (error) throw new Error(error.message);
  for (const row of rows) edits.set(String(row.garmin_id), row);
}

// ---------- regattas ----------

export const regattaOf = (id) => (id ? regattas.get(id) : null);
export const allRegattas = () => [...regattas.values()];

// New regatta, or changes to one (name, TechScore link).
export async function saveRegatta(row) {
  const { data, error } = await supabase.from("regattas").upsert(row).select().single();
  if (error) throw new Error(error.message);
  regattas.set(data.id, data);
  return data;
}

export async function deleteRegatta(id) {
  const { error } = await supabase.from("regattas").delete().eq("id", id);
  if (error) throw new Error(error.message);
  regattas.delete(id);
}

// Regattas sailed without the watch (they have their own days and place, and
// no sessions): one stand-in "session" each, with no track, so they show on
// the calendar, the map, the stats (a day, no hours) and as a card.
// Its garmin_id is "reg-<id>", so it never clashes with a real one.
const noon = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d, 12); };
export function withUnrecorded(sails) {
  const used = new Set(sails.map((s) => s.regatta_id).filter(Boolean));
  const extra = allRegattas().filter((r) => r.start_date && !used.has(r.id)).map((r) => {
    const days = [];
    const last = noon(r.end_date && r.end_date >= r.start_date ? r.end_date : r.start_date);
    for (let d = noon(r.start_date); d <= last && days.length < 14; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12)) {
      days.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    }
    return {
      garmin_id: `reg-${r.id}`, unrecorded: true, days, name: r.name, place: r.place || null,
      center: r.lat != null && r.lon != null ? [r.lat, r.lon] : null,
      start_time: noon(r.start_date).toISOString(), duration_s: 0, distance_m: null,
      kind: "regatta", regatta_id: r.id,
    };
  });
  return [...sails, ...extra].sort((a, b) => new Date(b.start_time) - new Date(a.start_time));
}

// A regatta's sessions count as one: they share a card and a map pin, and open
// together. The stand-in is its first session with the numbers added up;
// "group" holds the sessions themselves, first one first.
export const regattaSessions = (s, sails) => (s.kind === "regatta" && s.regatta_id && !s.unrecorded
  ? sails.filter((x) => x.regatta_id === s.regatta_id && !x.unrecorded).sort((a, b) => new Date(a.start_time) - new Date(b.start_time))
  : [s]);
export function groupRegattas(sails) {
  const done = new Set();
  return sails.flatMap((s) => {
    if (done.has(s.garmin_id)) return [];
    const group = regattaSessions(s, sails);
    if (group.length < 2) return [s];
    for (const x of group) done.add(x.garmin_id);
    const sum = (k) => group.reduce((a, x) => a + (x[k] || 0), 0);
    const duration_s = sum("duration_s"), distance_m = sum("distance_m");
    return [{
      ...group[0], group, duration_s, distance_m,
      avg_speed_kn: duration_s ? (distance_m / duration_s) * (3600 / 1852) : 0,
      max_speed_kn: Math.max(...group.map((x) => x.max_speed_kn || 0)),
    }];
  });
}

// ---------- cutting a track ----------

const inCut = (t, cuts) => cuts.some(([a, b]) => t >= a && t <= b);

export function cutPoints(points, cuts) {
  return cuts?.length ? points.filter((p) => !inCut(p[0], cuts)) : points;
}

// The lap button is pressed at each race's start and finish, so presses pair
// up: [start, finish], .... finish is null if the last start has no finish.
export function racesFrom(laps) {
  const races = [];
  for (let i = 0; i < (laps || []).length; i += 2) races.push([laps[i], laps[i + 1] ?? null]);
  return races;
}

// Every press in the sessions on screen, as { i: which session, t: its own seconds }.
export const pressesOf = (sails, tracks) => tracks.flatMap((tr, i) => (sails[i].laps ?? tr.laps ?? []).map((t) => ({ i, t })));

// The same presses paired up session by session: { i, from, to }.
export const pairPresses = (presses, sessions) => Array.from({ length: sessions }, (_, i) => racesFrom(presses.filter((p) => p.i === i).map((p) => p.t)).map(([from, to]) => ({ i, from, to }))).flat();

// laps: your corrected presses, or null for the watch's own. racesByHand
// tells whoever reads the races that they are corrected, so not to be doubted.
export function cutTrack(track, cuts, laps = null) {
  // Paired before cutting, so cutting out one press can't shift the later pairs.
  const races = racesFrom(laps ?? track.laps), racesByHand = laps != null;
  if (!cuts?.length) return { ...track, races, racesByHand };
  return {
    ...track,
    racesByHand,
    races: races.filter(([a, b]) => !inCut(a, cuts) && (b === null || !inCut(b, cuts))),
    points: cutPoints(track.points, cuts),
    maneuvers: (track.maneuvers || []).filter((m) => !inCut(m.t, cuts)),
  };
}

// Merge overlapping stretches so the list stays tidy.
export function mergeCuts(cuts) {
  const s = [...cuts].sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const c of s) {
    const last = out[out.length - 1];
    if (last && c[0] <= last[1] + 1) last[1] = Math.max(last[1], c[1]);
    else out.push([c[0], c[1]]);
  }
  return out;
}

const R = 6371000;
export function meters(a, b) {
  const toR = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toR, dLon = (b[2] - a[2]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// True when the watch was paused somewhere between times a and b.
export const acrossPause = (a, b, pauses) => (pauses || []).some(([pa, pb]) => pa < b && pb > a);
const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));

// The sail's time, distance and average speed with the cuts left out.
// Time: the original time (pauses already left out) minus the cut stretches,
// not counting paused time inside a cut twice. Distance: the original
// distance minus what was covered inside the cuts (from the GPS points).
// stats_after_cuts in sailing/sync.py does the same sums: keep them in step.
export function statsAfterCuts(sail, rawPoints, cuts, pauses = []) {
  const pts = rawPoints.filter((p) => p[1] != null);
  const first = pts[0]?.[0] ?? 0, last = pts[pts.length - 1]?.[0] ?? 0;
  let cutS = 0;
  for (const [a, b] of cuts) {
    const ca = Math.max(a, first), cb = Math.min(b, last);
    if (cb > ca) cutS += cb - ca - pauses.reduce((sum, [pa, pb]) => sum + overlap(ca, cb, pa, pb), 0);
  }
  let cutM = 0, allM = 0;
  for (let i = 1; i < pts.length; i++) {
    if (acrossPause(pts[i - 1][0], pts[i][0], pauses)) continue; // the walk or ride while paused
    const d = meters(pts[i - 1], pts[i]);
    allM += d;
    if (inCut(pts[i - 1][0], cuts) || inCut(pts[i][0], cuts)) cutM += d;
  }
  const origDur = sail.duration_s || last - first;
  const origDist = sail.distance_m || allM;
  const duration_s = Math.max(0, origDur - cutS);
  // Scale the GPS-measured cut distance to Garmin's distance, so they agree.
  const distance_m = Math.max(0, origDist - (allM ? cutM * (origDist / allM) : 0));
  const avg_speed_kn = duration_s ? (distance_m / duration_s) * (3600 / 1852) : 0;
  return { duration_s, distance_m, avg_speed_kn };
}

// ---------- small shared bits of UI: confirm box and undo toast ----------

export function confirmBox({ title, text, ok = "Delete" }) {
  return new Promise((resolve) => {
    const wrap = document.createElement("div");
    wrap.className = "modal-wrap";
    wrap.innerHTML = `<div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="modal-t">
        <h3 id="modal-t"></h3><p></p>
        <div class="modal-btns"><button class="btn-plain" data-a="no">Cancel</button><button class="btn-danger" data-a="yes"></button></div>
      </div>`;
    wrap.querySelector("h3").textContent = title;
    wrap.querySelector("p").textContent = text;
    wrap.querySelector('[data-a="yes"]').textContent = ok;
    const done = (v) => {
      document.removeEventListener("keydown", onKey);
      wrap.classList.remove("show");
      setTimeout(() => wrap.remove(), 160);
      resolve(v);
    };
    const onKey = (e) => { if (e.key === "Escape") done(false); };
    wrap.addEventListener("click", (e) => {
      if (e.target === wrap) done(false);
      const a = e.target.closest("button")?.dataset.a;
      if (a) done(a === "yes");
    });
    document.addEventListener("keydown", onKey);
    document.body.append(wrap);
    requestAnimationFrame(() => wrap.classList.add("show"));
    wrap.querySelector('[data-a="no"]').focus();
  });
}

let toastTimer = null;
export function toast(text, undo) {
  document.querySelector(".toast")?.remove();
  clearTimeout(toastTimer);
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `<span></span>`;
  el.firstChild.textContent = text;
  if (undo) {
    const b = Object.assign(document.createElement("button"), { textContent: "Undo" });
    b.onclick = () => { el.remove(); undo(); };
    el.append(b);
  }
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add("show"));
  toastTimer = setTimeout(() => { el.classList.remove("show"); setTimeout(() => el.remove(), 200); }, 7000);
}

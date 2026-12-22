// Finds the races in a session's track, and works out which race is which.
//
// A college race goes upwind first, then down and round again, and between
// races boats mill about near the line. So: measure how far upwind the boat
// is over time, pick out the long upwind and downwind legs, and join legs
// that follow each other without a wait. Each group that begins with an
// upwind leg is a race. Its start is then worked out more closely
// (betterStarts).
//
// This is a guess: a long sail out to the course can look like a race. So
// the watch's lap button beats it (findRaces), and what you set by hand
// (regattas.race_times) beats both.

const LEG_M = 90;       // legs shorter than this (metres made upwind or down) are just milling about
const LEG_SHARE = 0.45; // ...and so are legs under this share of the session's usual long leg
const MIN_VMG = 0.35;   // metres a second made up or down: slower than this is drifting, not racing
const WAIT_S = 120;     // a longer wait than this between legs ends the race
const EDGE = 0.2;       // time a leg by its middle part, as the ends blur into rounding and waiting
const HOME = 1.25;      // a last upwind leg this much longer than the first is the sail home
const WIND_WINDOW_S = 9 * 60; // same blend of wind readings as windAt in weather.js
const M_PER_DEG = 111320;

// Wind direction (from, degrees) at t seconds: nearby station readings, else
// the session's average. null when the wind isn't known.
function windFrom(track, t) {
  let x = 0, y = 0;
  for (const [st, , deg] of track.weather?.wind?.samples || []) {
    const w = 1 - Math.abs(t - st) / WIND_WINDOW_S;
    if (deg == null || w <= 0) continue;
    x += w * Math.sin((deg * Math.PI) / 180);
    y += w * Math.cos((deg * Math.PI) / 180);
  }
  if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9) return track.wind_from ?? null;
  return (Math.atan2(x, y) * 180) / Math.PI;
}

// [[t, metres made upwind so far], ...]. Nothing is added across a gap (a
// pause, or a stretch you cut out), so a tow or a walk doesn't count.
function upwindMetres(track) {
  const pts = (track.points || []).filter((p) => p[1] != null && p[2] != null);
  const out = [];
  let u = 0, wind = null, windT = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [t, lat, lon] = pts[i];
    if (t - windT >= 30) { wind = windFrom(track, t); windT = t; }
    if (wind == null) return [];
    if (i && t - pts[i - 1][0] <= 10) {
      const east = (lon - pts[i - 1][2]) * M_PER_DEG * Math.cos((lat * Math.PI) / 180);
      const north = (lat - pts[i - 1][1]) * M_PER_DEG;
      u += east * Math.sin((wind * Math.PI) / 180) + north * Math.cos((wind * Math.PI) / 180);
    }
    out.push([t, u]);
  }
  return out;
}

// Long upwind and downwind legs: { from, to, metres }, metres negative downwind.
function findLegs(up, minM) {
  // Turning points: where the boat stops gaining upwind and drops back by at
  // least minM, and the other way round.
  const turns = [];
  let lo = 0, hi = 0, dir = 0;
  for (let i = 1; i < up.length; i++) {
    if (up[i][1] > up[hi][1]) hi = i;
    if (up[i][1] < up[lo][1]) lo = i;
    if (dir >= 0 && up[hi][1] - up[i][1] >= minM) { turns.push(hi); dir = -1; lo = hi = i; }
    else if (dir <= 0 && up[i][1] - up[lo][1] >= minM) { turns.push(lo); dir = 1; lo = hi = i; }
  }
  turns.push(dir > 0 ? hi : lo);

  const legs = [];
  for (let k = 1; k < turns.length; k++) {
    const a = turns[k - 1], b = turns[k];
    const metres = up[b][1] - up[a][1];
    if (Math.abs(metres) < minM) continue;
    const part = (i) => (up[i][1] - up[a][1]) / metres;
    let s = a, e = b;
    for (let i = a; i <= b; i++) if (part(i) <= EDGE) s = i;
    for (let i = b; i > s; i--) if (part(i) >= 1 - EDGE) e = i;
    // Stretch the middle part back out to the whole leg, at the same pace.
    const edgeS = ((up[e][0] - up[s][0]) * EDGE) / (1 - 2 * EDGE);
    const from = Math.max(up[a][0], up[s][0] - edgeS), to = Math.min(up[b][0], up[e][0] + edgeS);
    if (to > from && Math.abs(metres) / (to - from) >= MIN_VMG) legs.push({ from, to, metres });
  }
  return legs;
}

// ---------- when you really started ----------
//
// The legs above use the weather station's wind, which can be 40 degrees off
// on the water. Then one tack hardly seems to go upwind, and a race seems to
// start only after the first tack. So for each race: take the wind from your
// own tacks, and go back from the first beat to where you started sailing it.

const BEAT_S = 240;     // look at this much of the first beat
const BACK_S = 180;     // the start is at most this long before the guess
const PACE = 0.35;      // slower upwind than this share of the beat's pace isn't racing yet
const SLOW_S = 12;      // ...unless it is this short, like a tack
const MISSED_S = 30;     // a gap in the track up to this long can hide the start
const TACK_ANGLE = [20, 75, 60]; // least and most degrees off the wind on a beat, and the most believable average

const turn = (a, b) => ((a - b + 540) % 360) - 180; // degrees from b to a
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

// Position in metres, speed (m/s) and heading, smoothed over 8 seconds.
function motion(track) {
  const pts = (track.points || []).filter((p) => p[1] != null && p[2] != null);
  if (!pts.length) return [];
  const perLon = M_PER_DEG * Math.cos((pts[0][1] * Math.PI) / 180);
  const at = pts.map(([t, lat, lon]) => ({ t, x: (lon - pts[0][2]) * perLon, y: (lat - pts[0][1]) * M_PER_DEG }));
  let a = 0, b = 0;
  return at.map((p) => {
    while (at[a].t < p.t - 4) a++;
    while (b + 1 < at.length && at[b + 1].t <= p.t + 4) b++;
    const s = at[b].t - at[a].t || 1, vx = (at[b].x - at[a].x) / s, vy = (at[b].y - at[a].y) / s;
    return { ...p, speed: Math.hypot(vx, vy), heading: ((Math.atan2(vx, vy) * 180) / Math.PI + 360) % 360 };
  });
}

// The wind direction that makes port and starboard tack mirror images of each
// other, as degrees to add to the station's. null when the tacks don't say.
function windOffset(moves, from, to, station) {
  const beat = moves.filter((p) => p.t >= from && p.t <= to && p.speed > 1 && Math.abs(turn(p.heading, station)) < 100);
  const [least, most, believable] = TACK_ANGLE;
  let best = null;
  for (let off = -40; off <= 40; off++) {
    const angles = beat.map((p) => turn(p.heading, station + off));
    const left = angles.filter((a) => -a > least && -a < most).map((a) => -a), right = angles.filter((a) => a > least && a < most);
    if (left.length < 20 || right.length < 20) continue;
    const l = median(left), r = median(right);
    const score = Math.abs(l - r) - (60 * (left.length + right.length)) / beat.length;
    if (!best || score < best.score) best = { off, score, angle: (l + r) / 2 };
  }
  return best && best.angle <= believable ? best.off : null;
}

// The last moment before the first mark when you were back at the height of the
// guessed start, or below it. Sailing upwind and then coming back down to the
// line isn't racing yet: once you have started, you stay above the line.
function lastAtLine(moves, race, x, y) {
  const height = (p) => p.x * x + p.y * y;
  const line = moves.find((p) => p.t >= race.from);
  return moves.reduce((last, p) => (p.t > race.from && p.t < race.top && height(p) <= height(line) ? p.t : last), race.from);
}

// When you started sailing the first beat, or the guess if it can't be told.
function startOf(moves, race, wind, earliest) {
  const x = Math.sin((wind * Math.PI) / 180), y = Math.cos((wind * Math.PI) / 180);
  const from = lastAtLine(moves, race, x, y);
  const near = moves.filter((p) => p.t >= from - BACK_S - 10 && p.t <= from + BEAT_S + 10);
  let a = 0, b = 0;
  // Metres a second made upwind, over 14 seconds. A gap (a pause) breaks it.
  const vmg = near.map((p) => {
    while (near[a].t < p.t - 7) a++;
    while (b + 1 < near.length && near[b + 1].t <= p.t + 7) b++;
    const s = near[b].t - near[a].t;
    return { t: p.t, v: s && b - a >= s / 3 ? ((near[b].x - near[a].x) * x + (near[b].y - near[a].y) * y) / s : 0 };
  });
  const up = vmg.filter((p) => p.t >= from + 30 && p.t <= Math.min(race.to, from + BEAT_S) && p.v > 0.3).map((p) => p.v).sort((p, q) => p - q);
  if (!up.length) return from;
  const pace = up[Math.floor(up.length * 0.6)];
  let i = vmg.findIndex((p) => p.t >= from + 30 && p.v >= 0.7 * pace);
  if (i < 0 || vmg[i].t > from + BEAT_S / 2) return from;
  let start = vmg[i].t;
  for (; i >= 0 && vmg[i].t >= Math.max(from - BACK_S, earliest); i--) {
    if (vmg[i].v >= PACE * pace) start = vmg[i].t;
    else if (start - vmg[i].t > SLOW_S) break;
  }
  // The watch missed some seconds just before: you set off before they began.
  const before = vmg.findLast((p) => p.t < start);
  if (before && start - before.t > 5 && start - before.t <= MISSED_S) start = before.t;
  return Math.round(start);
}

function betterStarts(track, races) {
  if (!races.length) return races;
  const moves = motion(track);
  const station = races.map((r) => windFrom(track, r.from + 60));
  // From the first beat, or from the whole race when that beat was all one tack.
  const offs = races.map((r, i) => windOffset(moves, r.from - BEAT_S / 2, r.from + BEAT_S, station[i])
    ?? windOffset(moves, r.from, r.to, station[i]));
  const known = offs.filter((o) => o != null);
  const usual = known.length ? median(known) : 0; // for a race whose tacks don't say
  return races.map((r, i) => ({
    from: startOf(moves, r, station[i] + (offs[i] ?? usual), races[i - 1]?.to ?? -Infinity),
    to: r.to,
  }));
}

// The races in one session, guessed from the track.
function guessRaces(track) {
  const up = upwindMetres(track);
  if (up.length < 2) return [];
  const longest = findLegs(up, LEG_M).map((l) => Math.abs(l.metres)).sort((a, b) => b - a).slice(0, 4);
  if (!longest.length) return [];
  const usual = longest[Math.floor(longest.length / 2)];

  const races = [];
  let race = null, last = null;
  for (const leg of findLegs(up, Math.max(LEG_M, usual * LEG_SHARE))) {
    const follows = race && leg.from - last.to <= WAIT_S && leg.metres > 0 !== last.metres > 0;
    if (follows) race.push(leg);
    else if (leg.metres > 0) races.push((race = [leg]));
    else race = null;
    last = leg;
  }
  return betterStarts(track, races.map((legs) => {
    const end = legs[legs.length - 1];
    return legs.length > 1 && end.metres > HOME * legs[0].metres ? legs.slice(0, -1) : legs;
  }).filter((legs) => legs.length > 1) // one upwind leg alone is more likely a sail home
    .map((legs) => ({ from: Math.round(legs[0].from), top: legs[0].to, to: Math.round(legs[legs.length - 1].to) })));
}

// The races in one session: [{ from, to }, ...] in seconds, in order.
//
// The watch's lap button, pressed at each start and finish, beats the guess
// (track.races: [[start, finish or null], ...]). But one forgotten press
// makes every later pair a wait instead of a race. So when a race seen in
// the track isn't inside any pair, trust the guess, and only move its ends to
// the presses near them. Presses you corrected in the app (track.racesByHand)
// are never doubted.
const PRESS_NEAR_S = 180;
export function findRaces(track) {
  const pairs = track.races || [];
  if (track.racesByHand && !pairs.length) return []; // you removed every press
  const guesses = guessRaces(track);
  if (!pairs.length) return guesses;
  const last = track.points[track.points.length - 1]?.[0] ?? 0;
  const pressed = pairs.map(([from, to], i) => ({
    from,
    // No finish press: up to where the race seems to end in the track, else
    // the next start, else the end of the session.
    to: to ?? guesses.find((g) => g.to > from && g.from < from + PRESS_NEAR_S)?.to ?? pairs[i + 1]?.[0] ?? last,
  }));
  if (track.racesByHand || guesses.every((g) => pressed.some((p) => shared(g, p) > 0.5 * (g.to - g.from)))) return pressed;
  const near = (t) => pairs.flat().filter((p) => p != null && Math.abs(p - t) <= PRESS_NEAR_S)
    .sort((x, y) => Math.abs(x - t) - Math.abs(y - t))[0] ?? t;
  return guesses.map((g) => ({ from: near(g.from), to: near(g.to) })).filter((r) => r.to > r.from);
}

// ---------- which race is which ----------

// The results the sync read from TechScore (sailing/techscore.py), or null
// when there are none, or the link was changed since they were read.
export function resultsOf(regatta) {
  const r = regatta?.results;
  return r?.place != null && r.path && (regatta.techscore_url || "").toLowerCase().includes(r.path.replace(/\/$/, "").toLowerCase()) ? r : null;
}

// Your team's finish in a race ("3B"): "11", or a code like "DNF".
export const finishIn = (results, race) => results?.finishes?.[race.slice(-1)]?.[race.slice(0, -1)] ?? null;

// The races TechScore lists as yours, without the ones you took off the list.
export const myRaces = (results, byHand) => (results?.races || []).filter((r) => byHand?.[r] !== null);

export function ordinal(v) {
  const n = Number(v);
  if (!Number.isInteger(n)) return String(v ?? "");
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th"}`;
}

// Races sailed back to back without swapping out: ["1A","2A","3B","4B"] ->
// [["1A","2A"],["3B","4B"]] (divisions take turns, two races each).
function blocksOf(races) {
  const out = [];
  let prev = null;
  for (const race of races) {
    const set = Math.floor((parseInt(race, 10) - 1) / 2), div = race.slice(-1);
    if (prev && div === prev.div && set - prev.set <= 1) out[out.length - 1].push(race);
    else out.push([race]);
    prev = { set, div };
  }
  return out;
}

const shared = (a, b) => Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));

// Puts names to the races found in a regatta's sessions.
//   sessions  [{ id, races: findRaces(...) }, ...] in time order
//   results   from resultsOf, or null
//   byHand    regattas.race_times: { "3B": { id, from, to }, ... }, or null
//             for a race TechScore lists as yours by mistake
// Returns [{ race, id, from, to }, ...]: first the ones on the track, in time
// order (race null: found, but not known which), then your races that
// weren't found (id null).
export function matchRaces(sessions, results, byHand = null) {
  const pinned = Object.entries(byHand || {})
    .filter(([, w]) => w && sessions.some((s) => String(s.id) === String(w.id)))
    .map(([race, w]) => ({ race, id: String(w.id), from: w.from, to: w.to }));
  const free = sessions.map((s) => s.races
    .map((w) => ({ race: null, id: String(s.id), from: w.from, to: w.to }))
    .filter((w) => !pinned.some((p) => p.id === w.id && shared(p, w) > 0.5 * Math.min(p.to - p.from, w.to - w.from))));
  const isFree = (race) => !pinned.some((p) => p.race === race);
  const mine = myRaces(results, byHand);
  const blocks = blocksOf(mine);
  const missing = [];
  const pair = (windows, races) => races.forEach((race, i) => { if (windows[i]) windows[i].race = race; else missing.push(race); });
  // As many turns on the water as sessions: one turn in each session.
  // Otherwise just the first race found is your first race, and so on.
  if (blocks.length === sessions.length) blocks.forEach((b, i) => pair(free[i], b.filter(isFree)));
  else pair(free.flat(), mine.filter(isFree));

  const order = new Map(sessions.map((s, i) => [String(s.id), i]));
  const found = [...pinned, ...free.flat()].sort((a, b) => order.get(a.id) - order.get(b.id) || a.from - b.from);
  return [...found, ...missing.map((race) => ({ race, id: null, from: null, to: null }))];
}

// ---------- a regatta's sessions as one track ----------

const BREAK_S = 60; // gap left between two sessions on the timeline

// tracks: each session's track (cuts already left out), in time order.
// Returns { track, offsets }: a session's own second t is t + offsets[i] in
// the joined track.
export function joinTracks(tracks) {
  if (tracks.length === 1) return { track: tracks[0], offsets: [0] };
  const offsets = [];
  let end = null;
  for (const t of tracks) {
    const first = t.points[0]?.[0] ?? 0, last = t.points[t.points.length - 1]?.[0] ?? first;
    const off = end == null ? 0 : end + BREAK_S - first;
    offsets.push(off);
    end = last + off;
  }
  const shift = (fn) => tracks.flatMap((t, i) => fn(t, offsets[i]));
  return {
    offsets,
    track: {
      ...tracks[0],
      points: shift((t, o) => t.points.map((p) => [p[0] + o, ...p.slice(1)])),
      pauses: shift((t, o) => (t.pauses || []).map(([a, b]) => [a + o, b + o])),
      maneuvers: shift((t, o) => (t.maneuvers || []).map((m) => ({ ...m, t: m.t + o }))),
      weather: joinWeather(tracks, offsets),
    },
  };
}

function joinWeather(tracks, offsets) {
  const base = tracks.find((t) => t.weather)?.weather;
  const winds = tracks.map((t, i) => ({ w: t.weather?.wind, n: t.points.length, o: offsets[i] })).filter((x) => x.w);
  if (!base || !winds.length) return base ?? null;
  let kn = 0, n = 0, x = 0, y = 0;
  for (const { w, n: weight } of winds) {
    if (w.avg_kn != null) { kn += w.avg_kn * weight; n += weight; }
    if (w.from_deg != null) { x += weight * Math.sin((w.from_deg * Math.PI) / 180); y += weight * Math.cos((w.from_deg * Math.PI) / 180); }
  }
  const from = x || y ? Math.round(((Math.atan2(x, y) * 180) / Math.PI + 360) % 360) : null;
  const names = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const gusts = winds.map(({ w }) => w.gust_kn).filter((g) => g != null);
  return {
    ...base,
    wind: {
      ...winds[0].w,
      avg_kn: n ? kn / n : null,
      from_deg: from,
      from_text: from == null ? null : names[Math.round(from / 22.5) % 16],
      gust_kn: gusts.length ? Math.max(...gusts) : null,
      samples: winds.flatMap(({ w, o }) => (w.samples || []).map((s) => [s[0] + o, ...s.slice(1)])),
    },
  };
}

// Just the part of a track between two moments, for looking at one race.
export function trackPart(track, from, to) {
  return {
    ...track,
    points: track.points.filter((p) => p[0] >= from && p[0] <= to),
    pauses: (track.pauses || []).filter(([a, b]) => b > from && a < to),
    maneuvers: (track.maneuvers || []).filter((m) => m.t >= from && m.t <= to),
  };
}

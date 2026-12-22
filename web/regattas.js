// The boxes for regatta sessions: picking which regatta a session belongs to
// (or making a new one), and changing a regatta's name or TechScore link.
// The regattas themselves are saved by edits.js (table regattas).

import { allRegattas, regattaOf, saveRegatta } from "./edits.js";

// Find a place by name (OpenStreetMap's Nominatim): "Boathouse Row, Philadelphia"
// -> { lat, lon, label }. null when nothing matches.
async function findPlace(q) {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=en&q=${encodeURIComponent(q)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`place search ${res.status}`);
  const [hit] = await res.json();
  return hit ? { lat: +hit.lat, lon: +hit.lon, label: hit.display_name } : null;
}

const F = (form) => form.elements; // the boxes in a form, by name
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayMs = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d).getTime(); };
const short = (k) => new Date(dayMs(k)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

// The days a regatta was sailed on, from its sessions: ["2026-10-24", "2026-10-25"]
export function regattaDays(id, sails) {
  return [...new Set(sails.filter((s) => s.regatta_id === id).map((s) => ymd(new Date(s.start_time))))].sort();
}

// "Oct 24, 2026" or "Oct 24, 2026 – Oct 25, 2026"
export function daysLabel(days) {
  if (!days.length) return "";
  return days.length === 1 ? short(days[0]) : `${short(days[0])} – ${short(days[days.length - 1])}`;
}

// A TechScore link has to be a web address; anything else is left out.
function cleanLink(v) {
  v = (v || "").trim();
  if (!v) return null;
  if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
  try { return new URL(v).protocol.startsWith("http") ? v : null; } catch { return null; }
}

function modal(html, onReady) {
  return new Promise((resolve) => {
    const wrap = document.createElement("div");
    wrap.className = "modal-wrap";
    wrap.innerHTML = `<form class="modal modal-form" role="dialog" aria-modal="true" aria-labelledby="modal-t">${html}</form>`;
    const form = wrap.querySelector("form");
    const done = (v) => {
      document.removeEventListener("keydown", onKey);
      wrap.classList.remove("show");
      setTimeout(() => wrap.remove(), 160);
      resolve(v);
    };
    const onKey = (e) => { if (e.key === "Escape") done(null); };
    wrap.addEventListener("click", (e) => {
      if (e.target === wrap || e.target.closest('[data-a="no"]')) done(null);
    });
    document.addEventListener("keydown", onKey);
    document.body.append(wrap);
    requestAnimationFrame(() => wrap.classList.add("show"));
    onReady(form, done);
  });
}

// Host schools you've used before, offered as a dropdown on the host box
// (you can still type a new one).
function hostOptions() {
  const hosts = [...new Set(allRegattas().map((r) => (r.host || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const esc = (v) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<datalist id="host-list">${hosts.map((h) => `<option value="${esc(h)}"></option>`).join("")}</datalist>`;
}

const fieldsHTML = () => `
  <label class="field"><span>Regatta name</span><input name="rname" maxlength="120" autocomplete="off" placeholder="e.g. MAISA Fall Dinghy Champs"></label>
  <label class="field"><span>Host school <small>(optional)</small></span><input name="rhost" maxlength="40" autocomplete="off" list="host-list" placeholder="e.g. Drexel, UD, WAC">${hostOptions()}</label>
  <label class="field"><span>TechScore link <small>(optional)</small></span><input name="rlink" type="text" inputmode="url" spellcheck="false" autocapitalize="none" autocomplete="off" placeholder="scores.collegesailing.org/…"></label>`;

// Which regatta is this session part of? Regattas sailed the same day or the
// day before or after come first and are picked already (day 2 of a regatta
// is then just "Save"). Resolves to the regatta's id, or null if cancelled.
export function pickRegatta(sail, sails) {
  const day = dayMs(ymd(new Date(sail.start_time)));
  const list = allRegattas().map((r) => {
    const days = regattaDays(r.id, sails.filter((s) => s.garmin_id !== sail.garmin_id));
    const near = days.some((k) => Math.abs(dayMs(k) - day) <= 864e5 * 1.5);
    const last = days.length ? dayMs(days[days.length - 1]) : new Date(r.created_at).getTime();
    return { r, days, near, last };
  }).sort((a, b) => (b.near - a.near) || (b.last - a.last));
  const current = sail.regatta_id && regattaOf(sail.regatta_id) ? sail.regatta_id : null;
  const chosen = current || (list[0]?.near ? list[0].r.id : "new");

  const options = list.map(({ r, days, near }) => `
    <label class="pick">
      <input type="radio" name="reg" value="${r.id}"${r.id === chosen ? " checked" : ""}>
      <span><b></b><small>${daysLabel(days) || "No sessions yet"}${near ? " · same weekend" : ""}</small></span>
    </label>`).join("");

  return modal(`
    <h3 id="modal-t">Which regatta?</h3>
    <p>${short(ymd(new Date(sail.start_time)))}</p>
    <div class="picks">
      ${options}
      <label class="pick">
        <input type="radio" name="reg" value="new"${chosen === "new" ? " checked" : ""}>
        <span><b>New regatta</b></span>
      </label>
      <div class="new-fields"${chosen === "new" ? "" : " hidden"}>${fieldsHTML()}</div>
    </div>
    <p class="form-error" role="alert"></p>
    <div class="modal-btns"><button type="button" class="btn-plain" data-a="no">Cancel</button><button type="submit" class="btn-primary">Save</button></div>`,
  (form, done) => {
    // Names are your own text: put them in as text, never as HTML.
    form.querySelectorAll(".pick b").forEach((b, i) => { if (list[i]) b.textContent = list[i].r.name; });
    const fields = form.querySelector(".new-fields");
    const err = form.querySelector(".form-error");
    form.addEventListener("change", () => {
      fields.hidden = F(form).reg.value !== "new";
      if (!fields.hidden) F(form).rname.focus();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      if (F(form).reg.value !== "new") return done(F(form).reg.value);
      const name = F(form).rname.value.trim();
      if (!name) { err.textContent = "Give the regatta a name."; return F(form).rname.focus(); }
      const link = F(form).rlink.value.trim();
      if (link && !cleanLink(link)) { err.textContent = "That TechScore link doesn't look like a web address."; return; }
      try {
        const r = await saveRegatta({ name, host: F(form).rhost.value.trim() || null, techscore_url: cleanLink(link) });
        done(r.id);
      } catch (ex) { err.textContent = `Couldn't save the regatta: ${ex.message}`; }
    });
    (fields.hidden ? form.querySelector("input:checked") : F(form).rname).focus();
  });
}

// Change a regatta's name or TechScore link. Resolves true once saved.
export function editRegatta(id) {
  const r = regattaOf(id);
  if (!r) return Promise.resolve(false);
  return modal(`
    <h3 id="modal-t">Edit regatta</h3>
    ${fieldsHTML()}
    <p class="form-error" role="alert"></p>
    <div class="modal-btns"><button type="button" class="btn-plain" data-a="no">Cancel</button><button type="submit" class="btn-primary">Save</button></div>`,
  (form, done) => {
    F(form).rname.value = r.name;
    F(form).rlink.value = r.techscore_url || "";
    F(form).rhost.value = r.host || "";
    const err = form.querySelector(".form-error");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = F(form).rname.value.trim();
      if (!name) { err.textContent = "Give the regatta a name."; return; }
      const link = F(form).rlink.value.trim();
      if (link && !cleanLink(link)) { err.textContent = "That TechScore link doesn't look like a web address."; return; }
      try {
        await saveRegatta({ id, name, host: F(form).rhost.value.trim() || null, techscore_url: cleanLink(link) });
        done(true);
      } catch (ex) { err.textContent = `Couldn't save: ${ex.message}`; }
    });
    F(form).rname.focus();
  });
}

// A regatta you sailed without recording it on the watch: name, days, place
// and TechScore link. Pass an id to change one. Resolves to the saved regatta,
// or null if cancelled.
export function unrecordedBox(id = null) {
  const r = id ? regattaOf(id) : null;
  return modal(`
    <h3 id="modal-t">${r ? "Edit regatta" : "Add a regatta"}</h3>
    <label class="field"><span>Regatta name</span><input name="rname" maxlength="120" autocomplete="off" placeholder="e.g. Drexel Philly Fleet Race"></label>
    <div class="field-row">
      <label class="field"><span>First day</span><input name="d1" type="date" required></label>
      <label class="field"><span>Last day <small>(if 2+ days)</small></span><input name="d2" type="date"></label>
    </div>
    <label class="field"><span>About what time? <small>(optional, for the wind)</small></span><input name="t" type="time"></label>
    <label class="field"><span>Place</span>
      <span class="place-row"><input name="place" maxlength="160" autocomplete="off" placeholder="e.g. Boathouse Row, Philadelphia"><button type="button" class="btn-plain" data-a="find">Find</button></span>
      <small class="place-found"></small>
    </label>
    <label class="field"><span>Host school <small>(optional)</small></span><input name="rhost" maxlength="40" autocomplete="off" list="host-list" placeholder="e.g. Drexel, UD, WAC">${hostOptions()}</label>
  <label class="field"><span>TechScore link <small>(optional)</small></span><input name="rlink" type="text" inputmode="url" spellcheck="false" autocapitalize="none" autocomplete="off" placeholder="scores.collegesailing.org/…"></label>
    <p class="form-error" role="alert"></p>
    <div class="modal-btns"><button type="button" class="btn-plain" data-a="no">Cancel</button><button type="submit" class="btn-primary">Save</button></div>`,
  (form, done) => {
    const f = F(form);
    const err = form.querySelector(".form-error");
    const found = form.querySelector(".place-found");
    let spot = r?.lat != null ? { lat: r.lat, lon: r.lon, label: r.place, q: r.place } : null;
    if (r) {
      f.rname.value = r.name;
      f.d1.value = r.start_date || "";
      f.d2.value = r.end_date && r.end_date !== r.start_date ? r.end_date : "";
      f.place.value = r.place || "";
      if (r.sailed_at) {
        const at = new Date(r.sailed_at);
        f.t.value = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
      }
      f.rlink.value = r.techscore_url || "";
      f.rhost.value = r.host || "";
      if (spot) found.textContent = "Pin set on the map.";
    }
    async function lookup() {
      const q = f.place.value.trim();
      if (!q) { spot = null; found.textContent = ""; return true; }
      if (spot?.q === q) return true;
      found.textContent = "Looking…";
      try {
        const hit = await findPlace(q);
        if (!hit) { spot = null; found.textContent = ""; err.textContent = "Couldn't find that place. Try adding the city, like \"Boathouse Row, Philadelphia\"."; return false; }
        spot = { ...hit, q };
        found.textContent = `Found: ${hit.label}`;
        return true;
      } catch (ex) { found.textContent = ""; err.textContent = `Couldn't look up the place: ${ex.message}`; return false; }
    }
    f.place.addEventListener("input", () => { if (spot?.q !== f.place.value.trim()) found.textContent = ""; });
    form.querySelector('[data-a="find"]').addEventListener("click", () => { err.textContent = ""; lookup(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      const name = f.rname.value.trim();
      if (!name) { err.textContent = "Give the regatta a name."; return f.rname.focus(); }
      const d1 = f.d1.value, d2 = f.d2.value || d1;
      if (!d1) { err.textContent = "Pick the first day."; return f.d1.focus(); }
      if (d2 < d1) { err.textContent = "The last day is before the first day."; return f.d2.focus(); }
      const link = f.rlink.value.trim();
      if (link && !cleanLink(link)) { err.textContent = "That TechScore link doesn't look like a web address."; return; }
      if (!(await lookup())) return;
      if (f.t.value && !spot) { err.textContent = "Add the place too, so the wind can be looked up there."; return f.place.focus(); }
      // The time on the first day, in this device's time zone.
      const sailed_at = f.t.value ? new Date(`${d1}T${f.t.value}`).toISOString() : null;
      try {
        const saved = await saveRegatta({
          ...(r ? { id: r.id } : {}), name, host: f.rhost.value.trim() || null, techscore_url: cleanLink(link), start_date: d1, end_date: d2,
          place: spot ? f.place.value.trim() : null, lat: spot?.lat ?? null, lon: spot?.lon ?? null, sailed_at,
        });
        done(saved);
      } catch (ex) { err.textContent = `Couldn't save the regatta: ${ex.message}`; }
    });
    f.rname.focus();
  });
}

// Which race is this stretch? options: [{ race, label }]. Resolves to the
// race ("3B"), "" for "work it out for me", or null if cancelled.
export function pickRace(options, chosen, canReset) {
  return modal(`
    <h3 id="modal-t">Which race is this?</h3>
    <label class="field"><span>Race</span><select name="race">
      ${options.map((o) => `<option value="${o.race}"${o.race === chosen ? " selected" : ""}></option>`).join("")}
      ${canReset ? `<option value="">Work it out for me</option>` : ""}
    </select></label>
    <p class="form-error" role="alert"></p>
    <div class="modal-btns"><button type="button" class="btn-plain" data-a="no">Cancel</button><button type="submit" class="btn-primary">Save</button></div>`,
  (form, done) => {
    options.forEach((o, i) => { F(form).race.options[i].textContent = o.label; });
    form.addEventListener("submit", (e) => { e.preventDefault(); done(F(form).race.value); });
    F(form).race.focus();
  });
}

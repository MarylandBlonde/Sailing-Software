// The boxes for regatta sessions: picking which regatta a session belongs to
// (or making a new one), and changing a regatta's name or TechScore link.
// The regattas themselves are saved by edits.js (table regattas).

import { allRegattas, regattaOf, saveRegatta } from "./edits.js";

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

const fieldsHTML = `
  <label class="field"><span>Regatta name</span><input name="rname" maxlength="120" autocomplete="off" placeholder="e.g. MAISA Fall Dinghy Champs"></label>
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
      <div class="new-fields"${chosen === "new" ? "" : " hidden"}>${fieldsHTML}</div>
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
        const r = await saveRegatta({ name, techscore_url: cleanLink(link) });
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
    ${fieldsHTML}
    <p class="form-error" role="alert"></p>
    <div class="modal-btns"><button type="button" class="btn-plain" data-a="no">Cancel</button><button type="submit" class="btn-primary">Save</button></div>`,
  (form, done) => {
    F(form).rname.value = r.name;
    F(form).rlink.value = r.techscore_url || "";
    const err = form.querySelector(".form-error");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = F(form).rname.value.trim();
      if (!name) { err.textContent = "Give the regatta a name."; return; }
      const link = F(form).rlink.value.trim();
      if (link && !cleanLink(link)) { err.textContent = "That TechScore link doesn't look like a web address."; return; }
      try {
        await saveRegatta({ id, name, techscore_url: cleanLink(link) });
        done(true);
      } catch (ex) { err.textContent = `Couldn't save: ${ex.message}`; }
    });
    F(form).rname.focus();
  });
}

// Makes the app open fast and work offline, and makes it installable.
//
// App files: served straight from this device's cache, then refreshed from the
// network in the background, and the app (app.js) switches over once a new release is saved.
// Bumping CACHE below installs a fresh full copy of the app files at once.
//
// Libraries (vendor/): their file names carry the version, so a saved copy
// never goes stale. They are kept across releases and only fetched once.
//
// Data (sessions, tracks, map tiles, weather) always comes from the network.
const CACHE = "sails-shell-v43";
const VENDOR = "sails-vendor-v1";
const SHELL = ["./", "index.html", "style.css", "app.js", "timeline.js", "weather.js", "basemap.js", "dashboard.js", "cardview.js", "edits.js", "races.js", "regattas.js", "regatta-races.js", "config.js", "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png"];
// Needed for the first screen; MapLibre (1 MB) is saved the first time a map uses it.
const VENDOR_FILES = ["vendor/leaflet-1.9.4/leaflet.js", "vendor/leaflet-1.9.4/leaflet.css", "vendor/supabase-js-2.120.1.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(Promise.all([
    // "reload" skips the browser's own cache so the new copy is really new.
    caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))),
    caches.open(VENDOR).then((c) => c.addAll(VENDOR_FILES)),
  ]));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== VENDOR).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;

  // Libraries: cache first, network only the first time.
  if (url.pathname.includes("/vendor/")) {
    e.respondWith(
      caches.open(VENDOR).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) c.put(req, res.clone());
        return res;
      })))
    );
    return;
  }

  // App files: answer from the cache right away and refresh it in the
  // background; wait for the network only when nothing is saved yet.
  const page = req.mode === "navigate";
  e.respondWith(
    caches.open(CACHE).then(async (c) => {
      const hit = await c.match(req, { ignoreSearch: page }) || (page ? await c.match("index.html") : undefined);
      const fresh = fetch(req).then((res) => {
        if (res.ok) c.put(req, res.clone());
        return res;
      });
      if (hit) {
        e.waitUntil(fresh.catch(() => {}));
        return hit;
      }
      return fresh;
    })
  );
});

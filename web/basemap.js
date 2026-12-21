// Map backgrounds and the settings that choose them. Settings are saved on
// this phone (localStorage).
//
//   source    "clean"    OpenFreeMap vector map: sharp at any zoom, almost no
//                        land labels (worldwide)
//             "street"   OpenStreetMap with all its labels (worldwide, the default)
//             "nautical" NOAA chart with depths and buoys (US waters; outside
//                        them the clean map is used)
//   seamarks  "on"/"off" OpenSeaMap buoys, channel markers and lights on top
//                        (worldwide; off by default)
//   satellite "on"/"off" the satellite button on the map; swaps the source for
//                        Esri satellite photos

const DEFAULTS = { source: "street", seamarks: "off", satellite: "off" };

export function getSetting(key) {
  try { return localStorage.getItem(`sails.${key}`) || DEFAULTS[key]; } catch { return DEFAULTS[key]; }
}
export function saveSetting(key, value) {
  try { localStorage.setItem(`sails.${key}`, value); } catch { /* private mode: not saved */ }
}

// Every layer stretches its closest tiles so you can zoom in to level 22.
const MAX_ZOOM = 22;

// --- Clean map (OpenFreeMap + MapLibre) ---------------------------------

// Land labels to keep: only big places, so you know where you are when zoomed
// out. Water names stay. Shops, streets, road numbers, towns and so on go.
const KEEP_LABELS = new Set([
  "waterway_line_label", "water_name_point_label", "water_name_line_label",
  "label_city", "label_city_capital", "label_state", "label_country_1", "label_country_2", "label_country_3",
]);

let maplibreReady = null;
function loadMapLibre() {
  const add = (tag, attrs) => new Promise((ok, fail) => {
    const el = Object.assign(document.createElement(tag), attrs, { onload: ok, onerror: fail });
    document.head.append(el);
  });
  maplibreReady ??= add("link", { rel: "stylesheet", href: "https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.css" })
    .then(() => add("script", { src: "https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js" }))
    .then(() => add("script", { src: "https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.1.4/leaflet-maplibre-gl.js" }))
    .catch((e) => { maplibreReady = null; throw e; });
  return maplibreReady;
}

let cleanStyle = null;
async function getCleanStyle() {
  if (cleanStyle) return cleanStyle;
  const res = await fetch("https://tiles.openfreemap.org/styles/liberty");
  if (!res.ok) throw new Error(`map style ${res.status}`);
  const style = await res.json();
  style.layers = style.layers.filter((l) =>
    l.id !== "building-3d" && (l.type !== "symbol" || KEEP_LABELS.has(l.id))
  );
  return (cleanStyle = style);
}

async function cleanLayer() {
  const [style] = await Promise.all([getCleanStyle(), loadMapLibre()]);
  return L.maplibreGL({
    style,
    attribution: '&copy; <a href="https://openfreemap.org">OpenFreeMap</a> &copy; OpenStreetMap',
    interactive: false,
  });
}

// --- Light grey map for the desktop dashboard ------------------------------

// OpenFreeMap "positron": pale grey land, light water, few labels. Used by the
// dashboard's overview map and the small maps on the session cards. Each one
// is a WebGL map, so the dashboard only keeps the ones on screen alive.
let positronStyle = null;
async function getPositronStyle() {
  if (positronStyle) return positronStyle;
  const res = await fetch("https://tiles.openfreemap.org/styles/positron");
  if (!res.ok) throw new Error(`map style ${res.status}`);
  return (positronStyle = await res.json());
}

// snapshot: true makes a map that can be copied into a picture (the session cards).
export async function lightLayer({ snapshot = false } = {}) {
  try {
    const [style] = await Promise.all([getPositronStyle(), loadMapLibre()]);
    return L.maplibreGL({
      style,
      ...(snapshot ? { padding: 0, canvasContextAttributes: { preserveDrawingBuffer: true }, preserveDrawingBuffer: true, fadeDuration: 0 } : {}),
      attribution: '&copy; <a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://openmaptiles.org">OpenMapTiles</a> &copy; OpenStreetMap',
      interactive: false,
    });
  } catch (e) {
    console.warn("Light map didn't load, using a greyed street map", e);
    return L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap", maxNativeZoom: 19, maxZoom: MAX_ZOOM, className: "tiles-muted",
    });
  }
}

// The same light map for the session-card pictures, without any text labels:
// at card size they're barely readable, and leaving them out means no label
// fonts to download and quicker drawing. Also loads MapLibre (the cards use
// it directly, as one hidden map: see dashboard.js).
export async function cardStyle() {
  const [style] = await Promise.all([getPositronStyle(), loadMapLibre()]);
  return { ...style, layers: style.layers.filter((l) => l.type !== "symbol") };
}

// --- Picture-tile layers ---------------------------------------------------

const streetLayer = () => L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenStreetMap",
  maxNativeZoom: 19,
  maxZoom: MAX_ZOOM,
});

// NOAA Chart Display Service, updated weekly. Its tile levels start at
// web-map zoom 2, hence the offset. It lists levels down to zoom 18, but only
// has pictures down to zoom 16 (deeper ones come back "not found", which made
// the land vanish), so stretch the zoom 16 pictures from there on.
const nauticalLayer = () => L.tileLayer("https://gis.charttools.noaa.gov/arcgis/rest/services/MarineChart_Services/NOAACharts/MapServer/tile/{z}/{y}/{x}", {
  attribution: "NOAA chart, not for navigation",
  zoomOffset: -2,
  minZoom: 2,
  maxNativeZoom: 16,
  maxZoom: MAX_ZOOM,
});

const satelliteLayer = () => L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
  attribution: "Esri, Maxar, Earthstar Geographics",
  maxNativeZoom: 19,
  maxZoom: MAX_ZOOM,
});

const seamarkLayer = () => L.tileLayer("https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenSeaMap",
  pane: "seamarks",
  maxNativeZoom: 18,
  maxZoom: MAX_ZOOM,
});

// Rough boxes around the waters NOAA charts: lower 48 and Great Lakes,
// Alaska, Hawaii, Puerto Rico and the Virgin Islands, Guam and the Marianas.
const NOAA_BOXES = [
  [24, -125, 49.5, -66.5], [51, -180, 72, -129], [18.5, -161, 22.5, -154],
  [17.5, -68, 18.7, -64.5], [13, 144.5, 21, 146.2],
];
export const inNoaaWaters = ([lat, lon]) =>
  NOAA_BOXES.some(([s, w, n, e]) => lat >= s && lat <= n && lon >= w && lon <= e);

// --- Putting it on the map -------------------------------------------------

let base = null, baseKey = null, seamarks = null, request = 0;

// Show the right background for this sail. `center` is [lat, lon].
export async function applyBasemap(map, center) {
  if (!map.getPane("seamarks")) map.createPane("seamarks").style.zIndex = 250;

  let source = getSetting("source");
  if (source === "nautical" && center && !inNoaaWaters(center)) source = "clean";
  const key = getSetting("satellite") === "on" ? "satellite" : source;

  if (key !== baseKey) {
    const mine = ++request;
    let layer;
    try {
      layer = key === "clean" ? await cleanLayer()
        : key === "nautical" ? nauticalLayer()
        : key === "satellite" ? satelliteLayer()
        : streetLayer();
    } catch (e) {
      console.warn("Clean map didn't load, using the street map", e);
      layer = streetLayer();
    }
    if (mine !== request) return; // a newer choice came in while this loaded
    if (base) base.remove();
    base = layer.addTo(map);
    baseKey = key;
  }

  const wantMarks = getSetting("seamarks") === "on";
  if (wantMarks && !seamarks) seamarks = seamarkLayer().addTo(map);
  if (!wantMarks && seamarks) { seamarks.remove(); seamarks = null; }
}

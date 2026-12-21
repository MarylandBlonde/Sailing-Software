// The view of a session card's map, shared by the dashboard (web/dashboard.js)
// and the page the sync uses to draw card pictures (web/tile-render.html).

// Where the card's map looks: the same view the card maps have always had
// (Leaflet's fitBounds with 18 px padding, zoom in quarter steps, at most
// zoom 18), worked out here so the line can be drawn before the map exists.
const MAX_LAT = 85.0511287798;
export const mercX = (lon) => (lon + 180) / 360;
export const mercY = (lat) => {
  const s = Math.sin((Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
export const latOf = (y) => (Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) * 360) / Math.PI - 90;

export function cardView(segs, w, h, bounds = null) {
  let west = Infinity, east = -Infinity, north = -Infinity, south = Infinity;
  for (const seg of bounds ? [bounds] : segs) for (const [la, lo] of seg) {
    if (lo < west) west = lo;
    if (lo > east) east = lo;
    if (la > north) north = la;
    if (la < south) south = la;
  }
  if (west === Infinity) return { cx: mercX(-76.4), cy: mercY(39), zoom: 10 }; // no track: the usual sailing area
  const cx = (mercX(west) + mercX(east)) / 2, cy = (mercY(north) + mercY(south)) / 2;
  const PAD = 18, SNAP = 0.25;
  let zoom = Math.log2(Math.min((w - 2 * PAD) / ((mercX(east) - mercX(west)) * 256), (h - 2 * PAD) / ((mercY(south) - mercY(north)) * 256)));
  if (Number.isFinite(zoom)) {
    zoom = Math.round(zoom / (SNAP / 100)) * (SNAP / 100); // as Leaflet does: within 1% of a step counts as that step
    zoom = Math.floor(zoom / SNAP) * SNAP;
  }
  return { cx, cy, zoom: Math.max(0, Math.min(18, Number.isFinite(zoom) ? zoom : 18)) };
}

// Card pictures drawn by the sync (sailing/tile_pictures.py with
// web/tile-render.html): a larger area than any card, centred on the session
// and at the zoom a typical card uses, so the app can cut out the part its
// card shows. v: bump to have the sync draw them all again.
export const SERVER_PIC = { v: 1, w: 560, h: 300, dpr: 3, refW: 420, refH: 215 };

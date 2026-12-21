// Draws session card pictures for the sync (sailing/tile_pictures.py), with
// the same light map the dashboard uses (cardStyle in basemap.js). Each
// picture covers more than any card, centred on the session, at the zoom a
// typical card uses (SERVER_PIC in cardview.js); the dashboard cuts out the
// part its card shows. The sync calls window.drawCardPicture(bounds) and
// gets back { z, webp } (webp as base64), or an error message.

import { cardStyle } from "./basemap.js";
import { cardView, latOf, SERVER_PIC } from "./cardview.js";

const box = document.getElementById("map");
Object.assign(box.style, { width: `${SERVER_PIC.w}px`, height: `${SERVER_PIC.h}px` });
let map = null;

async function getMap() {
  if (map) return map;
  const style = await cardStyle();
  map = new maplibregl.Map({
    container: box, style, interactive: false, attributionControl: false, fadeDuration: 0,
    pixelRatio: SERVER_PIC.dpr, canvasContextAttributes: { preserveDrawingBuffer: true }, preserveDrawingBuffer: true,
    center: [-76.4, 39], zoom: 9,
  });
  await new Promise((ok) => map.once("load", ok));
  return map;
}

const idle = (m, ms) => new Promise((ok) => { const t = setTimeout(ok, ms); m.once("idle", () => { clearTimeout(t); ok(); }); });
const drawn = (m) => {
  try { return m.areTilesLoaded() && m.queryRenderedFeatures().some((f) => f.layer?.type !== "background"); } catch { return false; }
};

window.drawCardPicture = async ([south, west, north, east]) => {
  const m = await getMap();
  const view = cardView([], SERVER_PIC.refW, SERVER_PIC.refH, [[south, west], [north, east]]);
  m.jumpTo({ center: [view.cx * 360 - 180, latOf(view.cy)], zoom: view.zoom - 1 }); // MapLibre counts zoom one lower
  m.triggerRepaint();
  await idle(m, 20000);
  for (let i = 0; i < 10 && !drawn(m); i++) { m.triggerRepaint(); await idle(m, 3000); }
  if (!drawn(m)) return { error: "the map didn't finish drawing" };
  const src = m.getCanvas();
  const c = Object.assign(document.createElement("canvas"), { width: src.width, height: src.height });
  const g = c.getContext("2d");
  g.fillStyle = "#f2f3f5"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0);
  const blob = await new Promise((ok) => c.toBlob(ok, "image/webp", 0.85));
  if (!blob || blob.type !== "image/webp" || blob.size < 500) return { error: "the picture came out empty" };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { z: view.zoom, webp: btoa(bin) };
};
window.cardPictureReady = true;

# Libraries served with the app

Hosted here instead of from unpkg or jsDelivr, so the app talks to fewer
servers, a library update can never change the app by surprise, and the
service worker can keep them on the phone. Each file name carries its version,
so `_headers` lets browsers keep them for a year and `sw.js` keeps them across
releases.

| File | Library | From |
| --- | --- | --- |
| `leaflet-1.9.4/` | Leaflet 1.9.4 (map) | npm `leaflet@1.9.4`, `dist/` (source map line removed) |
| `maplibre-gl-5.24.1/` | MapLibre GL JS 5.24.1 (clean and light maps) | npm `maplibre-gl@5.24.1`, `dist/` (source map line removed) |
| `maplibre-gl-leaflet-0.1.4.js` | MapLibre inside Leaflet | npm `@maplibre/maplibre-gl-leaflet@0.1.4`, `leaflet-maplibre-gl.js` |
| `supabase-js-2.120.1.js` | supabase-js 2.120.1 (database and sign-in), one file | built, see below |

supabase-js is published as many small files. To make the single file:

```sh
npm i @supabase/supabase-js@2.120.1 esbuild
echo 'export { createClient } from "@supabase/supabase-js";' > entry.js
npx esbuild entry.js --bundle --format=esm --minify --target=es2020 --legal-comments=eof --outfile=supabase-js-2.120.1.js
```

To update a library: add the new version under a new name, point `index.html`,
`app.js`, `basemap.js` and `sw.js` at it, delete the old one, and bump
`CACHE` in `sw.js`.

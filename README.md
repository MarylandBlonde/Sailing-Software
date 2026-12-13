# Sailing-Software
Building an alternative to ChartedSails, etc. I'm not trying to drop $40 a month just to track some college club sailing.

## What's here so far

- `sailing/fit_reader.py` reads a Garmin `.FIT` activity into a track: time, position, speed (knots) and heading, plus the sail's summary.
- `scripts/preview_map.py` draws a sail on a map as an HTML file, coloured by speed, with tacks and gybes marked and a speed over ground timeline underneath (knots, smoothed over 5 seconds). Hover the timeline to see where the boat was.
- `sailing/maneuvers.py` finds tacks, gybes and other big turns. It needs the wind direction: pass `--wind-from 270` (degrees the wind came from) to the preview script, or it makes a rough guess from the track.
- `sailing/weather.py` finds the wind and weather for a sail from the closest data: the nearest NOAA station that recorded wind (and air/water temperature) during the sail, every 6 minutes, and Open-Meteo's weather model at the sail's location for sky and rain (and wind, if no station is within 25 nm). The sync saves it in each track, along with tacks and gybes labelled using that wind.
- `sailing/sync.py` copies new sails from Garmin Connect into Supabase. `.github/workflows/sync.yml` runs it every 2 hours.
- To add wind and weather to sails saved before that feature: Actions > Sync sails from Garmin > Run workflow, and pick "only sails without it" under weather.
- `supabase/schema.sql` sets up the database table and storage buckets (run once in Supabase's SQL Editor).
- `web/` is the phone app: sign in, see your sails, tap one to see the course coloured by speed, a wind arrow, tack (T) and gybe (G) markers, and the wind and weather. It's a static web app you can install on your phone's home screen. It's hosted free on Cloudflare Pages at https://mdsails.pages.dev (output directory `web`, no build command, build watch path `web/*`).
- `supabase/app_access.sql` lets signed-in app users read sails (run once in Supabase's SQL Editor).
- `tests/` checks the reader against a real sail (`tests/data/sample_sail.fit`).

## Try it

```
pip install -e ".[dev]"
pytest
python scripts/preview_map.py tests/data/sample_sail.fit
```

Then open `output/sample_sail.html` in a browser.

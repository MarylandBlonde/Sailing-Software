# Sailing Software

A free, self-hosted alternative to ChartedSails for logging college club sailing. I'm not paying $40 a month just to see my tracks.

I built this solely with Claude. I myself have no coding or software development skills. I did design the UI via sketch that was then implemented by Claude. Other than these 4 sentences this README is claude-written. Follow me on Twitter! https://x.com/Maryland_Blonde 

Record a session on a Garmin Instinct 2, and it shows up in the app by itself a couple of hours later: the course on a map coloured by speed, a speed timeline, every tack and gybe, and the wind and weather from that day.

**Live app:** https://mdsails.pages.dev (works on desktop, requires id and password)

## What it does

**Automatic sync from the watch.** Every 2 hours a GitHub Action signs in to Garmin Connect, finds new sailing activities and saves them to a free Supabase database. There's no cable and no manual export.

**Dashboard (the home page).** Laid out one column on a phone and wider on a desktop.

- A season picker (Fall 2026, Spring 2027, a whole year...) that only lists seasons with sessions in them
- Days on the water and hours sailed, with a running total chart
- A calendar of the days you sailed; tap a day to open its session
- An overview map with a marker for each session
- Recent Sessions: a card per session with a small map of the track, date, place, time on the water, average and max speed, wind and air temperature

**Session view.** Opens when you tap a session.

- The full-screen course, coloured from blue (slow) to red (fast), with a boat marker that points the way it was heading
- Tack (T) and gybe (G) markers, worked out from the track and the real wind direction
- A pull-up panel with time, distance (nm), average and max speed, plus a speed over ground timeline in knots. Touch or hover the timeline to move the boat along the course.
- A weather button for air temperature, wind speed and direction, and gusts
- Map styles in Settings: Clean (the default, with very few land labels), Street, or NOAA nautical charts, an optional buoy overlay, and a satellite button

**Honest numbers.**

- Max speed is the best 5-second average, not a 1-second GPS spike
- Watch pauses of a minute or more (at the dock, on the coach boat) are left out of session time, and show as small pause and resume markers and a gap in the timeline
- Two sessions on the same day stay separate

**Wind and weather.** For each session the sync takes wind and temperature from the nearest NOAA station that was recording at the time (every 6 minutes), and sky and rain from Open-Meteo's weather model. If no station is within 25 nm, wind comes from Open-Meteo too.

**Fixing sessions.** With an edit login you can remove something that isn't a session (say, a run) or drag across the timeline to cut a stretch out (like the car ride home). A confirm box comes up first, and you can undo after. Your fixes are kept separately, so later syncs never put them back.

**Sign-in and sharing.** You sign in with a short ID and a password. One ID can have two passwords: a guest password that can only look (good for sharing with guests) and an edit password that can also remove and cut.

## How it's built

```
Garmin watch -> Garmin Connect -> GitHub Action (every 2 h) -> Supabase -> web app (Cloudflare Pages)
```

Everything runs on free tiers.

| Part | Where |
| --- | --- |
| Read a Garmin `.FIT` file into a track (time, position, speed, heading, pauses) | `sailing/fit_reader.py` |
| Find tacks and gybes | `sailing/maneuvers.py` |
| Max speed and smoothing | `sailing/speed.py` |
| Wind and weather lookup | `sailing/weather.py` |
| Sync from Garmin Connect to Supabase | `sailing/sync.py`, `.github/workflows/sync.yml` |
| Database and storage setup | `supabase/*.sql` |
| The web app (plain HTML, CSS and JavaScript, no build step) | `web/` |
| Make a standalone HTML map of one `.FIT` file | `scripts/preview_map.py` |
| Tests, including a real session file | `tests/` |

## Setting it up

1. **Supabase.** Make a free project, then run each file in `supabase/` once in its SQL Editor: `schema.sql`, `app_access.sql`, `sail_edits.sql`, `session_types.sql`, `session_previews.sql`, `regatta_results.sql`, `race_presses.sql` and `cut_max_speed.sql`. Turn off sign-ups and add the app's logins under Authentication > Users. The comments at the top of `sail_edits.sql` explain the view and edit logins.
2. **GitHub secrets.** Add `GARMIN_EMAIL`, `GARMIN_PASSWORD` and `SUPABASE_SECRET_KEY` under Settings > Secrets and variables > Actions. Never put them in the code.
3. **Web app.** Put your Supabase project URL and its publishable (public) key in `web/config.js`. On Cloudflare Pages, connect this repo with output directory `web`, no build command, and build watch path `web/*`.

### Running the sync by hand

Go to Actions > **Sync sails from Garmin** > Run workflow. The options are:

- **Check from this date:** look further back than the usual 14 days, for example to load a whole season
- **Weather:** add wind and weather to sessions saved before that feature existed (this also corrects their max speed)
- **Recalc:** re-read every saved session from its watch file, for example after a change to how pauses are handled

## Try it locally

You need Python 3.10 or newer.

```
pip install -e ".[dev]"
pytest
python scripts/preview_map.py tests/data/sample_sail.fit
```

Then open `output/sample_sail.html` in a browser. Add `--wind-from 270` (the direction the wind came from, in degrees) for accurate tack and gybe labels.

## Notes

- The Garmin sync uses the unofficial `garminconnect` Python library, because Garmin's official API isn't open to individuals. It can break if Garmin changes their sign-in.
- Built for an Instinct 2. Other Garmin watches that record sailing activities should work too.

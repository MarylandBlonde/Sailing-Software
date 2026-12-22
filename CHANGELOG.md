# Changelog

## Unreleased

- **Better race starts and finishes.** A found race now starts where you began the first beat, not after the first tack. The app works out the wind from your own tacks, since the weather station's can be well off on the water. Sailing upwind and back down to the line before the start no longer counts as the race, and a race now ends where you finished the last leg, not after the reaching about that follows. A race TechScore lists that you gave up on the first beat is found too. Lap presses and races you set by hand stay as they are.
- **Wrong races on TechScore.** If TechScore lists a race you didn't sail, tap it in the race picker and choose **I didn't sail it** (edit login). Syncs keep your change.
- **Races on the speed chart.** With a whole regatta open, each race is shaded on the speed chart and labeled like its button (1B, 2B).
- **New versions show up by themselves.** The app now switches to a new version as soon as it has downloaded it, instead of on the next open. If you're already using it, it waits until you leave the app.
- **Max speed leaves out cuts.** A session tile's Max no longer counts stretches you cut out, such as a car ride. Sessions cut earlier are corrected by the next sync. Needs `supabase/cut_max_speed.sql` run once.
- **Races from the lap button.** Press the watch's lap button at each race's start and finish (turn on **Lap Key** in the activity's settings), with no pausing. The session then shows each race numbered on the map and the speed timeline, and a list with its time, distance and average speed; tap a race to move the map to it. Forgot a press, or pressed by accident? With the edit login, **Fix races** under the speed chart adds or removes presses (needs `supabase/race_presses.sql` run once). New sessions get this by themselves; press the sync's recalc button once to bring in laps from older ones.
- **Regatta results from TechScore.** For every regatta with a TechScore link, the sync reads your team's place, your division's place, and your finish in each race you sailed. The card shows the team's place; the rest is in the session view. Team racing keeps just the link. Needs `supabase/regatta_results.sql` run once.
- **One regatta, one session.** A regatta's sessions now share one card and one map pin and open together. Pick a race above the stats ("3B 11th") to see only that race on the map, the speed chart and the numbers. The app finds the races in your track (the watch's lap presses win when there are any) and puts TechScore's race numbers on them. With the edit login, **Change** corrects a race, and dragging across the speed chart then pressing the flag marks one the app missed.
- **Tile tracks match the calendar.** The track on each session tile is now the calendar's blue, or its dark green for a regatta, instead of pink.
- **Smaller track files.** Tracks are now saved packed, about 10 times smaller, with exactly the same points, so sessions open faster on cell signal. New sessions are saved this way; press the sync's recalc button once to repack the older ones (they keep working either way).
- **Faster app start.** The installed app opens from the phone's own saved copy and checks for updates in the background, so a new version shows up on the next open. The map and database libraries are now served by MD Sails itself, pinned to exact versions, and kept on the phone. Sessions open faster: the track starts downloading the moment you touch a card, and a track the app already has is reused.
- **Regattas without a watch track.** "Add Non-Tracked Session" on the dashboard adds a regatta by name, days, place (found by name) and optional TechScore link. It shows as dark green days on the calendar, a dark green pin on the map, and a "No track recorded" card. Give it about one time and the sync fills in the wind and weather for that hour at that place. It counts toward days sailing, not hours. Needs `supabase/session_types.sql` run again.
- **Practice or regatta.** New sessions wait in a **Pending** box at the top of the dashboard until you mark each one Practice or Regatta (edit login only). A **Type** picker (All / Practice / Regattas) filters the stats, calendar, map and sessions. Regatta days and map pins are dark green.
- **Regattas.** A regatta has a name and an optional TechScore link, and holds all its sessions, so a two-day regatta stays together. When you mark a session as a regatta, a regatta sailed the same weekend is already picked. Change a session's type, its regatta, or a regatta's name and link from the card's three-dot menu. Needs `supabase/session_types.sql` run once.
- **Dashboard opens faster, on any phone.** The dashboard shows straight away from the copy saved on your device, then refreshes. Session tiles, map pins, place names and tile weather come from a small preview the sync saves for each session (about 5 KB), instead of downloading every full track. Needs `supabase/session_previews.sql` run once and one sync run with **recalc** ticked.
- **Session tiles ready on a new phone.** The sync now draws each session tile's map picture itself, so a phone or computer opening the dashboard for the first time just downloads it instead of drawing every map.

## v3.0 — first full version (December 13, 2026)

The first milestone is reached: sessions come off the Garmin Instinct 2 automatically and show up on the map with speed, tacks and gybes, and the day's wind and weather.

**New since v2.0**

- **Watch pauses left out of session time.** Time paused on the watch (at the dock or on the coach boat) no longer counts. Pauses show as small pause and resume badges on the map and a gap in the speed timeline. Pauses under a minute still count as sailing time, with no break in the track. Session time starts from Garmin's own timer.
- **Pause badges come in pairs.** Hover or tap a pause badge to light up its matching resume badge.
- **Better tack and gybe detection.** Slow, rounded tacks and gybes are now caught, and the labels follow wind shifts during the session.
- **Show or hide tack and gybe marks.** A new map button turns the T and G marks on or off, and the app remembers your choice. When zoomed out, marks shrink to small dots so busy practice sessions stay readable.
- **Wind arrow follows the timeline.** As you scrub the timeline, the wind arrow turns to the wind at that moment.
- **Phone dashboard.** The dashboard works on phones, with a bigger calendar and session tiles.
- **Map and timeline polish.** Sharper map tiles under the track, and the top-speed dot sits on the speed line.
- **Settings.** Settings shows who is signed in and whether it is the admin login.
- **Fixes.** Blank and black session tiles on the dashboard.
- **README** rewritten for the current app.

## v2.0

Desktop dashboard with season stats, an activity calendar, an overview map and session cards.

## v1.0

General release: automatic Garmin sync, a map of each session, speed timeline, tack and gybe detection, wind and weather, hosting on Cloudflare Pages, and sign-in with an ID and password.

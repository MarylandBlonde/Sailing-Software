-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again. Needs supabase/session_types.sql to have been run first.
--
-- Regatta results. The sync reads them from the regatta's TechScore link
-- (sailing/techscore.py). race_times is yours: where a race is in your track,
-- when you set it in the app. The sync never writes race_times.

alter table public.regattas add column if not exists results jsonb;
alter table public.regattas add column if not exists results_checked_at timestamptz;
alter table public.regattas add column if not exists race_times jsonb;  -- {"3B": {"id": <garmin_id>, "from": s, "to": s}}, null = not yours

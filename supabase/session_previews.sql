-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again.
--
-- A small preview of each session (about 5 KB): a simplified course line,
-- the centre, start point, wind, air temperature and place name. The sync
-- fills it in, and the dashboard draws its tiles and pins from it instead
-- of downloading every full track. After running this, press the sync's
-- "recalc" button once to fill it in for the sessions you already have.
alter table public.sails add column if not exists preview jsonb;

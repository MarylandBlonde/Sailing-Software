-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again. Needs supabase/sail_edits.sql to have been run first.
--
-- A session's max speed with your cuts left out, for its tile. The app saves
-- it when you cut; the next sync fills it in for sessions cut before.

alter table public.sail_edits add column if not exists max_speed_kn real;

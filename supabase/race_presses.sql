-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again. Needs supabase/sail_edits.sql to have been run first.
--
-- Lap button presses you corrected in the app ("Fix races"): seconds from the
-- start of the session, [start, finish, start, finish, ...]. Empty (null)
-- means use the watch's own presses. The sync never writes this.

alter table public.sail_edits add column if not exists laps jsonb;

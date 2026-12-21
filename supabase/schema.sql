-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again; it only creates what is missing.

-- One row per sail, with its summary. The full track lives in Storage.
create table if not exists public.sails (
  garmin_id     bigint primary key,
  name          text,
  start_time    timestamptz,
  duration_s    real,
  distance_m    real,
  avg_speed_kn  real,
  max_speed_kn  real,
  south         double precision,
  west          double precision,
  north         double precision,
  east          double precision,
  fit_path      text,   -- original file, in the "fit-files" bucket
  track_path    text,   -- packed track (<id>.trk, see sailing/trackfile.py; older ones <id>.json), in the "tracks" bucket
  synced_at     timestamptz not null default now()
);

-- Lock the table down: only the sync job (secret key) can read or write for now.
-- The phone app will get its own read access in step 3.
alter table public.sails enable row level security;
grant all on table public.sails to service_role;

-- Private storage buckets.
insert into storage.buckets (id, name, public)
values ('fit-files', 'fit-files', false),
       ('tracks', 'tracks', false),
       ('private', 'private', false)   -- holds the saved Garmin login session
on conflict (id) do nothing;

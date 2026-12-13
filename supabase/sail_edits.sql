-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
--
-- Your own fixes to sessions, made in the app: removing a session that isn't one
-- (e.g. a run), and cutting stretches out of a recording (e.g. the car ride
-- home). The sync job never writes this table, so the fixes last.
--
-- Every signed-in account can read it. Only "edit" logins can change it: the
-- ones whose address ends in .admin@mdsails.pages.dev.
--
-- One ID, two passwords. In Authentication -> Users:
--   andrey@mdsails.pages.dev        view password  -> can look, can't change
--   andrey.admin@mdsails.pages.dev  edit password  -> can also remove and cut
-- In the app you always type the ID "Andrey"; the password picks which one.

create table if not exists public.sail_edits (
  garmin_id     bigint primary key,
  removed       boolean not null default false,
  cuts          jsonb not null default '[]'::jsonb,  -- [[from_s, to_s], ...] seconds from the start
  duration_s    real,     -- the session's numbers after the cuts
  distance_m    real,
  avg_speed_kn  real,
  updated_at    timestamptz not null default now()
);

alter table public.sail_edits enable row level security;
grant select, insert, update on table public.sail_edits to authenticated;
grant all on table public.sail_edits to service_role;

drop policy if exists "signed-in users read sail edits" on public.sail_edits;
create policy "signed-in users read sail edits"
  on public.sail_edits for select
  to authenticated
  using (true);

drop policy if exists "signed-in users add sail edits" on public.sail_edits;
drop policy if exists "owner adds sail edits" on public.sail_edits;
drop policy if exists "edit logins add sail edits" on public.sail_edits;
create policy "edit logins add sail edits"
  on public.sail_edits for insert
  to authenticated
  with check (coalesce(auth.jwt() ->> 'email', '') like '%.admin@mdsails.pages.dev');

drop policy if exists "signed-in users change sail edits" on public.sail_edits;
drop policy if exists "owner changes sail edits" on public.sail_edits;
drop policy if exists "edit logins change sail edits" on public.sail_edits;
create policy "edit logins change sail edits"
  on public.sail_edits for update
  to authenticated
  using (coalesce(auth.jwt() ->> 'email', '') like '%.admin@mdsails.pages.dev')
  with check (coalesce(auth.jwt() ->> 'email', '') like '%.admin@mdsails.pages.dev');

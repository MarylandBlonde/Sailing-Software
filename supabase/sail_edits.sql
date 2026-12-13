-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
--
-- Your own fixes to sails, made in the app: removing a sail that isn't one
-- (e.g. a run), and cutting stretches out of a recording (e.g. the car ride
-- home). The sync job never writes this table, so the fixes last.
--
-- Every signed-in account can read it (so guests see the same cleaned-up
-- sails). Only real email accounts can change it: guest accounts that sign in
-- with an ID (<id>@mdsails.pages.dev) can only look.

create table if not exists public.sail_edits (
  garmin_id     bigint primary key,
  removed       boolean not null default false,
  cuts          jsonb not null default '[]'::jsonb,  -- [[from_s, to_s], ...] seconds from the start
  duration_s    real,     -- the sail's numbers after the cuts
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

drop policy if exists "owner adds sail edits" on public.sail_edits;
create policy "owner adds sail edits"
  on public.sail_edits for insert
  to authenticated
  with check (coalesce(auth.jwt() ->> 'email', '') not like '%@mdsails.pages.dev');

drop policy if exists "owner changes sail edits" on public.sail_edits;
create policy "owner changes sail edits"
  on public.sail_edits for update
  to authenticated
  using (coalesce(auth.jwt() ->> 'email', '') not like '%@mdsails.pages.dev')
  with check (coalesce(auth.jwt() ->> 'email', '') not like '%@mdsails.pages.dev');

-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again. Needs supabase/sail_edits.sql to have been run first.
--
-- Practice or regatta, for each session. A new session starts with no type and
-- waits in the dashboard's "Pending" box until you pick one in the app.
--
-- A regatta is its own row (name and an optional TechScore link). Every
-- session of that regatta points to it, so a two-day regatta keeps all its
-- sessions together. Its days come from the sessions in it.
--
-- Like sail_edits: every signed-in account can read, only "edit" logins
-- (.admin@mdsails.pages.dev) can change. The sync never writes either table.

create table if not exists public.regattas (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  techscore_url  text,      -- e.g. https://scores.collegesailing.org/f26/<regatta>/
  created_at     timestamptz not null default now()
);

alter table public.sail_edits
  add column if not exists kind text check (kind in ('practice', 'regatta'));
alter table public.sail_edits
  add column if not exists regatta_id uuid references public.regattas (id) on delete set null;

alter table public.regattas enable row level security;
grant select, insert, update on table public.regattas to authenticated;
grant all on table public.regattas to service_role;

drop policy if exists "signed-in users read regattas" on public.regattas;
create policy "signed-in users read regattas"
  on public.regattas for select
  to authenticated
  using (true);

drop policy if exists "edit logins add regattas" on public.regattas;
create policy "edit logins add regattas"
  on public.regattas for insert
  to authenticated
  with check (coalesce(auth.jwt() ->> 'email', '') like '%.admin@mdsails.pages.dev');

drop policy if exists "edit logins change regattas" on public.regattas;
create policy "edit logins change regattas"
  on public.regattas for update
  to authenticated
  using (coalesce(auth.jwt() ->> 'email', '') like '%.admin@mdsails.pages.dev')
  with check (coalesce(auth.jwt() ->> 'email', '') like '%.admin@mdsails.pages.dev');

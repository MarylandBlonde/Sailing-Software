-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It lets a signed-in user of the app READ sails and tracks. Nobody can change
-- anything from the app; only the sync job (secret key) writes.
--
-- Only accounts you create yourself can sign in, because sign-ups are turned off
-- (Authentication -> Sign In / Providers -> "Allow new users to sign up" = off).

drop policy if exists "signed-in users read sails" on public.sails;
create policy "signed-in users read sails"
  on public.sails for select
  to authenticated
  using (true);

grant select on table public.sails to authenticated;

drop policy if exists "signed-in users read tracks" on storage.objects;
create policy "signed-in users read tracks"
  on storage.objects for select
  to authenticated
  using (bucket_id in ('tracks', 'fit-files'));

-- Signing in with an ID instead of an email:
-- The app turns an ID like "guest" into the address "guest@mdsails.pages.dev".
-- To add someone, go to Authentication -> Users -> Add user -> Create new user,
-- type <their ID>@mdsails.pages.dev as the email, pick a password, and tick
-- "Auto Confirm User". They then sign in with just the ID and that password.
-- Every signed-in account can view all sails (read-only), per the policies above.

-- Fix: infinite recursion between families <-> family_contributors RLS policies.
-- Run this once in the Supabase SQL Editor, AFTER migration_invite_v2.sql.
--
-- The bug: the "contributors can view their family" policy on `families`
-- queries `family_contributors`, and the "owners can ... their contributors"
-- policies on `family_contributors` query `families`. Postgres re-evaluates
-- each table's policies every time the other is queried, looping forever.
--
-- The fix: move each cross-table check into a small SECURITY DEFINER
-- function. Those bypass RLS for their own internal query (since they run
-- as the table owner), which breaks the loop.

create or replace function is_owner_of_family(fid uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists(select 1 from families where id = fid and owner_id = auth.uid());
$$;

create or replace function contributor_family_ids()
returns setof uuid
language sql
security definer
set search_path = public
stable
as $$
  select family_id from family_contributors where email = auth.email();
$$;

create or replace function contributor_member_ids()
returns setof uuid
language sql
security definer
set search_path = public
stable
as $$
  select member_id from family_contributors where email = auth.email();
$$;

grant execute on function is_owner_of_family(uuid) to authenticated;
grant execute on function contributor_family_ids() to authenticated;
grant execute on function contributor_member_ids() to authenticated;

-- families ------------------------------------------------------------------
alter policy "contributors can view their family" on families
  using (id in (select contributor_family_ids()));

-- family_contributors ---------------------------------------------------------
alter policy "owners can view their contributors" on family_contributors
  using (is_owner_of_family(family_id));

alter policy "owners can manage their contributors" on family_contributors
  with check (is_owner_of_family(family_id));

alter policy "owners can update their contributors" on family_contributors
  using (is_owner_of_family(family_id));

alter policy "owners can remove their contributors" on family_contributors
  using (is_owner_of_family(family_id));

-- access_requests -------------------------------------------------------------
alter policy "owners can view their access requests" on access_requests
  using (is_owner_of_family(family_id));

alter policy "owners can update their access requests" on access_requests
  using (is_owner_of_family(family_id));

-- members ---------------------------------------------------------------------
alter policy "contributors can view their own member row" on members
  using (id in (select contributor_member_ids()));

alter policy "contributors can update their own member row" on members
  using (id in (select contributor_member_ids()));

-- photos ------------------------------------------------------------------------
alter policy "contributors can view their own photos" on photos
  using (member_id in (select contributor_member_ids()));

alter policy "contributors can add their own photos" on photos
  with check (member_id in (select contributor_member_ids()));

alter policy "contributors can update their own photos" on photos
  using (member_id in (select contributor_member_ids()));

alter policy "contributors can delete their own photos" on photos
  using (member_id in (select contributor_member_ids()));

-- storage.objects ("photos" bucket) ---------------------------------------------
alter policy "contributors can upload their own photo" on storage.objects
  with check (
    bucket_id = 'photos'
    and (storage.foldername(name))[2] in (select cid::text from contributor_member_ids() as cid)
  );

alter policy "contributors can view their own photo" on storage.objects
  using (
    bucket_id = 'photos'
    and (storage.foldername(name))[2] in (select cid::text from contributor_member_ids() as cid)
  );

alter policy "contributors can delete their own photo" on storage.objects
  using (
    bucket_id = 'photos'
    and (storage.foldername(name))[2] in (select cid::text from contributor_member_ids() as cid)
  );

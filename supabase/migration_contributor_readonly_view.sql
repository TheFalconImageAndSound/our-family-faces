-- Our Family Faces — let approved contributors view the whole family, read-only
-- Run this once in the Supabase SQL Editor.
--
-- Contributors currently can only SELECT their own member/photo row (from
-- migration_invite_v2.sql), so they can manage their own entry but can't see
-- anyone else's. This adds READ-ONLY visibility into the rest of the family
-- circle, for a "see what Mom sees" preview. It does NOT add any new
-- update/insert/delete access -- those stay scoped to the contributor's own
-- row via the existing policies, so contributors still can't edit anyone
-- (including Mom's own entry).
--
-- Postgres OR's multiple permissive policies for the same command together,
-- so these are purely additive alongside the existing narrower SELECT
-- policies -- nothing needs to be removed.

create policy "contributors can view their whole family's members"
  on members for select
  using (family_id in (select contributor_family_ids()));

create policy "contributors can view their whole family's photos"
  on photos for select
  using (family_id in (select contributor_family_ids()));

create policy "contributors can view their whole family's photos in storage"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'photos'
    and (storage.foldername(name))[1] in (select cid::text from contributor_family_ids() as cid)
  );

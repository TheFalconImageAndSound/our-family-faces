-- Our Family Faces — invite v2 (request access -> admin approval -> contributor sign-in)
-- Run this once in the Supabase SQL Editor (Project -> SQL Editor -> New query).
-- It only ADDS columns/tables/policies; it does not touch or replace any existing
-- policies on families/members/photos, so current owner access is untouched.
--
-- Note: cross-table RLS checks (e.g. "is this email an approved contributor of
-- this family") are routed through SECURITY DEFINER helper functions rather
-- than raw subqueries. Two tables whose policies directly subquery each other
-- (families <-> family_contributors) causes Postgres to recurse forever
-- evaluating one policy while evaluating the other -- the helper functions
-- bypass RLS for their own internal lookup, which breaks that cycle.

-- 1. Real, rotatable invite code on families -------------------------------
alter table families add column if not exists invite_code text unique;

update families
set invite_code = upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10))
where invite_code is null;

alter table families alter column invite_code set not null;

-- 2. Access requests (phase 1: someone asks to join) -----------------------
create table if not exists access_requests (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references families(id) on delete cascade,
  email text not null,
  name text not null,
  relation text default '',
  status text not null default 'pending', -- pending | approved | denied
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

alter table access_requests enable row level security;

-- 3. Approved contributors (phase 2: admin approved this email) ------------
create table if not exists family_contributors (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references families(id) on delete cascade,
  email text not null,
  member_id uuid references members(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (family_id, email)
);

alter table family_contributors enable row level security;

-- 4. Helper functions -- see note at top of file for why these exist ------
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

-- 5. access_requests policies -----------------------------------------------
create policy "owners can view their access requests"
  on access_requests for select
  using (is_owner_of_family(family_id));

create policy "owners can update their access requests"
  on access_requests for update
  using (is_owner_of_family(family_id));

-- no direct insert policy: requests are created only via request_access() below,
-- which runs as SECURITY DEFINER and validates the invite code itself.

-- 6. family_contributors policies -------------------------------------------
create policy "owners can view their contributors"
  on family_contributors for select
  using (is_owner_of_family(family_id));

create policy "owners can manage their contributors"
  on family_contributors for insert
  with check (is_owner_of_family(family_id));

create policy "owners can update their contributors"
  on family_contributors for update
  using (is_owner_of_family(family_id));

create policy "owners can remove their contributors"
  on family_contributors for delete
  using (is_owner_of_family(family_id));

create policy "contributors can see their own grant"
  on family_contributors for select
  using (email = auth.email());

-- 7. Let approved contributors read/write only their own family + their own
--    member row and photos. Additive policies -- existing owner policies
--    on these tables are untouched.
create policy "contributors can view their family"
  on families for select
  using (id in (select contributor_family_ids()));

create policy "contributors can view their own member row"
  on members for select
  using (id in (select contributor_member_ids()));

create policy "contributors can update their own member row"
  on members for update
  using (id in (select contributor_member_ids()));

create policy "contributors can view their own photos"
  on photos for select
  using (member_id in (select contributor_member_ids()));

create policy "contributors can add their own photos"
  on photos for insert
  with check (member_id in (select contributor_member_ids()));

create policy "contributors can update their own photos"
  on photos for update
  using (member_id in (select contributor_member_ids()));

create policy "contributors can delete their own photos"
  on photos for delete
  using (member_id in (select contributor_member_ids()));

-- 8. Storage: contributors may only touch objects under their own
--    "<family_id>/<member_id>/..." path (matches the path scheme cloud.js
--    already uses). Check your "photos" bucket's existing policies match
--    this folder convention -- adjust bucket_id below if yours differs.
create policy "contributors can upload their own photo"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'photos'
    and (storage.foldername(name))[2] in (select cid::text from contributor_member_ids() as cid)
  );

create policy "contributors can view their own photo"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'photos'
    and (storage.foldername(name))[2] in (select cid::text from contributor_member_ids() as cid)
  );

create policy "contributors can delete their own photo"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'photos'
    and (storage.foldername(name))[2] in (select cid::text from contributor_member_ids() as cid)
  );

-- 9. Public, narrow entry points for the unauthenticated invite page --------
-- Returns just enough to render "Request to join X's circle" -- never
-- exposes owner_id or any member data.
create or replace function get_invite_family_name(p_invite_code text)
returns text
language sql
security definer
set search_path = public
stable
as $$
  select subject_name from families where invite_code = p_invite_code;
$$;

grant execute on function get_invite_family_name(text) to anon;

-- Creates a pending access_requests row. Nothing becomes visible/writable
-- until the admin approves it from the app.
create or replace function request_access(p_invite_code text, p_email text, p_name text, p_relation text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_family_id uuid;
  v_id uuid;
begin
  select id into v_family_id from families where invite_code = p_invite_code;
  if v_family_id is null then
    raise exception 'invalid invite code';
  end if;
  if p_email is null or p_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid email';
  end if;
  if p_name is null or length(trim(p_name)) = 0 or length(p_name) > 60 then
    raise exception 'invalid name';
  end if;

  insert into access_requests (family_id, email, name, relation)
  values (v_family_id, lower(trim(p_email)), trim(p_name), coalesce(p_relation, ''))
  returning id into v_id;

  return v_id;
end;
$$;

grant execute on function request_access(text, text, text, text) to anon;

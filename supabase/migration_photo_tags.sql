-- Our Family Faces — tag other people who appear in a photo
-- Run this once in the Supabase SQL Editor. Purely additive: one new
-- array column, no policy changes needed (existing photo policies
-- already cover the whole row regardless of columns).

alter table photos add column if not exists tagged_member_ids uuid[] not null default '{}';

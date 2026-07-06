-- Our Family Faces — per-photo note
-- Run this once in the Supabase SQL Editor. Purely additive: one new
-- nullable-with-default column, no policy changes needed (existing RLS
-- policies on `photos` apply to the whole row regardless of columns).

alter table photos add column if not exists note text default '';

-- Our Family Faces — track each photo's natural size
-- Run this once in the Supabase SQL Editor. Purely additive: two new
-- nullable columns, no policy changes needed (existing photo policies
-- already cover the whole row regardless of columns).
--
-- Needed to correctly compute how far a photo can be panned at a given
-- zoom level -- object-fit:cover leaves zero pannable slack in one axis
-- for many photos, and only the actual image aspect ratio (vs. the fixed
-- 3:4 frame) tells us which axis and by how much.

alter table photos add column if not exists img_w integer;
alter table photos add column if not exists img_h integer;

-- 0002_meet_published.sql
-- DiveTen R1: a meet stays off the results pages until the owner publishes it in /admin.
ALTER TABLE meet ADD COLUMN published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1));

-- 0007_admin_edits.sql
-- DiveTen M6: data fixes made in /admin.
--
-- meet.edited is 1 once the owner edits a meet in /admin. A re-read of its booklet with new results
-- then keeps the meet's name, venue and dates and still replaces its results (worker/store.ts). Ingest
-- never writes city or level.
--
-- diver_merge_undo keeps what a diver merge in /admin removes, written in the merge's own batch, so the
-- merge can be undone: the discarded diver's row, the kept diver's sex and hidden flag before the merge,
-- the discarded diver's alias ids, and the earlier merges that pointed at the discarded diver
-- (redirected_ids). Undoing a merge deletes its row. Merges made before this migration have no row.
--
-- One ADD COLUMN and one CREATE TABLE: no table is rebuilt, so the migration writes a few D1 rows.

ALTER TABLE meet ADD COLUMN edited INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1));

CREATE TABLE diver_merge_undo (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id TEXT NOT NULL,
  resolution_key TEXT NOT NULL,
  merged_at TEXT NOT NULL,
  kept_id TEXT NOT NULL,
  discarded_id TEXT NOT NULL,
  discarded_name TEXT NOT NULL,
  discarded_sex TEXT NOT NULL CHECK (discarded_sex IN ('F', 'M', 'X')),
  discarded_hidden INTEGER NOT NULL CHECK (discarded_hidden IN (0, 1)),
  kept_sex TEXT NOT NULL CHECK (kept_sex IN ('F', 'M', 'X')),
  kept_hidden INTEGER NOT NULL CHECK (kept_hidden IN (0, 1)),
  alias_ids TEXT NOT NULL CHECK (json_valid(alias_ids)),
  redirected_ids TEXT NOT NULL CHECK (json_valid(redirected_ids))
);

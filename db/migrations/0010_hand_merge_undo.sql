-- 0010_hand_merge_undo.sql
-- DiveTen: merge any two divers by hand from the Divers page in /admin.
--
-- diver_merge_undo.candidate_id becomes nullable: NULL is a merge picked by hand on the Divers page,
-- which has no merge candidate behind it.
--
-- SQLite cannot drop a NOT NULL in place, so the table is rebuilt as in 0004: rename, create, copy
-- every row with its id, drop. No table points at diver_merge_undo and it has no foreign keys. The
-- copy writes one row per stored merge.
--
-- A Worker still running the previous code between the deploy's migration step and its deploy step
-- keeps writing a candidate id, which the new table accepts. A code revert needs no down migration.

ALTER TABLE diver_merge_undo RENAME TO diver_merge_undo_v9;

CREATE TABLE diver_merge_undo (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id TEXT,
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

INSERT INTO diver_merge_undo (id, candidate_id, resolution_key, merged_at, kept_id, discarded_id,
  discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
SELECT id, candidate_id, resolution_key, merged_at, kept_id, discarded_id,
  discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids
FROM diver_merge_undo_v9;

DROP TABLE diver_merge_undo_v9;

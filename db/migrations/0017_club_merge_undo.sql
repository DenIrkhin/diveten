-- 0017_club_merge_undo.sql
-- DiveTen: a club merge in /admin can be undone.
--
-- club_merge_undo keeps one row per club merge, written first in the merge's own batch, before
-- anything moves: when (merged_at), who (merged_by, the Access email), the source club's row
-- (from_club_id, from_code, from_name), the target club as it was (to_club_id, to_code, to_name),
-- and the rows the merge re-points: the club_alias keys (alias_keys, a JSON list of
-- club_alias.normalized) and the entry ids (entry_ids, a JSON list). Undoing a merge deletes its
-- row. Merges made before this migration have no row.
--
-- One CREATE TABLE: no existing row is written, and a Worker still running the previous code
-- ignores the table. A code revert needs no down migration.

CREATE TABLE club_merge_undo (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merged_at TEXT NOT NULL,
  merged_by TEXT NOT NULL,
  from_club_id TEXT NOT NULL,
  from_code TEXT NOT NULL,
  from_name TEXT NOT NULL,
  to_club_id TEXT NOT NULL,
  to_code TEXT NOT NULL,
  to_name TEXT NOT NULL,
  alias_keys TEXT NOT NULL CHECK (json_valid(alias_keys)),
  entry_ids TEXT NOT NULL CHECK (json_valid(entry_ids))
);

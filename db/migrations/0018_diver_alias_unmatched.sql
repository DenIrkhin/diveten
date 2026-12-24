-- 0018_diver_alias_unmatched.sql
-- DiveTen: the ingest remembers which names it has not matched yet.
--
-- diver_alias.unmatched is 1 from the booklet that first prints a name until an ingest pass has
-- matched it against the stored athletes. A pass that stops early (the daily write limit, a
-- failure) leaves it 1, and emptying the result tables for a reload does not set it again.
--
-- Every stored row takes the default 0: no existing row is written, and a Worker still running the
-- previous code ignores the column. A code revert needs no down migration.

ALTER TABLE diver_alias ADD COLUMN unmatched INTEGER NOT NULL DEFAULT 0 CHECK (unmatched IN (0, 1));
CREATE INDEX idx_diver_alias_unmatched ON diver_alias(id) WHERE unmatched = 1;

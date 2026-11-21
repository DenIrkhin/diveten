-- 0011_results_version.sql
-- A second counter in data_version: the writes that can change the admin Meets list's result
-- checks (results, divers' names, club ids, merge candidates). Each such write adds 1 to it in the
-- same D1 batch, and the stored checks in R2 (derived/admin-meet-checks.json) are rebuilt when it
-- moves. Additive only: a Worker still running the previous code ignores the column.
ALTER TABLE data_version ADD COLUMN results_version INTEGER NOT NULL DEFAULT 0;

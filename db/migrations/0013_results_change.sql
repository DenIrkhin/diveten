-- 0013_results_change.sql
-- The change log of results writes: one row for each write that adds 1 to
-- data_version.results_version, in the same D1 batch, with the version it reached and the ids it
-- touched (JSON lists `meets`, `divers`, `clubs`, `candidates`). The admin Meets list recomputes
-- only the meets those ids reach, then deletes the rows its stored copy includes.
-- Additive only: a Worker still running the previous code ignores the table.
CREATE TABLE results_change (version INTEGER PRIMARY KEY, touched TEXT NOT NULL);

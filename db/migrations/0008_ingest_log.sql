-- 0008_ingest_log.sql
-- DiveTen M6: the Worker's own record of the ingest requests it serves, read by /admin/status.
--
-- ingest_log gets one row per ingest request that passed the token check (worker/ingest.ts): when,
-- which route (kind), the HTTP status, the outcome the reply named (inserted, reread, linked,
-- skipped, replaced, unchanged, stored, exists), the D1 rows the reply reported, and the booklet
-- SHA-256 or calendar season (ref). The ingest CLI marks its second state read of a pass with the
-- x-diveten-ingest-step header, logged as outcome reconcile, so the status page counts a pass at
-- each other state read. Each write also deletes rows older than 15 days, except the start row.
-- The status page groups rows by UTC day: a day with no row means the nightly never reached the
-- Worker. The log's own writes are not counted in rows_written.
--
-- The start row marks when logging began, so the days before it read "not recorded yet".
--
-- One CREATE TABLE, one CREATE INDEX and one INSERT: no table is rebuilt.

CREATE TABLE ingest_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN ('start', 'state', 'raw_get', 'raw_put', 'booklet', 'candidates', 'calendar', 'other')
  ),
  status INTEGER NOT NULL,
  outcome TEXT,
  rows_written INTEGER NOT NULL DEFAULT 0,
  ref TEXT
);

CREATE INDEX idx_ingest_log_at ON ingest_log (at);

INSERT INTO ingest_log (at, kind, status) VALUES (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'start', 0);

-- Daily ingest write budget: a UTC-date-keyed row counter the Worker checks before every ingest write.

CREATE TABLE ingest_write_budget (
  utc_date TEXT PRIMARY KEY,
  rows_written INTEGER NOT NULL
);

-- Always empty: the re-read batch inserts into it only when its planned rows exceed the ceiling,
-- and the CHECK then aborts the whole batch.
CREATE TABLE ingest_row_ceiling_guard (
  over INTEGER NOT NULL,
  CONSTRAINT ingest_request_row_ceiling CHECK (over = 0)
);

INSERT INTO ingest_write_budget (utc_date, rows_written)
SELECT strftime('%Y-%m-%d', 'now'), COALESCE(SUM(rows_written), 0)
FROM ingest_log
WHERE substr(at, 1, 10) = strftime('%Y-%m-%d', 'now')
  AND kind IN ('booklet', 'calendar', 'candidates')
  AND status BETWEEN 200 AND 299
HAVING COALESCE(SUM(rows_written), 0) > 0;

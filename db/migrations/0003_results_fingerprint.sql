-- 0003_results_fingerprint.sql
-- DiveTen R2: one meet per set of results, and every source file kept.
--
-- meet.results_fingerprint is the SHA-256 of the parsed results (see src/ingest/booklet.ts). It is
-- NULL until a real parse supplies it; it cannot be rebuilt from SQL.
-- meet_source lists every file that printed a meet's results, including a file whose own meet was
-- merged into another. meet.source_file_id stays the file whose result rows are displayed.

PRAGMA foreign_keys = ON;

ALTER TABLE meet ADD COLUMN results_fingerprint TEXT
  CHECK (
    results_fingerprint IS NULL
    OR (length(results_fingerprint) = 64 AND results_fingerprint NOT GLOB '*[^0-9a-f]*')
  );

CREATE UNIQUE INDEX idx_meet_results_fingerprint
  ON meet(results_fingerprint) WHERE results_fingerprint IS NOT NULL;

CREATE TABLE meet_source (
  meet_id TEXT NOT NULL REFERENCES meet(id) ON DELETE RESTRICT,
  source_file_id TEXT NOT NULL UNIQUE REFERENCES source_file(id) ON DELETE RESTRICT,
  PRIMARY KEY (meet_id, source_file_id)
);

INSERT INTO meet_source (meet_id, source_file_id)
SELECT id, source_file_id FROM meet;

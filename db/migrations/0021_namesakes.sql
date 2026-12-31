-- 0021_namesakes.sql
-- Two children can share a name in one province: a name no longer identifies a diver, so
-- diver_alias loses its unique (normalized, province). Which diver a printed name is, is decided
-- when its booklet is read (src/match/identity.ts).
--
-- SQLite cannot drop a UNIQUE constraint in place, so diver_alias and the two tables that point at it
-- are rebuilt, as in 0020. Stored rows keep their ids; none is split or joined.

PRAGMA defer_foreign_keys = ON;

ALTER TABLE diver_alias RENAME TO diver_alias_v2;
ALTER TABLE entry_diver RENAME TO entry_diver_v20;
ALTER TABLE merge_candidate RENAME TO merge_candidate_v20;

CREATE TABLE diver_alias (
  id TEXT PRIMARY KEY,
  diver_id TEXT NOT NULL REFERENCES diver(id) ON DELETE RESTRICT,
  raw_name TEXT NOT NULL,
  normalized TEXT NOT NULL,
  unmatched INTEGER NOT NULL DEFAULT 0 CHECK (unmatched IN (0, 1)),
  province TEXT NOT NULL DEFAULT 'QC'
    CHECK (province IN ('QC', 'ON', 'BC', 'AB', 'SK', 'MB', 'NL'))
);

CREATE TABLE entry_diver (
  entry_id TEXT NOT NULL REFERENCES entry(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK (position >= 0),
  diver_id TEXT NOT NULL REFERENCES diver(id) ON DELETE RESTRICT,
  alias_id TEXT NOT NULL REFERENCES diver_alias(id) ON DELETE RESTRICT,
  raw_name TEXT NOT NULL,
  PRIMARY KEY (entry_id, position),
  UNIQUE (entry_id, diver_id)
);

CREATE TABLE merge_candidate (
  id TEXT PRIMARY KEY,
  alias_a TEXT NOT NULL REFERENCES diver_alias(id) ON DELETE RESTRICT,
  alias_b TEXT NOT NULL REFERENCES diver_alias(id) ON DELETE RESTRICT,
  score REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'merged', 'rejected')),
  resolution_key TEXT,
  CHECK (alias_a < alias_b),
  UNIQUE (alias_a, alias_b)
);

INSERT INTO diver_alias (id, diver_id, raw_name, normalized, unmatched, province)
SELECT id, diver_id, raw_name, normalized, unmatched, province FROM diver_alias_v2;

INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name)
SELECT entry_id, position, diver_id, alias_id, raw_name FROM entry_diver_v20;

INSERT INTO merge_candidate (id, alias_a, alias_b, score, status, resolution_key)
SELECT id, alias_a, alias_b, score, status, resolution_key FROM merge_candidate_v20;

DROP TABLE entry_diver_v20;
DROP TABLE merge_candidate_v20;
DROP TABLE diver_alias_v2;

CREATE INDEX idx_diver_alias_name ON diver_alias(normalized, province);
CREATE INDEX idx_diver_alias_diver_id ON diver_alias(diver_id);
CREATE INDEX idx_diver_alias_unmatched ON diver_alias(id) WHERE unmatched = 1;
CREATE INDEX idx_entry_diver_diver_id ON entry_diver(diver_id);
CREATE INDEX idx_entry_diver_alias_id ON entry_diver(alias_id);
CREATE INDEX idx_merge_candidate_alias_a ON merge_candidate(alias_a);
CREATE INDEX idx_merge_candidate_alias_b ON merge_candidate(alias_b);
CREATE INDEX idx_merge_candidate_status ON merge_candidate(status);

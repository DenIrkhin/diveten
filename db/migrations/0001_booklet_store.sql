-- 0001_booklet_store.sql
-- DiveTen M2: booklet store, provenance, clubs, divers, entries, dives, and candidates.

PRAGMA foreign_keys = ON;

CREATE TABLE source_file (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  fetched_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('iss_booklet', 'rezman_html', 'iss_live')),
  parser_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ingested')),
  raw_key TEXT NOT NULL,
  problems TEXT NOT NULL
);

CREATE TABLE meet (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  city TEXT,
  venue TEXT,
  start_date TEXT,
  end_date TEXT,
  level TEXT,
  source_file_id TEXT NOT NULL UNIQUE REFERENCES source_file(id) ON DELETE RESTRICT
);

CREATE TABLE event (
  id TEXT PRIMARY KEY,
  meet_id TEXT NOT NULL REFERENCES meet(id) ON DELETE RESTRICT,
  source_ordinal INTEGER NOT NULL,
  source_line INTEGER NOT NULL,
  title TEXT NOT NULL,
  sex TEXT CHECK (sex IS NULL OR sex IN ('F', 'M', 'X')),
  age_group TEXT NOT NULL,
  apparatus TEXT CHECK (apparatus IS NULL OR apparatus IN ('1m', '3m', 'platform', 'synchro_3m', 'synchro_10m', 'team')),
  round TEXT CHECK (round IS NULL OR round IN ('prelim', 'semi', 'final')),
  judges INTEGER,
  UNIQUE (meet_id, source_ordinal)
);

CREATE INDEX idx_event_meet_id ON event(meet_id);

CREATE TABLE club (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL
);

CREATE TABLE club_alias (
  club_id TEXT NOT NULL REFERENCES club(id) ON DELETE RESTRICT,
  raw_code TEXT NOT NULL,
  normalized TEXT NOT NULL UNIQUE,
  PRIMARY KEY (club_id, raw_code)
);

CREATE INDEX idx_club_alias_club_id ON club_alias(club_id);

CREATE TABLE diver (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  sex TEXT NOT NULL CHECK (sex IN ('F', 'M', 'X')),
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1))
);

CREATE TABLE diver_alias (
  id TEXT PRIMARY KEY,
  diver_id TEXT NOT NULL REFERENCES diver(id) ON DELETE RESTRICT,
  raw_name TEXT NOT NULL,
  normalized TEXT NOT NULL UNIQUE
);

CREATE INDEX idx_diver_alias_diver_id ON diver_alias(diver_id);

CREATE TABLE entry (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES event(id) ON DELETE RESTRICT,
  source_ordinal INTEGER NOT NULL,
  source_line INTEGER NOT NULL,
  group_name TEXT NOT NULL,
  club_id TEXT REFERENCES club(id) ON DELETE RESTRICT,
  raw_club TEXT,
  rank INTEGER,
  carried_total REAL,
  total REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ranked', 'exhibition')),
  UNIQUE (event_id, source_ordinal)
);

CREATE INDEX idx_entry_event_id ON entry(event_id);
CREATE INDEX idx_entry_club_id ON entry(club_id);

CREATE TABLE entry_diver (
  entry_id TEXT NOT NULL REFERENCES entry(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK (position IN (0, 1)),
  diver_id TEXT NOT NULL REFERENCES diver(id) ON DELETE RESTRICT,
  alias_id TEXT NOT NULL REFERENCES diver_alias(id) ON DELETE RESTRICT,
  raw_name TEXT NOT NULL,
  PRIMARY KEY (entry_id, position),
  UNIQUE (entry_id, diver_id)
);

CREATE INDEX idx_entry_diver_diver_id ON entry_diver(diver_id);
CREATE INDEX idx_entry_diver_alias_id ON entry_diver(alias_id);

CREATE TABLE dive (
  entry_id TEXT NOT NULL REFERENCES entry(id) ON DELETE RESTRICT,
  round_no INTEGER NOT NULL,
  code TEXT NOT NULL,
  height TEXT,
  dd REAL NOT NULL,
  scores TEXT NOT NULL,
  penalty REAL,
  points REAL NOT NULL,
  running_total REAL NOT NULL,
  rank_after INTEGER,
  performed INTEGER NOT NULL CHECK (performed IN (0, 1)),
  check_status TEXT NOT NULL CHECK (check_status IN ('ok', 'failed', 'skipped')),
  PRIMARY KEY (entry_id, round_no)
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

CREATE INDEX idx_merge_candidate_alias_a ON merge_candidate(alias_a);
CREATE INDEX idx_merge_candidate_alias_b ON merge_candidate(alias_b);
CREATE INDEX idx_merge_candidate_status ON merge_candidate(status);

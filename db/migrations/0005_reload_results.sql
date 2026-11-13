-- 0005_reload_results.sql
-- DiveTen R3/R4: high diving, the rip contest and the repechage round.
--
-- event.apparatus and event.round lose their CHECK value lists. The Worker validates both against
-- its own lists (worker/ingest.ts VALID_APPARATUS, VALID_ROUND), so a new event kind or round
-- needs no table change after this one. Every other column, constraint and index is as in 0004.
--
-- SQLite cannot change a CHECK in place. Copying the result rows into rebuilt tables, as 0004 did,
-- wrote 134,707 D1 rows on a local copy of the 26 stored booklets: more than the 100,000 rows a day
-- of Workers Free. So this migration empties the results instead (71 rows written there): it drops
-- event, entry, entry_diver and dive, child first, and creates them again, empty. Nothing outside
-- these four tables points at their rows. Meets, source files, divers, aliases, clubs, hidden flags,
-- merge decisions and publication are kept.
--
-- Every stored booklet is then rebuilt by the nightly re-read pass from the Worker's own copy of the
-- PDF. results_fingerprint is cleared so a re-read never finds its meet "already holding these
-- results" and skips writing them; parser_version 0.0.0 marks every stored file as outdated. Until its
-- booklet is re-read, a meet shows no events.

PRAGMA defer_foreign_keys = ON;

DROP TABLE dive;
DROP TABLE entry_diver;
DROP TABLE entry;
DROP TABLE event;

CREATE TABLE event (
  id TEXT PRIMARY KEY,
  meet_id TEXT NOT NULL REFERENCES meet(id) ON DELETE RESTRICT,
  source_ordinal INTEGER NOT NULL,
  source_line INTEGER NOT NULL,
  title TEXT NOT NULL,
  sex TEXT CHECK (sex IS NULL OR sex IN ('F', 'M', 'X')),
  age_group TEXT NOT NULL,
  apparatus TEXT,
  round TEXT,
  judges INTEGER,
  UNIQUE (meet_id, source_ordinal)
);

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
  status TEXT NOT NULL CHECK (status IN ('ranked', 'exhibition', 'visitor')),
  UNIQUE (event_id, source_ordinal)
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

CREATE TABLE dive (
  entry_id TEXT NOT NULL REFERENCES entry(id) ON DELETE RESTRICT,
  round_no INTEGER NOT NULL,
  code TEXT NOT NULL,
  height TEXT,
  diver_positions TEXT CHECK (diver_positions IS NULL OR json_valid(diver_positions)),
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

CREATE INDEX idx_event_meet_id ON event(meet_id);
CREATE INDEX idx_entry_event_id ON entry(event_id);
CREATE INDEX idx_entry_club_id ON entry(club_id);
CREATE INDEX idx_entry_diver_diver_id ON entry_diver(diver_id);
CREATE INDEX idx_entry_diver_alias_id ON entry_diver(alias_id);

UPDATE meet SET results_fingerprint = NULL;
UPDATE source_file SET parser_version = '0.0.0';

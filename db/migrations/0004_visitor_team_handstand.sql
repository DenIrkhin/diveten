-- 0004_visitor_team_handstand.sql
-- DiveTen JDN: visitor entries, team events and the handstand event.
--
-- entry.status gains 'visitor' (`[V]` before the rank). event.apparatus gains 'handstand'.
-- entry_diver.position is no longer limited to 0-1: a team lists its 3-4 members. dive gains
-- diver_positions, the JSON array of entry_diver positions who did a team dive (NULL when every
-- diver of the entry did it).
--
-- SQLite cannot change a CHECK in place, so event, entry, entry_diver and dive are rebuilt. D1
-- keeps foreign keys on, so the old tables are renamed first (their foreign keys follow the
-- rename), the new tables are created under the original names and filled, and the old ones are
-- dropped child first, which leaves no row pointing at a dropped table. Existing rows keep their
-- values: statuses 'ranked'/'exhibition', positions 0-1, diver_positions NULL.

PRAGMA defer_foreign_keys = ON;

ALTER TABLE event RENAME TO event_v3;
ALTER TABLE entry RENAME TO entry_v3;
ALTER TABLE entry_diver RENAME TO entry_diver_v3;
ALTER TABLE dive RENAME TO dive_v3;

CREATE TABLE event (
  id TEXT PRIMARY KEY,
  meet_id TEXT NOT NULL REFERENCES meet(id) ON DELETE RESTRICT,
  source_ordinal INTEGER NOT NULL,
  source_line INTEGER NOT NULL,
  title TEXT NOT NULL,
  sex TEXT CHECK (sex IS NULL OR sex IN ('F', 'M', 'X')),
  age_group TEXT NOT NULL,
  apparatus TEXT CHECK (apparatus IS NULL OR apparatus IN ('1m', '3m', 'platform', 'synchro_3m', 'synchro_10m', 'team', 'handstand')),
  round TEXT CHECK (round IS NULL OR round IN ('prelim', 'semi', 'final')),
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

INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round, judges)
SELECT id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round, judges
FROM event_v3;

INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status)
SELECT id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status
FROM entry_v3;

INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name)
SELECT entry_id, position, diver_id, alias_id, raw_name
FROM entry_diver_v3;

INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status)
SELECT entry_id, round_no, code, height, NULL, dd, scores, penalty, points, running_total, rank_after, performed, check_status
FROM dive_v3;

DROP TABLE dive_v3;
DROP TABLE entry_diver_v3;
DROP TABLE entry_v3;
DROP TABLE event_v3;

CREATE INDEX idx_event_meet_id ON event(meet_id);
CREATE INDEX idx_entry_event_id ON entry(event_id);
CREATE INDEX idx_entry_club_id ON entry(club_id);
CREATE INDEX idx_entry_diver_diver_id ON entry_diver(diver_id);
CREATE INDEX idx_entry_diver_alias_id ON entry_diver(alias_id);

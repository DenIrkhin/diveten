-- 0020_province.sql
-- DiveTen covers more provinces than Quebec. meet.province is where the meet is held; club.province
-- and diver.province are the club's home. Aliases become unique within one province, so same-named
-- divers or clubs of two provinces stay two records.
--
-- SQLite cannot change a UNIQUE constraint in place, so club_alias, diver_alias and the two tables
-- that point at diver_alias are rebuilt, as in 0004: the old tables are renamed first (their foreign
-- keys follow the rename), the new tables are created under the original names and filled, and the
-- old ones are dropped child first. Stored rows keep their ids; none is split or joined.
--
-- The rules below are those of src/domain/province.ts for the rows stored before this migration.

PRAGMA defer_foreign_keys = ON;

ALTER TABLE meet ADD COLUMN province TEXT NOT NULL DEFAULT 'QC'
  CHECK (province IN ('QC', 'ON', 'BC', 'AB', 'SK', 'MB', 'NL'));
ALTER TABLE club ADD COLUMN province TEXT NOT NULL DEFAULT 'QC'
  CHECK (province IN ('QC', 'ON', 'BC', 'AB', 'SK', 'MB', 'NL'));
ALTER TABLE diver ADD COLUMN province TEXT NOT NULL DEFAULT 'QC'
  CHECK (province IN ('QC', 'ON', 'BC', 'AB', 'SK', 'MB', 'NL'));
-- 1 for a meet every account could read before provinces existed: it stays in the default view,
-- whatever province a later re-read gives it (set below).
ALTER TABLE meet ADD COLUMN kept_public INTEGER NOT NULL DEFAULT 0 CHECK (kept_public IN (0, 1));

-- Meets: Plongeon Québec's files and national or international meets stay 'QC'; then the venue's
-- province suffix, then a province or pool city named in the name, venue or file address.
UPDATE meet SET province = (
  SELECT CASE
    WHEN x.url LIKE '%plongeon.qc.ca/%' OR x.url LIKE '%squarespace.com/%' THEN 'QC'
    WHEN x.title LIKE '% national %' OR x.title LIKE '% nationals %' OR x.title LIKE '% nationaux %'
      OR x.title LIKE '% canada cup %' OR x.title LIKE '% coupe canada %'
      OR x.title LIKE '% canada games %' OR x.title LIKE '% jeux du canada %'
      OR x.title LIKE '% international %' OR x.title LIKE '% invitation internationale %' THEN 'QC'
    WHEN x.place LIKE '%, qc %' OR x.place LIKE '%, quebec %' OR x.place LIKE '%, québec %' THEN 'QC'
    WHEN x.place LIKE '%, on %' OR x.place LIKE '%, ont %' OR x.place LIKE '%, ont. %'
      OR x.place LIKE '%, ontario %' THEN 'ON'
    WHEN x.place LIKE '%, bc %' OR x.place LIKE '%, b.c. %' OR x.place LIKE '%, british columbia %' THEN 'BC'
    WHEN x.place LIKE '%, ab %' OR x.place LIKE '%, alberta %' THEN 'AB'
    WHEN x.place LIKE '%, sk %' OR x.place LIKE '%, sask %' OR x.place LIKE '%, sask. %'
      OR x.place LIKE '%, saskatchewan %' THEN 'SK'
    WHEN x.place LIKE '%, mb %' OR x.place LIKE '%, manitoba %' THEN 'MB'
    WHEN x.place LIKE '%, nl %' OR x.place LIKE '%, newfoundland %' THEN 'NL'
    WHEN x.words LIKE '% ontario %' OR x.words LIKE '% etobicoke %' OR x.words LIKE '% toronto %'
      OR x.words LIKE '% scarborough %' OR x.words LIKE '% ottawa %' OR x.words LIKE '% nepean %'
      OR x.words LIKE '% windsor %' OR x.words LIKE '% london %' OR x.words LIKE '% thunder bay %'
      OR x.words LIKE '% kitchener %' OR x.words LIKE '% waterloo %'
      OR x.words LIKE '% mississauga %' OR x.words LIKE '% markham %' THEN 'ON'
    WHEN x.words LIKE '% bc %' OR x.words LIKE '% british columbia %' OR x.words LIKE '% victoria %'
      OR x.words LIKE '% surrey %' OR x.words LIKE '% vancouver %' OR x.words LIKE '% kelowna %'
      OR x.words LIKE '% kamloops %' OR x.words LIKE '% white rock %' OR x.words LIKE '% saanich %' THEN 'BC'
    WHEN x.words LIKE '% alberta %' OR x.words LIKE '% calgary %' OR x.words LIKE '% edmonton %' THEN 'AB'
    WHEN x.words LIKE '% sk %' OR x.words LIKE '% sask %' OR x.words LIKE '% saskatchewan %'
      OR x.words LIKE '% regina %' OR x.words LIKE '% saskatoon %' THEN 'SK'
    WHEN x.words LIKE '% manitoba %' OR x.words LIKE '% winnipeg %' THEN 'MB'
    WHEN x.words LIKE '% nl %' OR x.words LIKE '% newfoundland %'
      OR x.words LIKE '% st johns %' OR x.words LIKE '% st john''s %' THEN 'NL'
    ELSE 'QC'
  END
  FROM (
    -- `file` is the address after its last '/'.
    SELECT sf.url AS url,
      ' ' || replace(replace(replace(replace(replace(replace(replace(
          lower(meet.name), ',', ' '), '.', ' '), '-', ' '), '/', ' '), ':', ' '), '(', ' '), ')', ' ')
        || ' ' AS title,
      replace(replace(lower(COALESCE(meet.venue, '')), ', ', ','), ',', ' , ') || ' ' AS place,
      ' ' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(
          lower(meet.name || ' ' || COALESCE(meet.venue, '') || ' '
            || replace(sf.url, rtrim(sf.url, replace(sf.url, '/', '')), '')),
          '%20', ' '), 'st. ', 'st '), ',', ' '), '.', ' '), '-', ' '), '_', ' '), '/', ' '), ':', ' '),
          '(', ' '), ')', ' ') || ' ' AS words
    FROM source_file sf WHERE sf.id = meet.source_file_id
  ) x
);

UPDATE meet SET kept_public = 1 WHERE published = 1;

CREATE TABLE club_home (code TEXT PRIMARY KEY, province TEXT NOT NULL);
INSERT INTO club_home (code, province) VALUES
  ('AGAMI', 'QC'), ('ARO', 'QC'), ('BOIS', 'QC'), ('BOIS FRANC', 'QC'), ('BOURASSA', 'QC'),
  ('CAMO', 'QC'), ('CAPITALE', 'QC'), ('CASO', 'QC'), ('CHAUDIERE', 'QC'), ('CLUB AQUAT', 'QC'),
  ('CLUB MUSTA', 'QC'), ('CPVD', 'QC'), ('DRUMMONDVI', 'QC'), ('EAULAVAL', 'QC'), ('ENVOL', 'QC'),
  ('GAT', 'QC'), ('GATINEAU', 'QC'), ('GATINEAU Q', 'QC'), ('LANAUDIERE', 'QC'),
  ('LAURENTIDE', 'QC'), ('LAVAL', 'QC'), ('LSL', 'QC'), ('MONTREAL', 'QC'), ('MUSTANG', 'QC'),
  ('PCDC', 'QC'), ('POINTE CLA', 'QC'), ('REPENTIGNY', 'QC'), ('RICHELIEU', 'QC'),
  ('RIVE SUD', 'QC'), ('TEAM QUEBEC', 'QC'), ('TROIS', 'QC'),
  ('6IX', 'ON'), ('ETOBICOKE', 'ON'), ('FCDC', 'ON'), ('FOREST CTY', 'ON'), ('GATQUATIC', 'ON'),
  ('KWDC', 'ON'), ('NEPEAN OTT', 'ON'), ('ONDC', 'ON'), ('OPT', 'ON'), ('OPTIMAL', 'ON'),
  ('SUNSHINE D', 'ON'), ('TBDC', 'ON'), ('TDA', 'ON'), ('TEAM ONTARIO', 'ON'), ('WINDSOR', 'ON'),
  ('BDA', 'BC'), ('BOARDWORKS', 'BC'), ('DIVE VIC', 'BC'), ('DIVE VICTO', 'BC'), ('EMERALD', 'BC'),
  ('FR VALLEY', 'BC'), ('IDIVE', 'BC'), ('KELOWNA', 'BC'), ('KGTC', 'BC'), ('KGTC DIVIN', 'BC'),
  ('KSDC', 'BC'), ('NORTH SHOR', 'BC'), ('SS/WR', 'BC'), ('SSWR', 'BC'), ('SSWRD', 'BC'),
  ('TEAM BRITISH COLUMBIA', 'BC'), ('VICTORIA D', 'BC'), ('WHITE ROCK', 'BC'), ('WRD', 'BC'),
  ('CALGARY', 'AB'), ('DIVE CALGA', 'AB'), ('DIVE CALGARY', 'AB'), ('EKDC', 'AB'), ('ESPDC', 'AB'),
  ('SFEC', 'AB'), ('TEAM ALBERTA', 'AB'),
  ('REGINA', 'SK'), ('SASKATOON', 'SK'), ('TEAM SASKATCHEWAN', 'SK'),
  ('REV', 'MB'), ('REVOLUTION', 'MB'), ('TEAM MANITOBA', 'MB'),
  ('EDGE', 'NL'), ('TEAM NEWFOUNDLAND AND LAB', 'NL');

-- A listed club's home; any other club is Quebec's when it has dived at a Quebec meet, else the
-- province of the meets it dived at.
CREATE TABLE club_listed (club_id TEXT PRIMARY KEY, province TEXT NOT NULL);
INSERT OR IGNORE INTO club_listed (club_id, province)
SELECT a.club_id, h.province
FROM club_alias a
JOIN club_home h ON h.code = trim(replace(
  substr(a.normalized, 1, instr(a.normalized || ',', ',') - 1), '(CAN)', ''))
ORDER BY a.club_id, a.normalized;

UPDATE club SET province = COALESCE(
  (SELECT province FROM club_listed l WHERE l.club_id = club.id),
  (SELECT m.province FROM entry en JOIN event e ON e.id = en.event_id JOIN meet m ON m.id = e.meet_id
   WHERE en.club_id = club.id ORDER BY m.province <> 'QC', m.province LIMIT 1),
  'QC');

-- A diver: the home of the listed club of their newest result; else as for an unlisted club.
UPDATE diver SET province = COALESCE(
  (SELECT l.province FROM entry_diver ed
     JOIN entry en ON en.id = ed.entry_id
     JOIN club_listed l ON l.club_id = en.club_id
     JOIN event e ON e.id = en.event_id
     JOIN meet m ON m.id = e.meet_id
   WHERE ed.diver_id = diver.id AND instr(COALESCE(en.raw_club, ''), ',') = 0
   ORDER BY m.start_date DESC LIMIT 1),
  (SELECT m.province FROM entry_diver ed
     JOIN entry en ON en.id = ed.entry_id
     JOIN event e ON e.id = en.event_id
     JOIN meet m ON m.id = e.meet_id
   WHERE ed.diver_id = diver.id ORDER BY m.province <> 'QC', m.province LIMIT 1),
  'QC');

DROP TABLE club_listed;
DROP TABLE club_home;

ALTER TABLE club_alias RENAME TO club_alias_v1;
ALTER TABLE diver_alias RENAME TO diver_alias_v1;
ALTER TABLE entry_diver RENAME TO entry_diver_v4;
ALTER TABLE merge_candidate RENAME TO merge_candidate_v1;

CREATE TABLE club_alias (
  club_id TEXT NOT NULL REFERENCES club(id) ON DELETE RESTRICT,
  raw_code TEXT NOT NULL,
  normalized TEXT NOT NULL,
  province TEXT NOT NULL DEFAULT 'QC'
    CHECK (province IN ('QC', 'ON', 'BC', 'AB', 'SK', 'MB', 'NL')),
  PRIMARY KEY (club_id, raw_code),
  UNIQUE (normalized, province)
);

CREATE TABLE diver_alias (
  id TEXT PRIMARY KEY,
  diver_id TEXT NOT NULL REFERENCES diver(id) ON DELETE RESTRICT,
  raw_name TEXT NOT NULL,
  normalized TEXT NOT NULL,
  unmatched INTEGER NOT NULL DEFAULT 0 CHECK (unmatched IN (0, 1)),
  province TEXT NOT NULL DEFAULT 'QC'
    CHECK (province IN ('QC', 'ON', 'BC', 'AB', 'SK', 'MB', 'NL')),
  UNIQUE (normalized, province)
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

INSERT INTO club_alias (club_id, raw_code, normalized, province)
SELECT a.club_id, a.raw_code, a.normalized, c.province
FROM club_alias_v1 a JOIN club c ON c.id = a.club_id;

INSERT INTO diver_alias (id, diver_id, raw_name, normalized, unmatched, province)
SELECT a.id, a.diver_id, a.raw_name, a.normalized, a.unmatched, d.province
FROM diver_alias_v1 a JOIN diver d ON d.id = a.diver_id;

INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name)
SELECT entry_id, position, diver_id, alias_id, raw_name FROM entry_diver_v4;

INSERT INTO merge_candidate (id, alias_a, alias_b, score, status, resolution_key)
SELECT id, alias_a, alias_b, score, status, resolution_key FROM merge_candidate_v1;

DROP TABLE entry_diver_v4;
DROP TABLE merge_candidate_v1;
DROP TABLE diver_alias_v1;
DROP TABLE club_alias_v1;

-- The unique constraints start with the name, so they also serve lookups by name alone.
CREATE INDEX idx_club_alias_club_id ON club_alias(club_id);
CREATE INDEX idx_diver_alias_diver_id ON diver_alias(diver_id);
CREATE INDEX idx_diver_alias_unmatched ON diver_alias(id) WHERE unmatched = 1;
CREATE INDEX idx_entry_diver_diver_id ON entry_diver(diver_id);
CREATE INDEX idx_entry_diver_alias_id ON entry_diver(alias_id);
CREATE INDEX idx_merge_candidate_alias_a ON merge_candidate(alias_a);
CREATE INDEX idx_merge_candidate_alias_b ON merge_candidate(alias_b);
CREATE INDEX idx_merge_candidate_status ON merge_candidate(status);

UPDATE data_version SET version = version + 1 WHERE id = 1;

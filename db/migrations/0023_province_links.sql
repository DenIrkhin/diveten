-- 0023_province_links.sql
-- One-time split of the rows stored before another province's results were kept apart: they leave
-- the record of a diver who is known elsewhere, for a record of their own, offered as a duplicate.
-- A record keeps its Quebec and national results, and every result of a province where one of its
-- meets was public before provinces; a record with neither keeps its home province's, or else its
-- largest one's. Each split is undone by merging the pair in admin > Duplicates.

-- diver_split remembers which alias and record a split made from which alias, so that undoing an
-- older merge also brings back the results the split moved. `undo_through` is the newest merge the
-- split is later than: undoing a newer one leaves the split records as they are.
CREATE TABLE diver_split (
  alias_id TEXT PRIMARY KEY REFERENCES diver_alias(id) ON DELETE CASCADE,
  from_alias_id TEXT NOT NULL,
  diver_id TEXT NOT NULL,
  undo_through INTEGER NOT NULL
);
CREATE INDEX idx_diver_split_from ON diver_split(from_alias_id);

-- Where each result was, and whether it stays on the record.
CREATE TABLE split_row AS
SELECT ed.entry_id, ed.position, ed.diver_id, ed.alias_id, m.province,
  (m.province = 'QC' OR m.kept_public = 1) AS stays
FROM entry_diver ed
JOIN entry en ON en.id = ed.entry_id
JOIN event e ON e.id = en.event_id
JOIN meet m ON m.id = e.meet_id;
CREATE INDEX idx_split_row_diver ON split_row(diver_id, province);

-- A province is never cut in two: a later booklet could not tell its two records apart.
UPDATE split_row SET stays = 1
WHERE (diver_id, province) IN (SELECT diver_id, province FROM split_row WHERE stays = 1);

-- The province a record with no staying result keeps.
CREATE TABLE split_home (diver_id TEXT PRIMARY KEY, province TEXT NOT NULL);
INSERT INTO split_home (diver_id, province)
SELECT diver_id, province FROM (
  SELECT r.diver_id, r.province,
    ROW_NUMBER() OVER (
      PARTITION BY r.diver_id
      ORDER BY r.province <> d.province, COUNT(*) DESC, r.province
    ) AS place
  FROM split_row r JOIN diver d ON d.id = r.diver_id
  WHERE r.diver_id NOT IN (SELECT diver_id FROM split_row WHERE stays = 1)
  GROUP BY r.diver_id, r.province
) WHERE place = 1;

DELETE FROM split_row
WHERE stays = 1
  OR EXISTS (SELECT 1 FROM split_home h
             WHERE h.diver_id = split_row.diver_id AND h.province = split_row.province);
CREATE INDEX idx_split_row_entry ON split_row(entry_id, position);

-- One new record per diver and province, and one new alias per stored alias and province.
CREATE TABLE split_diver (diver_id TEXT NOT NULL, province TEXT NOT NULL, new_id TEXT NOT NULL,
  home TEXT, PRIMARY KEY (diver_id, province));
INSERT INTO split_diver (diver_id, province, new_id)
SELECT diver_id, province,
  lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2)
    || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))
FROM (SELECT DISTINCT diver_id, province FROM split_row);

-- The home a later booklet looks the new record up under: that of the listed club of its newest
-- result, else the meet's province (the listed homes of 0020).
CREATE TABLE split_club_home (code TEXT PRIMARY KEY, province TEXT NOT NULL);
INSERT INTO split_club_home (code, province) VALUES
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

UPDATE split_diver SET home = (
  SELECT h.province
  FROM split_row r
    JOIN entry en ON en.id = r.entry_id
    JOIN club_alias a ON a.club_id = en.club_id
    JOIN split_club_home h ON h.code = trim(replace(
      substr(a.normalized, 1, instr(a.normalized || ',', ',') - 1), '(CAN)', ''))
    JOIN event e ON e.id = en.event_id
    JOIN meet m ON m.id = e.meet_id
  WHERE r.diver_id = split_diver.diver_id AND r.province = split_diver.province
    AND instr(en.raw_club, ',') = 0
  ORDER BY m.start_date DESC, a.normalized
  LIMIT 1
);
UPDATE split_diver SET home = province WHERE home IS NULL;

CREATE TABLE split_alias (alias_id TEXT NOT NULL, province TEXT NOT NULL, diver_id TEXT NOT NULL,
  new_id TEXT NOT NULL, PRIMARY KEY (alias_id, province));
INSERT INTO split_alias (alias_id, province, diver_id, new_id)
SELECT alias_id, province, diver_id,
  lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2)
    || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))
FROM (SELECT DISTINCT alias_id, province, diver_id FROM split_row);

-- A hidden athlete stays hidden on every record.
INSERT INTO diver (id, display_name, sex, hidden, hidden_by_reread, province)
SELECT s.new_id, d.display_name, d.sex, d.hidden, d.hidden_by_reread, s.home
FROM split_diver s JOIN diver d ON d.id = s.diver_id;

INSERT INTO diver_alias (id, diver_id, raw_name, normalized, unmatched, province)
SELECT sa.new_id, sd.new_id, a.raw_name, a.normalized, 0, sd.home
FROM split_alias sa
JOIN diver_alias a ON a.id = sa.alias_id
JOIN split_diver sd ON sd.diver_id = sa.diver_id AND sd.province = sa.province;

INSERT INTO diver_split (alias_id, from_alias_id, diver_id, undo_through)
SELECT sa.new_id, sa.alias_id, sd.new_id, (SELECT COALESCE(MAX(id), 0) FROM diver_merge_undo)
FROM split_alias sa
JOIN split_diver sd ON sd.diver_id = sa.diver_id AND sd.province = sa.province;

UPDATE entry_diver SET
  diver_id = (SELECT sd.new_id FROM split_row r
    JOIN split_diver sd ON sd.diver_id = r.diver_id AND sd.province = r.province
    WHERE r.entry_id = entry_diver.entry_id AND r.position = entry_diver.position),
  alias_id = (SELECT sa.new_id FROM split_row r
    JOIN split_alias sa ON sa.alias_id = r.alias_id AND sa.province = r.province
    WHERE r.entry_id = entry_diver.entry_id AND r.position = entry_diver.position)
WHERE (entry_id, position) IN (SELECT entry_id, position FROM split_row);

-- What the owner refused, or has yet to decide, about a name also holds for its split copies.
INSERT OR IGNORE INTO merge_candidate (id, alias_a, alias_b, score, status)
WITH moved (alias_id, as_id) AS (
  SELECT alias_id, alias_id FROM split_alias
  UNION
  SELECT alias_id, new_id FROM split_alias
)
SELECT lower(hex(randomblob(16))), MIN(x, y), MAX(x, y), score, status FROM (
  SELECT COALESCE(a.as_id, c.alias_a) AS x, COALESCE(b.as_id, c.alias_b) AS y, c.score, c.status
  FROM merge_candidate c
  JOIN diver_alias da ON da.id = c.alias_a
  JOIN diver_alias db ON db.id = c.alias_b
  LEFT JOIN moved a ON a.alias_id = c.alias_a
  LEFT JOIN moved b ON b.alias_id = c.alias_b
  -- A pair since merged by hand is within one record, and says nothing about its copies.
  WHERE c.status IN ('open', 'rejected') AND da.diver_id <> db.diver_id
    AND (a.alias_id IS NOT NULL OR b.alias_id IS NOT NULL)
);

-- One pair per new record with the record it left. Two new records of one home that is not that
-- record's are offered to each other too, since a later booklet cannot tell them apart.
INSERT OR IGNORE INTO merge_candidate (id, alias_a, alias_b, score, status)
SELECT lower(hex(randomblob(16))), MIN(MIN(alias_id), MIN(new_id)), MAX(MIN(alias_id), MIN(new_id)),
  1, 'open'
FROM split_alias
GROUP BY diver_id, province;

INSERT OR IGNORE INTO merge_candidate (id, alias_a, alias_b, score, status)
WITH record AS (
  SELECT sa.diver_id, sd.home, MIN(sa.new_id) AS alias_id
  FROM split_alias sa
  JOIN split_diver sd ON sd.diver_id = sa.diver_id AND sd.province = sa.province
  GROUP BY sa.diver_id, sa.province
),
first AS (SELECT diver_id, home, MIN(alias_id) AS alias_id FROM record GROUP BY diver_id, home)
SELECT lower(hex(randomblob(16))), f.alias_id, r.alias_id, 1, 'open'
FROM first f
JOIN record r ON r.diver_id = f.diver_id AND r.home = f.home AND r.alias_id > f.alias_id
JOIN diver d ON d.id = f.diver_id
WHERE d.province <> f.home;

UPDATE data_version SET version = version + 1, results_version = results_version + 1 WHERE id = 1;

DROP TABLE split_alias;
DROP TABLE split_diver;
DROP TABLE split_club_home;
DROP TABLE split_home;
DROP TABLE split_row;

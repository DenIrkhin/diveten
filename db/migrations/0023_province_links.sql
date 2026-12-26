-- 0023_province_links.sql
-- One-time split of the rows stored before another province's results were kept apart: they leave
-- the record of a diver who is known elsewhere, for a record of their own, offered as a duplicate.
-- A record keeps its Quebec and national results and those of meets public before provinces; a
-- record with neither keeps its home province's, or else its largest one's. Each split is undone by
-- merging the pair in admin > Duplicates.

-- Where each result was, and whether its meet is one that always stays on the record.
CREATE TABLE split_row AS
SELECT ed.entry_id, ed.position, ed.diver_id, ed.alias_id, m.province,
  (m.province = 'QC' OR m.kept_public = 1) AS stays
FROM entry_diver ed
JOIN entry en ON en.id = ed.entry_id
JOIN event e ON e.id = en.event_id
JOIN meet m ON m.id = e.meet_id;
CREATE INDEX idx_split_row_diver ON split_row(diver_id, province);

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
-- result, else the meet's province. A club marked Quebec's that is not on Quebec's list is unlisted.
UPDATE split_diver SET home = (
  SELECT CASE
      WHEN c.province <> 'QC' THEN c.province
      WHEN upper(trim(replace(en.raw_club, '(CAN)', ''))) IN (
        'AGAMI', 'ARO', 'BOIS', 'BOIS FRANC', 'BOURASSA', 'CAMO', 'CAPITALE', 'CASO', 'CHAUDIERE',
        'CLUB AQUAT', 'CLUB MUSTA', 'CPVD', 'DRUMMONDVI', 'EAULAVAL', 'ENVOL', 'GAT', 'GATINEAU',
        'GATINEAU Q', 'LANAUDIERE', 'LAURENTIDE', 'LAVAL', 'LSL', 'MONTREAL', 'MUSTANG', 'PCDC',
        'POINTE CLA', 'REPENTIGNY', 'RICHELIEU', 'RIVE SUD', 'TEAM QUEBEC', 'TROIS') THEN 'QC'
    END
  FROM split_row r
    JOIN entry en ON en.id = r.entry_id
    JOIN club c ON c.id = en.club_id
    JOIN event e ON e.id = en.event_id
    JOIN meet m ON m.id = e.meet_id
  WHERE r.diver_id = split_diver.diver_id AND r.province = split_diver.province
    AND instr(en.raw_club, ',') = 0
  ORDER BY m.start_date DESC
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

UPDATE entry_diver SET
  diver_id = (SELECT sd.new_id FROM split_row r
    JOIN split_diver sd ON sd.diver_id = r.diver_id AND sd.province = r.province
    WHERE r.entry_id = entry_diver.entry_id AND r.position = entry_diver.position),
  alias_id = (SELECT sa.new_id FROM split_row r
    JOIN split_alias sa ON sa.alias_id = r.alias_id AND sa.province = r.province
    WHERE r.entry_id = entry_diver.entry_id AND r.position = entry_diver.position)
WHERE (entry_id, position) IN (SELECT entry_id, position FROM split_row);

-- One pair per new record with the record it left. New records sharing a home that is not that
-- record's are also paired with the first of them, or the reconcile pass would merge them.
INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
SELECT lower(hex(randomblob(16))), MIN(MIN(alias_id), MIN(new_id)), MAX(MIN(alias_id), MIN(new_id)),
  1, 'open'
FROM split_alias
GROUP BY diver_id, province;

INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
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
DROP TABLE split_home;
DROP TABLE split_row;

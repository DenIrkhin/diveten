-- One club under two labels again. 0026 joined the label `THUNDER BA` to TBDC, but the label it
-- moved had been read at a Quebec-counted meet, so an Ontario booklet stored after it found no
-- Ontario `THUNDER BA` and made a club of its own, printed in that one meet. It is joined the same
-- way: its results move to TBDC, and so does its Ontario label, beside the Quebec one TBDC keeps,
-- so later booklets of both read TBDC. A club holds a written label once, so the second is written
-- with its province. No athlete's province changes. What did change is kept in data_fix_log. On an
-- empty database this changes nothing.
CREATE TABLE fix_club AS
SELECT c.id AS from_id, t.id AS to_id
FROM data_fix_log l
JOIN club t ON t.id = l.new
JOIN club c ON c.code = 'THUNDER BA' COLLATE NOCASE AND c.province = 'ON' AND c.id <> t.id
WHERE l.fix = '0026' AND l.kind = 'merge-club'
  AND json_extract(l.old, '$[0]') = 'THUNDER BA' COLLATE NOCASE
GROUP BY c.id;

CREATE TABLE fix_alias AS
SELECT a.club_id AS from_id, a.raw_code, a.normalized, a.province, f.to_id,
  CASE WHEN EXISTS (SELECT 1 FROM club_alias held
                    WHERE held.club_id = f.to_id AND held.raw_code = a.raw_code)
    THEN a.raw_code || ' (' || a.province || ')' ELSE a.raw_code END AS new_code
FROM fix_club f JOIN club_alias a ON a.club_id = f.from_id;

INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0033', 'merge-result', en.id, f.from_id, f.to_id
FROM fix_club f JOIN entry en ON en.club_id = f.from_id;
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0033', 'merge-alias', json_array(normalized, province),
  json_array(from_id, raw_code), json_array(to_id, new_code)
FROM fix_alias;
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0033', 'merge-club', c.id, json_array(c.code, c.name, c.province), f.to_id
FROM fix_club f JOIN club c ON c.id = f.from_id;

UPDATE entry SET club_id = (SELECT to_id FROM fix_club WHERE from_id = entry.club_id)
WHERE club_id IN (SELECT from_id FROM fix_club);
UPDATE club_alias SET (club_id, raw_code) = (SELECT x.to_id, x.new_code FROM fix_alias x
  WHERE x.from_id = club_alias.club_id AND x.raw_code = club_alias.raw_code)
WHERE club_id IN (SELECT from_id FROM fix_alias);
DELETE FROM club WHERE id IN (SELECT from_id FROM fix_club);
DROP TABLE fix_alias;
DROP TABLE fix_club;

-- The site's stored copies are rebuilt only when something changed.
UPDATE data_version SET version = version + 1, results_version = results_version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0033');
INSERT INTO results_change (version, touched)
SELECT results_version, json_object('clubs', (SELECT json_group_array(club) FROM (
  SELECT old AS club FROM data_fix_log WHERE fix = '0033' AND kind = 'merge-result'
  UNION SELECT new FROM data_fix_log WHERE fix = '0033' AND kind = 'merge-result')))
FROM data_version WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0033');

-- One athlete stored as two records inside one booklet of the first Ontario ones: a family name
-- printed with one letter more once, against twice without it, which other Ontario results print
-- too. Joined as 0032 joins: only while each listed result is stored as listed, the record that goes
-- holds no other result, the two were never in one event, the two records' meets are of one province
-- and /admin holds no rejected candidate between them. /admin can undo the join. No result is added
-- or removed. No name is in this migration. On an empty database this changes nothing.
--
-- The file is not named *_data_fixes.sql, because that check refuses any join.
CREATE TABLE fix_result (side TEXT, file TEXT, line INTEGER, total REAL);
INSERT INTO fix_result VALUES
  ('goes', '9b51065ee76af14fe23d5a236b6228ce9afa1eca24a32b1b9d3bf394dbce3cd4', 4635, 166.7),
  ('keep', '9b51065ee76af14fe23d5a236b6228ce9afa1eca24a32b1b9d3bf394dbce3cd4', 4177, 126.4),
  ('keep', '9b51065ee76af14fe23d5a236b6228ce9afa1eca24a32b1b9d3bf394dbce3cd4', 4354, 163.2);

CREATE TABLE fix_side AS
SELECT l.side, MIN(h.diver_id) AS diver_id
FROM (SELECT side, COUNT(*) AS listed FROM fix_result GROUP BY side) l
JOIN (
  SELECT f.side, ed.diver_id
  FROM fix_result f
  JOIN source_file sf ON sf.sha256 = f.file
  JOIN meet m ON m.source_file_id = sf.id
  JOIN event ev ON ev.meet_id = m.id
  JOIN entry en ON en.event_id = ev.id AND en.source_line = f.line AND en.total = f.total
  JOIN entry_diver ed ON ed.entry_id = en.id
  WHERE (SELECT COUNT(*) FROM entry_diver x WHERE x.entry_id = en.id) = 1
) h ON h.side = l.side
GROUP BY l.side
HAVING COUNT(*) = l.listed AND COUNT(DISTINCT h.diver_id) = 1;

CREATE TABLE fix_join AS
SELECT '0034-1' AS resolution_key, g.diver_id AS goes, k.diver_id AS keeps
FROM fix_side g
JOIN fix_side k ON k.side = 'keep'
JOIN diver gone ON gone.id = g.diver_id
JOIN diver kept ON kept.id = k.diver_id
WHERE g.side = 'goes' AND g.diver_id <> k.diver_id
  AND (SELECT COUNT(*) FROM entry_diver WHERE diver_id = g.diver_id)
    = (SELECT COUNT(*) FROM fix_result f WHERE f.side = 'goes')
  AND NOT (gone.sex = 'F' AND kept.sex = 'M') AND NOT (gone.sex = 'M' AND kept.sex = 'F')
  AND NOT EXISTS (
    SELECT 1 FROM entry_diver ea
    JOIN entry xa ON xa.id = ea.entry_id
    JOIN entry xb ON xb.event_id = xa.event_id
    JOIN entry_diver eb ON eb.entry_id = xb.id
    WHERE ea.diver_id = g.diver_id AND eb.diver_id = k.diver_id)
  AND (SELECT COUNT(DISTINCT m.province) FROM entry_diver ed
    JOIN entry en ON en.id = ed.entry_id
    JOIN event ev ON ev.id = en.event_id
    JOIN meet m ON m.id = ev.meet_id
    WHERE ed.diver_id IN (g.diver_id, k.diver_id)) = 1
  AND NOT EXISTS (
    SELECT 1 FROM merge_candidate mc
    JOIN diver_alias a ON a.id = mc.alias_a
    JOIN diver_alias b ON b.id = mc.alias_b
    WHERE mc.status = 'rejected'
      AND ((a.diver_id = g.diver_id AND b.diver_id = k.diver_id)
        OR (a.diver_id = k.diver_id AND b.diver_id = g.diver_id)));

-- The statements of a merge by hand (worker/diver-merge.ts), in its order.
INSERT INTO diver_merge_undo (candidate_id, resolution_key, merged_at, kept_id, discarded_id,
  discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
SELECT NULL, j.resolution_key, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), k.id, d.id,
  d.display_name, d.sex, d.hidden, k.sex, k.hidden,
  (SELECT json_group_array(id) FROM diver_alias WHERE diver_id = d.id),
  (SELECT json_group_array(discarded_id) FROM diver_merge WHERE kept_id = d.id)
FROM fix_join j JOIN diver k ON k.id = j.keeps JOIN diver d ON d.id = j.goes;
UPDATE merge_candidate SET status = 'merged', resolution_key = (
  SELECT j.resolution_key FROM fix_join j
  JOIN diver_alias a ON a.id = merge_candidate.alias_a
  JOIN diver_alias b ON b.id = merge_candidate.alias_b
  WHERE (a.diver_id = j.keeps AND b.diver_id = j.goes) OR (a.diver_id = j.goes AND b.diver_id = j.keeps))
WHERE status = 'open' AND EXISTS (
  SELECT 1 FROM fix_join j
  JOIN diver_alias a ON a.id = merge_candidate.alias_a
  JOIN diver_alias b ON b.id = merge_candidate.alias_b
  WHERE (a.diver_id = j.keeps AND b.diver_id = j.goes) OR (a.diver_id = j.goes AND b.diver_id = j.keeps));
UPDATE diver_alias SET diver_id = (SELECT keeps FROM fix_join WHERE goes = diver_alias.diver_id)
WHERE diver_id IN (SELECT goes FROM fix_join);
UPDATE entry_diver SET diver_id = (SELECT keeps FROM fix_join WHERE goes = entry_diver.diver_id)
WHERE diver_id IN (SELECT goes FROM fix_join);
UPDATE diver SET hidden = 1
WHERE id IN (SELECT j.keeps FROM fix_join j JOIN diver d ON d.id = j.goes WHERE d.hidden = 1);
UPDATE diver SET sex = (
  SELECT CASE
    WHEN count(DISTINCT ev.sex) = 1 AND max(ev.sex) = 'F' THEN 'F'
    WHEN count(DISTINCT ev.sex) = 1 AND max(ev.sex) = 'M' THEN 'M'
    ELSE 'X'
  END
  FROM entry_diver ed
  JOIN entry e ON e.id = ed.entry_id
  JOIN event ev ON ev.id = e.event_id
  WHERE ed.diver_id = diver.id AND ev.sex IN ('F', 'M'))
WHERE id IN (SELECT keeps FROM fix_join);
UPDATE diver_merge SET kept_id = (SELECT keeps FROM fix_join WHERE goes = diver_merge.kept_id)
WHERE kept_id IN (SELECT goes FROM fix_join);
INSERT INTO diver_merge (discarded_id, kept_id)
SELECT goes, keeps FROM fix_join WHERE true
ON CONFLICT (discarded_id) DO UPDATE SET kept_id = excluded.kept_id;
DELETE FROM diver WHERE id IN (SELECT goes FROM fix_join);
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT '0034', 'join-diver', goes, goes, keeps FROM fix_join;
DROP TABLE fix_join;
DROP TABLE fix_side;
DROP TABLE fix_result;

-- The site's stored copies are rebuilt only when something changed.
UPDATE data_version SET version = version + 1, results_version = results_version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0034');
INSERT INTO results_change (version, touched)
SELECT results_version, json_object(
  'meets', json_array(),
  'divers', (SELECT json_group_array(diver) FROM (
    SELECT old AS diver FROM data_fix_log WHERE fix = '0034'
    UNION SELECT new FROM data_fix_log WHERE fix = '0034')))
FROM data_version WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0034');

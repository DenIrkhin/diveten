-- Takes back 0026_club_data_fixes: each row it changed gets its old value from data_fix_log, only
-- while it still holds the value 0026 gave it, and each removed club comes back as it was.
INSERT INTO club (id, code, name, province)
SELECT id, json_extract(old, '$[0]'), json_extract(old, '$[1]'), json_extract(old, '$[2]')
FROM data_fix_log
WHERE fix = '0026' AND kind = 'merge-club' AND id NOT IN (SELECT id FROM club);
UPDATE club_alias SET club_id = (SELECT old FROM data_fix_log
  WHERE fix = '0026' AND kind = 'merge-alias' AND id = json_array(club_alias.normalized, club_alias.province))
WHERE EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0026' AND kind = 'merge-alias'
  AND id = json_array(club_alias.normalized, club_alias.province) AND new = club_alias.club_id);
UPDATE entry SET club_id = (SELECT old FROM data_fix_log
  WHERE fix = '0026' AND kind IN ('result-club', 'merge-result') AND id = entry.id)
WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0026' AND kind IN ('result-club', 'merge-result'))
  AND club_id IS (SELECT new FROM data_fix_log
    WHERE fix = '0026' AND kind IN ('result-club', 'merge-result') AND id = entry.id);
UPDATE meet SET (venue, edited) = (SELECT json_extract(old, '$[0]'), json_extract(old, '$[1]')
  FROM data_fix_log WHERE fix = '0026' AND kind = 'venue' AND id = meet.id)
WHERE EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0026' AND kind = 'venue' AND id = meet.id
  AND new = json_array(meet.venue, meet.edited));
UPDATE diver SET (hidden, hidden_by_reread) = (SELECT json_extract(old, '$[0]'), json_extract(old, '$[1]')
  FROM data_fix_log WHERE fix = '0026' AND kind = 'hide-region' AND id = diver.id)
WHERE EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0026' AND kind = 'hide-region' AND id = diver.id
  AND new = json_array(diver.hidden, diver.hidden_by_reread));
UPDATE data_version SET version = version + 1, results_version = results_version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0026');
INSERT INTO results_change (version, touched)
SELECT results_version, json_object(
  'meets', (SELECT json_group_array(meet) FROM (
    SELECT ev.meet_id AS meet FROM data_fix_log l JOIN entry en ON en.id = l.id JOIN event ev ON ev.id = en.event_id
      WHERE l.fix = '0026' AND l.kind IN ('result-club', 'merge-result')
    UNION SELECT id FROM data_fix_log WHERE fix = '0026' AND kind = 'venue')),
  'divers', (SELECT json_group_array(id) FROM data_fix_log WHERE fix = '0026' AND kind = 'hide-region'),
  'clubs', (SELECT json_group_array(club) FROM (
    SELECT old AS club FROM data_fix_log WHERE fix = '0026' AND kind IN ('result-club', 'merge-result') AND old IS NOT NULL
    UNION SELECT new FROM data_fix_log WHERE fix = '0026' AND kind IN ('result-club', 'merge-result'))))
FROM data_version WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0026');

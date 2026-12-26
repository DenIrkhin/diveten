-- Takes back 0024_booklet_data_fixes: each row it changed gets its old value from data_fix_log, only
-- while it still holds the value 0024 gave it.
UPDATE entry SET club_id = (SELECT old FROM data_fix_log WHERE fix = '0024' AND kind = 'entry' AND id = entry.id)
WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0024' AND kind = 'entry')
  AND club_id IS (SELECT new FROM data_fix_log WHERE fix = '0024' AND kind = 'entry' AND id = entry.id);
UPDATE club_alias SET club_id = (SELECT old FROM data_fix_log
  WHERE fix = '0024' AND kind = 'alias' AND id = json_array(club_alias.normalized, club_alias.province))
WHERE EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0024' AND kind = 'alias'
  AND id = json_array(club_alias.normalized, club_alias.province) AND new = club_alias.club_id);
CREATE TABLE fix_undo AS SELECT id, old FROM data_fix_log l WHERE fix = '0024' AND kind = 'dives'
  AND new = (SELECT json_group_array(json_array(round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status)) FROM (SELECT * FROM dive WHERE entry_id = l.id ORDER BY round_no));
DELETE FROM dive WHERE entry_id IN (SELECT id FROM fix_undo);
INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status)
SELECT u.id, json_extract(v.value, '$[0]'), json_extract(v.value, '$[1]'), json_extract(v.value, '$[2]'), json_extract(v.value, '$[3]'), json_extract(v.value, '$[4]'), json_extract(v.value, '$[5]'), json_extract(v.value, '$[6]'), json_extract(v.value, '$[7]'), json_extract(v.value, '$[8]'), json_extract(v.value, '$[9]'), json_extract(v.value, '$[10]'), json_extract(v.value, '$[11]')
FROM fix_undo u, json_each(u.old) v;
DROP TABLE fix_undo;
UPDATE meet SET published = 1
WHERE id IN (SELECT id FROM data_fix_log WHERE fix = '0024' AND kind = 'hide') AND published = 0;
UPDATE meet SET (start_date, end_date, edited) = (SELECT json_extract(old, '$[0]'), json_extract(old, '$[1]'), json_extract(old, '$[2]')
  FROM data_fix_log WHERE fix = '0024' AND kind = 'dates' AND id = meet.id)
WHERE EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0024' AND kind = 'dates' AND id = meet.id
  AND new = json_array(meet.start_date, meet.end_date, meet.edited));
UPDATE data_version SET version = version + 1, results_version = results_version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0024');
INSERT INTO results_change (version, touched)
SELECT results_version, json_object(
  'meets', (SELECT json_group_array(meet) FROM (
    SELECT ev.meet_id AS meet FROM data_fix_log l JOIN entry en ON en.id = l.id JOIN event ev ON ev.id = en.event_id
      WHERE l.fix = '0024' AND l.kind IN ('entry', 'dives')
    UNION SELECT id FROM data_fix_log WHERE fix = '0024' AND kind IN ('hide', 'dates'))),
  'clubs', (SELECT json_group_array(club) FROM (
    SELECT old AS club FROM data_fix_log WHERE fix = '0024' AND kind = 'entry' AND old IS NOT NULL
    UNION SELECT new FROM data_fix_log WHERE fix = '0024' AND kind = 'entry' AND new IS NOT NULL)))
FROM data_version WHERE id = 1 AND EXISTS (SELECT 1 FROM data_fix_log WHERE fix = '0024');

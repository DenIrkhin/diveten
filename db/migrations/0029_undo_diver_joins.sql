-- Takes back 0028_diver_joins: every join of it that /admin could still undo is undone, as the
-- undo there does it (worker/admin/index.ts). A pair already undone there, or whose kept record a
-- later merge involves, is left as it is.
CREATE TABLE fix_undo AS
SELECT u.* FROM diver_merge_undo u
WHERE u.resolution_key GLOB '0028-*'
  AND EXISTS (SELECT 1 FROM diver WHERE id = u.kept_id)
  AND NOT EXISTS (SELECT 1 FROM diver WHERE id = u.discarded_id)
  AND NOT EXISTS (
    SELECT 1 FROM diver_merge_undo later
    WHERE later.id > u.id
      AND (later.kept_id IN (u.kept_id, u.discarded_id)
           OR later.discarded_id IN (u.kept_id, u.discarded_id)));

INSERT INTO diver (id, display_name, sex, hidden, province)
SELECT u.discarded_id, u.discarded_name, u.discarded_sex, u.discarded_hidden,
  COALESCE((SELECT province FROM diver_alias WHERE id IN (SELECT value FROM json_each(u.alias_ids)) LIMIT 1), 'QC')
FROM fix_undo u;
UPDATE diver_alias SET diver_id = (
  SELECT u.discarded_id FROM fix_undo u, json_each(u.alias_ids) a
  WHERE u.kept_id = diver_alias.diver_id AND a.value = diver_alias.id)
WHERE EXISTS (
  SELECT 1 FROM fix_undo u, json_each(u.alias_ids) a
  WHERE u.kept_id = diver_alias.diver_id AND a.value = diver_alias.id);
UPDATE entry_diver SET diver_id = (
  SELECT u.discarded_id FROM fix_undo u, json_each(u.alias_ids) a
  WHERE u.kept_id = entry_diver.diver_id AND a.value = entry_diver.alias_id)
WHERE EXISTS (
  SELECT 1 FROM fix_undo u, json_each(u.alias_ids) a
  WHERE u.kept_id = entry_diver.diver_id AND a.value = entry_diver.alias_id);
UPDATE diver SET (sex, hidden) = (SELECT kept_sex, kept_hidden FROM fix_undo WHERE kept_id = diver.id)
WHERE id IN (SELECT kept_id FROM fix_undo);
UPDATE diver_merge SET kept_id = (
  SELECT u.discarded_id FROM fix_undo u, json_each(u.redirected_ids) r
  WHERE u.kept_id = diver_merge.kept_id AND r.value = diver_merge.discarded_id)
WHERE EXISTS (
  SELECT 1 FROM fix_undo u, json_each(u.redirected_ids) r
  WHERE u.kept_id = diver_merge.kept_id AND r.value = diver_merge.discarded_id);
DELETE FROM diver_merge WHERE discarded_id IN (SELECT discarded_id FROM fix_undo);
UPDATE merge_candidate SET status = 'open', resolution_key = NULL
WHERE status = 'merged' AND resolution_key IN (SELECT resolution_key FROM fix_undo);
DELETE FROM diver_merge_undo WHERE id IN (SELECT id FROM fix_undo);
UPDATE data_version SET version = version + 1, results_version = results_version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM fix_undo);
INSERT INTO results_change (version, touched)
SELECT results_version, json_object('divers', (SELECT json_group_array(diver) FROM (
  SELECT kept_id AS diver FROM fix_undo UNION ALL SELECT discarded_id FROM fix_undo)))
FROM data_version WHERE id = 1 AND EXISTS (SELECT 1 FROM fix_undo);
DROP TABLE fix_undo;

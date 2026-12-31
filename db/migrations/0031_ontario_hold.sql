-- The Ontario meets stored before the first listed booklets were opened wait for the owner: they
-- get the same mark as an /admin Unpublish, so the nightly leaves them unpublished. Publishing one
-- in /admin lifts its mark. Meets the new booklets add later are not marked.
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT 'owner', 'hide', id, 0, 0 FROM meet
WHERE province = 'ON' AND published = 0
  AND id NOT IN (SELECT id FROM data_fix_log WHERE kind = 'hide');

-- Meets unpublished before /admin kept a mark of it have none, so the nightly would publish them
-- again. `kept_public` says a meet was public when provinces came (0020); only an /admin Unpublish
-- or a logged data fix (kind 'hide', left as it is) has unpublished one since.
INSERT INTO data_fix_log (fix, kind, id, old, new)
SELECT 'owner', 'hide', id, 1, 0 FROM meet
WHERE kept_public = 1 AND published = 0
  AND id NOT IN (SELECT id FROM data_fix_log WHERE kind = 'hide');

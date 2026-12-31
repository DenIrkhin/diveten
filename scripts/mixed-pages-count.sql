-- DiveTen, read-only, numbers only (no names, no initials): athlete pages with results both of
-- Quebec or national meets and of another province's, and how many of them have no club in common.
-- scope 'seen today' = published meets every signed-in account reads; 'stored' = every stored meet.
-- No row for a scope means zero. Needs the columns of PR #186 (meet.province, meet.kept_public).
-- 2. Athlete pages with results both of Quebec or national meets and of another province's.
WITH result AS (
  SELECT ed.diver_id, m.province = 'QC' AS qc,
    (m.published = 1 AND (m.province = 'QC' OR m.kept_public = 1)) AS seen,
    upper(trim(replace(substr(COALESCE(e.raw_club, ''), 1,
      instr(COALESCE(e.raw_club, '') || ',', ',') - 1), '(CAN)', ''))) AS printed
  FROM entry_diver ed
  JOIN entry e ON e.id = ed.entry_id
  JOIN event ev ON ev.id = e.event_id
  JOIN meet m ON m.id = ev.meet_id
  JOIN diver d ON d.id = ed.diver_id
  WHERE d.hidden = 0
),
coded AS (
  SELECT diver_id, qc, seen, CASE printed WHEN 'THUNDER BA' THEN 'TBDC'
    WHEN 'NORTH SHORE' THEN 'NORTH SHOR' WHEN 'IDIVE 2' THEN 'IDIVE' ELSE printed END AS club
  FROM result
),
scoped AS (
  SELECT 'seen today' AS scope, diver_id, qc, club FROM coded WHERE seen
  UNION ALL
  SELECT 'stored', diver_id, qc, club FROM coded
),
per_club AS (
  SELECT scope, diver_id, MAX(qc) AS at_qc, MAX(NOT qc) AS at_other,
    (club <> '' AND MAX(qc) AND MAX(NOT qc)) AS shared
  FROM scoped GROUP BY scope, diver_id, club
),
per_diver AS (
  SELECT scope, diver_id, MAX(shared) AS shared FROM per_club GROUP BY scope, diver_id
  HAVING MAX(at_qc) AND MAX(at_other)
)
SELECT '2 mixed athlete pages' AS part, scope, COUNT(*) AS mixed_pages,
  SUM(shared = 0) AS with_no_club_in_common
FROM per_diver GROUP BY scope ORDER BY scope;

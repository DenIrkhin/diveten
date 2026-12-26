-- The athlete pages every signed-in account reads today that hold results both of Quebec or national
-- meets and of another province's, with no club in common: published meets, Quebec's or public
-- before provinces, hidden athletes left out. Its names never leave the runner: d1-backup.ts prints
-- one code per row, a digest of the initials and the clubs.
WITH result AS (
  SELECT ed.diver_id, m.province = 'QC' AS qc, m.province,
    upper(trim(replace(substr(COALESCE(e.raw_club, ''), 1,
      instr(COALESCE(e.raw_club, '') || ',', ',') - 1), '(CAN)', ''))) AS printed
  FROM entry_diver ed
  JOIN entry e ON e.id = ed.entry_id
  JOIN event ev ON ev.id = e.event_id
  JOIN meet m ON m.id = ev.meet_id
  JOIN diver d ON d.id = ed.diver_id
  WHERE d.hidden = 0 AND m.published = 1 AND (m.province = 'QC' OR m.kept_public = 1)
),
coded AS (
  SELECT diver_id, qc, province, CASE printed WHEN 'THUNDER BA' THEN 'TBDC'
    WHEN 'NORTH SHORE' THEN 'NORTH SHOR' WHEN 'IDIVE 2' THEN 'IDIVE' ELSE printed END AS club
  FROM result
),
per_club AS (
  SELECT diver_id, club, MAX(qc) AS at_qc, MAX(NOT qc) AS at_other,
    (club <> '' AND MAX(qc) AND MAX(NOT qc)) AS shared,
    MAX(CASE WHEN qc THEN club END) AS qc_club,
    group_concat(DISTINCT CASE WHEN NOT qc THEN province || ' ' || club END) AS other_clubs
  FROM coded GROUP BY diver_id, club
),
apart AS (
  SELECT diver_id, group_concat(qc_club) AS quebec_or_national,
    group_concat(other_clubs) AS other_province
  FROM per_club GROUP BY diver_id
  HAVING MAX(at_qc) AND MAX(at_other) AND NOT MAX(shared)
)
SELECT substr(d.display_name, 1, 1) || '. ' || CASE WHEN instr(d.display_name, ',') > 0
    THEN substr(ltrim(substr(d.display_name, instr(d.display_name, ',') + 1)), 1, 1) || '.'
    ELSE '' END AS initials,
  COALESCE(a.quebec_or_national, '') AS quebec_or_national,
  COALESCE(a.other_province, '') AS other_province
FROM apart a JOIN diver d ON d.id = a.diver_id;

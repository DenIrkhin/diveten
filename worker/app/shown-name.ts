// The one switch for children's names (`name_display.short_under14`, off). On, a diver who may be
// under 14 is shown everywhere outside /admin as first name and family initial (`Léa T.`), and
// search finds them by that only. Booklets print no birth date, so the age group decides: C, D, E or
// a printed top age of 14 or less, carried forward by the years since that meet.

const THIS_YEAR = "CAST(strftime('%Y', 'now') AS INTEGER)";

// The oldest age a printed group admits; 99 when it says nothing (Open, A, B, Senior).
const TOP_AGE = `CASE
  WHEN yg.label GLOB 'C[ 0-9]*' OR yg.label GLOB '[FM]C[ 0-9]*' OR yg.label IN ('C', 'FC', 'MC') THEN 13
  WHEN yg.label GLOB 'D[ 0-9]*' OR yg.label GLOB '[FM]D[ 0-9]*' OR yg.label IN ('D', 'FD', 'MD') THEN 11
  WHEN yg.label GLOB 'E[ 0-9]*' OR yg.label GLOB '[FM]E[ 0-9]*' OR yg.label IN ('E', 'FE', 'ME') THEN 9
  WHEN yg.label GLOB '[0-9]-[0-9]*' OR yg.label GLOB '[0-9][0-9]-[0-9]*'
    THEN CAST(substr(yg.label, instr(yg.label, '-') + 1) AS INTEGER)
  WHEN lower(yg.label) LIKE '%under%' OR lower(yg.label) LIKE '%& u%' THEN CAST(yg.label AS INTEGER)
  ELSE 99 END`;

/** True when diver `d` is to be shown short. */
export const SHORTENED = `((SELECT short_under14 FROM name_display WHERE id = 1) = 1 AND EXISTS (
  SELECT 1 FROM (
    SELECT COALESCE(NULLIF(ye.group_name, ''), yv.age_group, '') AS label,
      CAST(substr(ym.start_date, 1, 4) AS INTEGER) AS year
    FROM entry_diver yd
      JOIN entry ye ON ye.id = yd.entry_id
      JOIN event yv ON yv.id = ye.event_id
      JOIN meet ym ON ym.id = yv.meet_id
    WHERE yd.diver_id = d.id
  ) yg
  WHERE ${TOP_AGE} + ${THIS_YEAR} - COALESCE(NULLIF(yg.year, 0), ${THIS_YEAR}) <= 14))`;

// `TREMBLAY, Léa` is `Léa T.`; a name printed without a comma says not which word is the family's,
// so it shows initials only.
const SHORT_FORM = `CASE
  WHEN instr(d.display_name, ',') > 0 THEN
    trim(substr(d.display_name, instr(d.display_name, ',') + 1)) || ' ' || substr(trim(d.display_name), 1, 1) || '.'
  WHEN instr(d.display_name, ' ') > 0 THEN
    substr(d.display_name, 1, 1) || '. ' || substr(d.display_name, instr(d.display_name, ' ') + 1, 1) || '.'
  ELSE substr(d.display_name, 1, 1) || '.' END`;

/** Diver `d`'s name as readers see it. */
export const SHOWN_NAME = `CASE WHEN ${SHORTENED} THEN ${SHORT_FORM} ELSE d.display_name END`;

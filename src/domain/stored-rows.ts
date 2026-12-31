// Stored rows that an earlier fault could have left wrong, counted only: no meet and no athlete is
// named. The publish step sends the counts and the nightly log records them.
import { resultsSexOfDiversSql } from "./results-sex.ts";

export interface StoredRowChecks {
  /** Meets with a record that a person unpublished them; a province's hold is none. */
  ownerHidden: number;
  /** Those of them that are public. */
  hiddenPublic: number;
  /** Records on either side of a province split with a result that names a sex. */
  splitRecords: number;
  /** Those of them whose stored sex differs from their results'. */
  splitSexMismatch: number;
}

/** SQL for one row holding the four counts. */
export const STORED_ROW_CHECKS_SQL = `WITH hidden AS (
    SELECT published FROM meet
    WHERE id IN (SELECT id FROM data_fix_log WHERE kind = 'hide' AND fix = 'owner' AND old = 1)
  ), split AS (
    SELECT diver_id AS id FROM diver_split
    UNION
    SELECT a.diver_id FROM diver_split s JOIN diver_alias a ON a.id = s.from_alias_id
  ), sexed AS (
    SELECT d.sex IS NOT r.sex AS differs
    FROM split
    JOIN diver d ON d.id = split.id
    JOIN (${resultsSexOfDiversSql("SELECT id FROM split")}) r ON r.diverId = d.id
  )
  SELECT (SELECT COUNT(*) FROM hidden) AS ownerHidden,
    (SELECT COUNT(*) FROM hidden WHERE published = 1) AS hiddenPublic,
    (SELECT COUNT(*) FROM sexed) AS splitRecords,
    (SELECT COUNT(*) FROM sexed WHERE differs) AS splitSexMismatch`;

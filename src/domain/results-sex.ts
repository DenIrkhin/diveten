// A diver's sex as their results say it: F, M, or X for both. The stored `diver.sex` can lag behind
// the results: the province split (migration 0023) gave both records of a split the old record's.

const NAMED_SEX = `FROM entry_diver ed JOIN entry e ON e.id = ed.entry_id JOIN event ev ON ev.id = e.event_id
    WHERE ev.sex IN ('F', 'M')`;

/** SQL for the sex of diver row `alias`; the stored value when no result names one. */
export function resultsSexSql(alias: string): string {
  return `COALESCE((
    SELECT CASE count(DISTINCT ev.sex) WHEN 1 THEN max(ev.sex) WHEN 2 THEN 'X' END
    ${NAMED_SEX} AND ed.diver_id = ${alias}.id
  ), ${alias}.sex)`;
}

const sexByDiver = (where: string) => `SELECT ed.diver_id AS diverId,
    CASE count(DISTINCT ev.sex) WHEN 1 THEN max(ev.sex) ELSE 'X' END AS sex
    ${NAMED_SEX}${where} GROUP BY ed.diver_id`;

/**
 * The same for every diver at once, reading each result once: one row (`diverId`, `sex`) per diver
 * with a result that names a sex.
 */
export const RESULTS_SEX_BY_DIVER_SQL = sexByDiver("");

/** `RESULTS_SEX_BY_DIVER_SQL` for the divers whose ids `divers` selects. */
export const resultsSexOfDiversSql = (divers: string) =>
  sexByDiver(` AND ed.diver_id IN (${divers})`);

import type { ParsedBooklet } from "../domain/types.ts";
import { isCategoryCountClub, normalizeClub, withoutTierMark } from "../match/clubs.ts";
import { normalizeName } from "../match/names.ts";

/**
 * D1 rows all ingest callers may write per UTC day. The Worker enforces it with a stored counter
 * (`ingest_write_budget`); the nightly uses the same number as its own per-run allowance.
 */
export const DAILY_INGEST_ROW_BUDGET = 1_000_000;
/** Planned table rows one booklet request may write (see countPlannedBookletRows). */
export const INGEST_REQUEST_ROW_CEILING = 50_000;
/** Submitted pairs one candidate request may carry (also the CLI's batch size). */
export const CANDIDATE_PAIR_CEILING = 19_000;
/** Alias pairs one merge request may carry (also the CLI's batch size). */
export const MERGE_PAIR_CEILING = 5;

export const INGEST_DAILY_WRITE_BUDGET_CODE = "ingest_daily_write_budget";
export const INGEST_REQUEST_ROW_CEILING_CODE = "ingest_request_row_ceiling";
export const INGEST_CANDIDATE_PAIR_CEILING_CODE = "ingest_candidate_pair_ceiling";

export interface PlannedBookletRows {
  /** Events, entries, entry-diver positions and dives: one row each. */
  resultRows: number;
  /** Distinct clubs the booklet would insert (two rows each: club and alias). */
  clubs: number;
  /** Distinct normalized diver names (three rows each: diver, alias, sex refresh). */
  names: number;
  incomingRows: number;
}

/**
 * Table rows a booklet's result statements plan to write. The counts mirror `buildResultStatements`
 * in `worker/store.ts`; the fixed per-branch writes and re-read deletions are added by the caller.
 */
export function countPlannedBookletRows(booklet: ParsedBooklet): PlannedBookletRows {
  let resultRows = 0;
  const clubs = new Set<string>();
  const names = new Set<string>();
  for (const event of booklet.events) {
    resultRows += 1;
    for (const entry of event.entries) {
      resultRows += 1 + entry.divers.length + entry.dives.length;
      if (event.apparatus !== "team") {
        if (
          !isCategoryCountClub(
            entry.club,
            entry.group,
            entry.dives.length > 0 ? entry.dives.length : null,
          )
        ) {
          const club = withoutTierMark(entry.club);
          if (club) clubs.add(normalizeClub(club));
        }
      }
      for (const diver of entry.divers) {
        const normalized = normalizeName(diver);
        if (normalized) names.add(normalized);
      }
    }
  }
  return {
    resultRows,
    clubs: clubs.size,
    names: names.size,
    incomingRows: resultRows + 2 * clubs.size + 3 * names.size,
  };
}

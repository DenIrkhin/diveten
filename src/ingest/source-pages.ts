// Plongeon Québec lists every season on one results index; the ingest CLI reads the season pages
// it links (see `expandSeasonIndex` in ingest/index.ts). diving.ca pages list every year; links
// naming FIRST_SEASON_START_YEAR or later are kept (`extractPdfLinksFromHtml`).
export const SEASON_INDEX_PAGE = "https://www.plongeon.qc.ca/competitions-resultats";
/** Oldest season read, by start year: 2023 reads 2023-2024 and every later season. */
export const FIRST_SEASON_START_YEAR = 2023;

/** Seasons run 1 September to 31 August: the first day of the oldest season read. */
export const FIRST_SEASON_START_DATE = `${FIRST_SEASON_START_YEAR}-09-01`;

/**
 * True when a booklet's meet starts before the oldest season read. A missing or malformed date is
 * not before it: that booklet is kept, unpublished, for the owner to judge.
 */
export function isBeforeFirstSeason(startDate: string | null): boolean {
  return (
    startDate !== null &&
    /^\d{4}-\d{2}-\d{2}$/.test(startDate) &&
    startDate < FIRST_SEASON_START_DATE
  );
}

export const DEFAULT_SOURCE_PAGES = [
  SEASON_INDEX_PAGE,
  "https://diving.ca/international-and-national-event-results/",
  "https://diving.ca/provincial-and-local-events/",
];

// Plongeon Québec lists every season on one results index; the ingest CLI reads the season pages
// it links (see `expandSeasonIndex` in ingest/index.ts). diving.ca pages list every year; links
// naming FIRST_SEASON_START_YEAR or later are kept (`extractPdfLinksFromHtml`).
export const SEASON_INDEX_PAGE = "https://www.plongeon.qc.ca/competitions-resultats";
/** Oldest season read, by start year: 2025 reads 2025-2026 and every later season. */
export const FIRST_SEASON_START_YEAR = 2025;
export const DEFAULT_SOURCE_PAGES = [
  SEASON_INDEX_PAGE,
  "https://diving.ca/international-and-national-event-results/",
  "https://diving.ca/provincial-and-local-events/",
];

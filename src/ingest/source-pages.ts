// Plongeon Québec lists its recent seasons on one results index; the ingest CLI reads the season
// pages it links plus the archive pages listed below (see `expandSeasonIndex` in ingest/index.ts).
// diving.ca pages list every year; links naming FIRST_SEASON_START_YEAR or later are kept
// (`extractPdfLinksFromHtml`).
export const SEASON_INDEX_PAGE = "https://www.plongeon.qc.ca/competitions-resultats";
/** Oldest season read, by start year: 2010 reads 2010-2011 and every later season. */
export const FIRST_SEASON_START_YEAR = 2010;

/**
 * Inclusive start-year range of calendar seasons: `FIRST_SEASON_START_YEAR` through the current
 * season's start year plus one. A season starts on 1 September at 00:00 UTC.
 */
export function seasonStartYearBounds(now: Date): { min: number; max: number } {
  return {
    min: FIRST_SEASON_START_YEAR,
    max: now.getUTCFullYear() + (now.getUTCMonth() >= 8 ? 1 : 0),
  };
}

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

/** The season `YYYY-YYYY` of a meet starting on `startDate` (September opens one); null without a valid date. */
export function meetSeason(startDate: string | null): string | null {
  const match =
    startDate === null ? null : /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/.exec(startDate);
  if (match === null) return null;
  const year = Number(match[1]);
  return Number(match[2]) >= 9 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

/** A season page the results index no longer links: its path on the index's site and its start year. */
export interface ArchiveSeasonPage {
  path: string;
  startYear: number;
}

/**
 * Older Plongeon Québec season pages, found on 2026-11-16: the index links 2022-2023 on. 2011-2012
 * has no page. A path resolves against the index's URL, so a copy of the index serves them too.
 */
export const ARCHIVE_SEASON_PAGES: readonly ArchiveSeasonPage[] = [
  { path: "/saison-20212022", startYear: 2021 },
  { path: "/saison-20202021", startYear: 2020 },
  { path: "/saison-20192020", startYear: 2019 },
  { path: "/saison-20182019", startYear: 2018 },
  { path: "/saison-20172018", startYear: 2017 },
  { path: "/saison-20162017", startYear: 2016 },
  { path: "/saison-20152016", startYear: 2015 },
  { path: "/saison-2014-2015", startYear: 2014 },
  { path: "/saison-20132014", startYear: 2013 },
  { path: "/saison-20122013", startYear: 2012 },
  { path: "/saison-20102011", startYear: 2010 },
];

export const DEFAULT_SOURCE_PAGES = [
  SEASON_INDEX_PAGE,
  "https://diving.ca/international-and-national-event-results/",
  "https://diving.ca/provincial-and-local-events/",
];

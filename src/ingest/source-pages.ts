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

/** A season page the results index no longer links: its path on the index's site and its start year. */
export interface ArchiveSeasonPage {
  path: string;
  startYear: number;
}

/**
 * Older Plongeon Québec season pages, found on 2026-11-16: the index links 2022-2023 on. 2011-2012
 * has a page (/saison20112012) that is left out until approved. A path resolves against the index's URL, so a copy of the index serves them too.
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

/**
 * Ontario booklets that no source page links in a way the CLI reads (federation and Diving Canada
 * uploads). A run over the default source pages reads them after those pages' links. A listed address
 * may be downloaded whatever its host; its host is not a source host.
 */
export const LISTED_BOOKLETS: readonly string[] = [
  "https://diveontario.com/wp-content/uploads/2026/04/2026-FCDC-Asprie-Invitational-London-ON.pdf",
  "https://diveontario.com/wp-content/uploads/2026/04/2025-KWDC-Phoenix-Invitational-Summary-Results.pdf",
  "https://diveontario.com/wp-content/uploads/2026/04/2025-FCDC-Aspire-Invitational-London-Results.pdf",
  "https://diveontario.com/wp-content/uploads/2022/07/20220618Aspire-Provincials-Ottawa.pdf",
  "https://diving.ca/wp-content/uploads/2022/04/tier-II-2022-KWDC-Phoenix-Invitational-Brantford-ON.pdf",
  "https://diving.ca/wp-content/uploads/2019/10/2020-ON-Spring-Provincials-Etobicoke-ON-1.pdf",
  "https://diving.ca/wp-content/uploads/2019/10/2020-NODC-ASPIRE-Results-Booklet-1.pdf",
  "https://diveontario.com/wp-content/uploads/2020/01/Forest-City-Invitational-London_-Ontario.pdf",
  "https://diveontario.com/wp-content/uploads/2019/06/2019-Ontario-Aspire-Provincials-Results-Booklet.pdf",
  "https://diveontario.com/wp-content/uploads/2019/05/2019-George-A.-Tinnerman-Aspire-Invitational.pdf",
  "https://diveontario.com/wp-content/uploads/2019/03/PHOENIX-INVITATIONAL-2019-results.pdf",
  "https://diveontario.com/wp-content/uploads/2019/03/FCDC-Invitational-2019-FCDC-Invitational-2019-1.pdf",
];

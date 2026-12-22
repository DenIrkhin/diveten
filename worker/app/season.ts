/** The season `YYYY-YYYY` of a meet starting on `startDate` (September opens one); null without a valid date. */
export function meetSeason(startDate: string | null): string | null {
  const match =
    startDate === null ? null : /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/.exec(startDate);
  if (match === null) return null;
  const year = Number(match[1]);
  return Number(match[2]) >= 9 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

/** The seasons of the dated meets, newest first. */
export function seasonsOf(meets: ReadonlyArray<{ start_date: string | null }>): string[] {
  const seasons = new Set(meets.map((m) => meetSeason(m.start_date)));
  seasons.delete(null);
  return ([...seasons] as string[]).sort().reverse();
}

/** The first day of `season` (`YYYY-YYYY`) and of the next one. */
export function seasonBounds(season: string): [string, string] {
  const year = Number(season.slice(0, 4));
  return [`${year}-09-01`, `${year + 1}-09-01`];
}

/** The season `YYYY-YYYY` of a meet starting on `startDate` (September opens one); null without a valid date. */
export function meetSeason(startDate: string | null): string | null {
  const match =
    startDate === null ? null : /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/.exec(startDate);
  if (match === null) return null;
  const year = Number(match[1]);
  return Number(match[2]) >= 9 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

import { normalizeName } from "../../src/match/names.ts";
import type { Lang } from "../i18n.ts";
import type { CalendarEntryRow } from "./data.ts";

/** The two calendar views: the list of upcoming and past meets, or one month at a time. */
export type CalendarView = "list" | "month";
/** What the calendar can be sorted by. */
export type CalendarSortKey = "dates" | "name" | "level";
/** The calendar page's query parameters, cleaned. */
export interface CalendarState {
  view: CalendarView;
  query: string; // trimmed `q`
  sort: CalendarSortKey;
  dir: "asc" | "desc";
  month: string | null; // `YYYY-MM` as asked, format-checked only
  day: string | null; // a real `YYYY-MM-DD`, else null
}
/** One day of the month grid with the entries whose span covers it. */
export interface CalendarDayCell {
  date: string;
  day: number;
  entries: CalendarEntryRow[];
}

/** True for a `YYYY-MM-DD` string that is a real calendar day (`2026-02-30` is not). */
export function isRealDay(s: string | null): s is string {
  if (s === null || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const date = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === s;
}

/** Reads `view`, `q`, `sort`, `dir`, `month` and `day`; anything invalid falls back to its default. */
export function parseCalendarState(params: URLSearchParams): CalendarState {
  const sortParam = params.get("sort");
  const dirParam = params.get("dir");
  const monthParam = params.get("month");
  const dayParam = params.get("day");
  return {
    view: params.get("view") === "month" ? "month" : "list",
    query: (params.get("q") ?? "").trim(),
    sort: sortParam === "name" || sortParam === "level" ? sortParam : "dates",
    dir: dirParam === "desc" ? "desc" : "asc",
    month: monthParam !== null && /^\d{4}-(0[1-9]|1[0-2])$/.test(monthParam) ? monthParam : null,
    day: isRealDay(dayParam) ? dayParam : null,
  };
}

/** Today's date in Toronto (YYYY-MM-DD): the calendar is Quebec's, whatever the Worker's zone. */
export function torontoToday(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * Meets still to come (or undated) and past ones, each ascending: dated ones by start date then
 * page position, undated ones after the dated upcoming ones by position.
 */
export function splitCalendarEntries(
  entries: CalendarEntryRow[],
  today: string,
): { upcoming: CalendarEntryRow[]; past: CalendarEntryRow[] } {
  const dated: CalendarEntryRow[] = [];
  const undated: CalendarEntryRow[] = [];
  const past: CalendarEntryRow[] = [];
  for (const entry of entries) {
    if (entry.start_date === null) undated.push(entry);
    else if ((entry.end_date ?? entry.start_date) >= today) dated.push(entry);
    else past.push(entry);
  }
  const byStart = (a: CalendarEntryRow, b: CalendarEntryRow) =>
    (a.start_date ?? "").localeCompare(b.start_date ?? "") || a.position - b.position;
  dated.sort(byStart);
  past.sort(byStart);
  undated.sort((a, b) => a.position - b.position);
  return { upcoming: [...dated, ...undated], past };
}

/** Keeps entries whose title, place or Sportity code contains the query (accents and case ignored). */
export function filterCalendarEntries(
  entries: CalendarEntryRow[],
  query: string,
): CalendarEntryRow[] {
  const needle = normalizeName(query);
  if (needle === "") return entries;
  return entries.filter((e) =>
    [e.title, e.place, e.sportity_code].some(
      (v) => v !== null && normalizeName(v).includes(needle),
    ),
  );
}

function levelRank(section: string): number {
  return section === "provincial" ? 0 : section === "regional" ? 1 : 2;
}

/** Sorts like the iOS app: dated entries by start then position, undated last; name and level keep that order on ties. */
export function sortCalendarEntries(
  entries: CalendarEntryRow[],
  sort: CalendarSortKey,
  dir: "asc" | "desc",
  lang: Lang,
): CalendarEntryRow[] {
  const dated = entries
    .filter((e) => e.start_date !== null)
    .sort(
      (a, b) => (a.start_date ?? "").localeCompare(b.start_date ?? "") || a.position - b.position,
    );
  const undated = entries
    .filter((e) => e.start_date === null)
    .sort((a, b) => a.position - b.position);
  if (sort === "dates") {
    return dir === "asc" ? [...dated, ...undated] : [...[...dated].reverse(), ...undated];
  }
  const collator = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
  const indexed = [...dated, ...undated].map((entry, index) => ({ entry, index }));
  indexed.sort((a, b) => {
    const diff =
      sort === "name"
        ? collator.compare(a.entry.title, b.entry.title)
        : levelRank(a.entry.section) - levelRank(b.entry.section);
    if (diff !== 0) return dir === "desc" ? -diff : diff;
    return a.index - b.index;
  });
  return indexed.map((x) => x.entry);
}

/** The days an entry covers, or null when its start is missing or not a real day. */
export function calendarSpan(entry: CalendarEntryRow): { start: string; end: string } | null {
  const start = entry.start_date;
  if (!isRealDay(start)) return null;
  const end = entry.end_date;
  return { start, end: isRealDay(end) && end >= start ? end : start };
}

/** `month` moved by `delta` months, as `YYYY-MM`. */
export function shiftMonth(month: string, delta: number): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}`;
}

/** First and last month the month view can show: the season's span, widened to today's month. */
export function calendarMonthRange(
  entries: CalendarEntryRow[],
  today: string,
): { first: string; last: string } {
  const now = today.slice(0, 7);
  let first = now;
  let last = now;
  let seenFirst = false;
  let seenLast = false;
  for (const entry of entries) {
    const span = calendarSpan(entry);
    if (span === null) continue;
    const s = span.start.slice(0, 7);
    const e = span.end.slice(0, 7);
    if (!seenFirst || s < first) {
      first = s;
      seenFirst = true;
    }
    if (!seenLast || e > last) {
      last = e;
      seenLast = true;
    }
  }
  return { first: first < now ? first : now, last: last > now ? last : now };
}

/** The month shown first: today's if a meet covers it, else the next meet's, else today's. */
export function openingMonth(entries: CalendarEntryRow[], today: string): string {
  const now = today.slice(0, 7);
  let nextStart: string | null = null;
  for (const entry of entries) {
    const span = calendarSpan(entry);
    if (span === null) continue;
    if (span.start.slice(0, 7) <= now && now <= span.end.slice(0, 7)) return now;
    if (span.start > today && (nextStart === null || span.start < nextStart)) {
      nextStart = span.start;
    }
  }
  return nextStart === null ? now : nextStart.slice(0, 7);
}

/** The month's weeks (Sunday first), padded with nulls; each day holds the entries covering it. */
export function monthWeeks(
  month: string,
  entries: CalendarEntryRow[],
): Array<Array<CalendarDayCell | null>> {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const lead = new Date(`${month}-01T00:00:00Z`).getUTCDay();
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const spans = entries.map((entry) => ({ entry, span: calendarSpan(entry) }));
  const cells: Array<CalendarDayCell | null> = Array.from({ length: lead }, () => null);
  for (let day = 1; day <= count; day++) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    cells.push({
      date,
      day,
      entries: spans
        .filter(({ span }) => span !== null && span.start <= date && date <= span.end)
        .map(({ entry }) => entry),
    });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: Array<Array<CalendarDayCell | null>> = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

/** The day to list under the grid: the first with an entry from today on, else the first with one. */
export function defaultCalendarDay(
  weeks: Array<Array<CalendarDayCell | null>>,
  today: string,
): string | null {
  const withEntries = weeks
    .flat()
    .filter((c): c is CalendarDayCell => c !== null && c.entries.length > 0);
  return (withEntries.find((c) => c.date >= today) ?? withEntries[0])?.date ?? null;
}

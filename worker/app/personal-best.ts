// A diver's personal bests, computed from the stored results. Two totals compare only when they
// have the same board, event kind (individual, synchro, mixed synchro), age group, number of dives
// and dive heights.

import type { Provinces } from "../../src/domain/province.ts";
import { normalizeName } from "../../src/match/names.ts";
import { APPARATUS_ORDER, cleanAgeGroup, type Lang } from "../i18n.ts";
import { finalAgeGroup } from "./club-stats.ts";
import {
  type DiverHistoryRow,
  type EntryDiverRow,
  type EntryRow,
  type EventDetail,
  listDiverResults,
} from "./data.ts";

export interface PersonalBest {
  /** The result that set the best: the highest total, and the earliest of equal ones. */
  result: DiverHistoryRow & { apparatus: NonNullable<DiverHistoryRow["apparatus"]> };
  /** The printed age group the total is compared in (`printedAgeGroup`); never empty. */
  ageGroup: string;
  /** The dives the total is made of, those of a carried prelim included. */
  dives: number;
  /** The heights dived from, lowest first ("5M", "7.5M"); empty where the event has one height. */
  heights: string[];
  /** A mixed synchro event, its own event kind. */
  mixed: boolean;
}

/** The boards of the Personal Bests page's switch, in its order. */
export type BestsBoard = "1m" | "3m" | "platform" | "handstand" | "high_diving" | "rip";

export const BESTS_BOARDS: readonly BestsBoard[] = [
  "1m",
  "3m",
  "platform",
  "handstand",
  "high_diving",
  "rip",
];

/** The switch a result is listed under: synchro with the height it is dived from; null for team events and unknown boards. */
export function bestsBoard(apparatus: DiverHistoryRow["apparatus"]): BestsBoard | null {
  if (apparatus === "synchro_3m") return "3m";
  if (apparatus === "synchro_10m") return "platform";
  return apparatus === "team" ? null : apparatus;
}

export interface BestDive {
  result: DiverHistoryRow;
  board: BestsBoard;
  code: string;
  /** The printed dive height, upper case ("5M"); null on a board that prints none. */
  height: string | null;
  points: number;
}

export interface BestsPeriod {
  /** null for all time. */
  year: number | null;
  totals: PersonalBest[];
  dives: BestDive[];
}

/** One stored dive: round, running total, points, printed height, code. */
type StoredDive = [number, number, number, string | null, string];

const ROUND_ORDER = { prelim: 0, semi: 1, repechage: 2, final: 3 } as const;

/**
 * Whether the event alone tells the height of a dive printed without one: a springboard, or a synchro
 * event whose title names 10 m. A synchro title that says only "Platform" can be dived from any height.
 */
function eventGivesHeight({ apparatus, title }: DiverHistoryRow): boolean {
  return (
    apparatus === "1m" ||
    apparatus === "3m" ||
    apparatus === "synchro_3m" ||
    (apparatus === "synchro_10m" && /\b10 ?m\b/i.test(title))
  );
}

const pointsOf = (dives: readonly StoredDive[]): number =>
  dives.reduce((sum, dive) => sum + dive[2], 0);

/**
 * What a result's total is made of, or null when the stored dives do not tell: no dives (a row read
 * from a standings page), a total of 0.00 (nothing was scored), a total that is not the carried points
 * plus the dives' points (a final printed with an unmarked carry, a dive line not read), fewer dives
 * than another entry of the event has (a slot printed with no dive code adds no dive, so the count
 * would be another list's), a dive whose height is not known, or a carry whose dive count the earlier
 * round of the same meet does not give.
 */
function totalMadeOf(
  row: DiverHistoryRow,
  history: readonly DiverHistoryRow[],
  divesOf: (row: DiverHistoryRow) => StoredDive[],
): { dives: number; heights: string[] } | null {
  const own = divesOf(row);
  if (row.total === 0 || own.length === 0 || own.length < (row.event_dives ?? 0)) return null;
  if (Math.abs(row.total - (row.carried_total ?? 0) - pointsOf(own)) >= 0.05) return null;

  let all = own;
  if (row.carried_total !== null) {
    // The carried points are the running total of an earlier round after some number of dives. A C1
    // or C2 prelim leads to the C final, and older booklets print the prelim with no round.
    const group = carryAgeGroup(printedAgeGroup(row));
    let carried: StoredDive[] | null = null;
    for (const earlier of history) {
      if (
        earlier.slug !== row.slug ||
        earlier.apparatus !== row.apparatus ||
        earlier.sex !== row.sex ||
        carryAgeGroup(printedAgeGroup(earlier)) !== group ||
        earlier.round === "final" ||
        earlier.round === "repechage"
      ) {
        continue;
      }
      const dives = divesOf(earlier);
      for (const dive of dives) {
        if (Math.abs(dive[1] - row.carried_total) >= 0.005) continue;
        const upTo = dives.filter((d) => d[0] <= dive[0]);
        // That round itself started from carried points: its dives are not all of them.
        if (Math.abs(pointsOf(upTo) - row.carried_total) >= 0.05) continue;
        // Fewer dives than others of that round: how many the carry holds is not known.
        if (dives.length < (earlier.event_dives ?? 0)) return null;
        // Two possible dive counts: not known.
        if (carried !== null && carried.length !== upTo.length) return null;
        carried = upTo;
      }
    }
    if (carried === null) return null;
    all = [...carried, ...own];
  }

  const heights = new Set<string>();
  for (const dive of all) {
    if (dive[3]) heights.add(dive[3].toUpperCase());
    else if (!eventGivesHeight(row)) return null;
  }
  return {
    dives: all.length,
    heights: [...heights].sort((a, b) => Number.parseFloat(a) - Number.parseFloat(b)),
  };
}

/** Negative when `a` was dived before `b`, as far as meets and rounds tell; undated meets last. */
export function divedBefore(a: DiverHistoryRow, b: DiverHistoryRow): number {
  return (
    (a.start_date ?? "9999").localeCompare(b.start_date ?? "9999") ||
    a.slug.localeCompare(b.slug) ||
    (a.round ? ROUND_ORDER[a.round] : 0) - (b.round ? ROUND_ORDER[b.round] : 0) ||
    a.event_ordinal - b.event_ordinal
  );
}

/**
 * The diver's best score for each dive code on each board and dive height, from individual events:
 * a synchro score is the pair's and a team event is left out, as are exhibition entries and dives
 * that scored nothing. The earliest of equal scores stays. Rows follow the boards, then the dive
 * number, then the height.
 */
export function bestDives(history: readonly DiverHistoryRow[]): BestDive[] {
  const best = new Map<string, BestDive>();
  for (const row of history) {
    const board = bestsBoard(row.apparatus);
    if (board === null || row.status === "exhibition" || row.apparatus?.startsWith("synchro")) {
      continue;
    }
    for (const [, , points, printed, code] of JSON.parse(row.dives) as StoredDive[]) {
      if (points <= 0 || (!printed && !eventGivesHeight(row))) continue;
      const height = printed ? printed.toUpperCase() : null;
      const key = `${board}|${code}|${height ?? ""}`;
      const kept = best.get(key);
      if (
        kept === undefined ||
        points > kept.points ||
        (points === kept.points && divedBefore(row, kept.result) < 0)
      ) {
        best.set(key, { result: row, board, code, height, points });
      }
    }
  }
  return [...best.values()].sort(
    (a, b) =>
      BESTS_BOARDS.indexOf(a.board) - BESTS_BOARDS.indexOf(b.board) ||
      a.code.localeCompare(b.code) ||
      Number.parseFloat(a.height ?? "0") - Number.parseFloat(b.height ?? "0"),
  );
}

/**
 * The Personal Bests page's data: all time first, then each year (of the meet's first day) with a
 * counted total or dive, newest first. A year's bests are computed from that year's results alone.
 */
export function bestsPeriods(history: readonly DiverHistoryRow[], lang: Lang): BestsPeriod[] {
  const byYear = new Map<number, DiverHistoryRow[]>();
  for (const row of history) {
    if (row.start_date === null) continue;
    const year = Number(row.start_date.slice(0, 4));
    if (!Number.isInteger(year)) continue;
    const rows = byYear.get(year);
    if (rows) rows.push(row);
    else byYear.set(year, [row]);
  }
  const period = (year: number | null, rows: readonly DiverHistoryRow[]): BestsPeriod => ({
    year,
    totals: personalBests(rows, lang),
    dives: bestDives(rows),
  });
  return [
    period(null, history),
    ...[...byYear.keys()]
      .sort((a, b) => b - a)
      .map((year) => period(year, byYear.get(year) ?? []))
      .filter((p) => p.totals.length > 0 || p.dives.length > 0),
  ];
}

/**
 * The age group a result prints: the event title's, else the one on the entry's own line with its
 * short forms written as titles write them ("Open T2" is "Open Tier II"); "" when neither names one.
 */
export function printedAgeGroup(row: Pick<DiverHistoryRow, "age_group" | "group_name">): string {
  const title = row.age_group.trim();
  if (title) return title;
  const group = row.group_name.trim();
  // The event's kind, printed in the group's place.
  if (/^(?:Mixed?|High Dive)\b/i.test(group)) return "";
  return group
    .replace(/^[MF]([A-F])$/, "$1")
    .replace(/ T2$/, " Tier II")
    .replace(/ ESP?$/, " Espoir")
    .replace(/ PROV$/, " Provincial");
}

/** An age group as totals are compared by it. */
export function comparisonAgeGroup(ageGroup: string): string {
  return normalizeName(cleanAgeGroup(ageGroup, "en"));
}

/** The compared age group of the final whose carried points an event's dives can be (C1 and C2 give C). */
export function carryAgeGroup(ageGroup: string): string {
  return comparisonAgeGroup(finalAgeGroup(ageGroup));
}

/** Two totals compare when their keys are equal: board, event kind, age group, dives and heights. */
export function comparisonKey({ result, ageGroup, mixed, dives, heights }: PersonalBest): string {
  return `${result.apparatus}|${mixed}|${comparisonAgeGroup(ageGroup)}|${dives}|${heights.join()}`;
}

/** A result whose total compares with others, and what it is made of. */
export interface ComparableTotal<Row extends DiverHistoryRow = DiverHistoryRow>
  extends PersonalBest {
  result: Row & PersonalBest["result"];
}

/**
 * The one rule for which totals count: every result of one diver whose total can be compared, with
 * what it is made of, in `history`'s order. Personal bests, progress, places and the rankings
 * (`rankings.ts`) all start here. `history` is one diver's rows: a carried total's dives are counted
 * from the same diver's earlier round. Ranked and visitor entries count; exhibition entries, team
 * events (a team total is not the diver's own), events with no board, results that print no age group
 * and totals whose dives are not known do not.
 */
export function comparableTotals<Row extends DiverHistoryRow>(
  history: readonly Row[],
): ComparableTotal<Row>[] {
  const parsed = new Map<DiverHistoryRow, StoredDive[]>();
  const divesOf = (row: DiverHistoryRow): StoredDive[] => {
    let dives = parsed.get(row);
    if (!dives) {
      dives = (JSON.parse(row.dives) as StoredDive[]).sort((a, b) => a[0] - b[0]);
      parsed.set(row, dives);
    }
    return dives;
  };

  const totals: ComparableTotal<Row>[] = [];
  for (const row of history) {
    const { apparatus } = row;
    if (row.status === "exhibition" || apparatus === null || apparatus === "team") continue;
    const ageGroup = printedAgeGroup(row);
    if (comparisonAgeGroup(ageGroup) === "") continue;
    const madeOf = totalMadeOf(row, history, divesOf);
    if (madeOf === null) continue;
    totals.push({ result: { ...row, apparatus }, ageGroup, mixed: isMixedSynchro(row), ...madeOf });
  }
  return totals;
}

/** True when `a` is the better of two comparable totals: higher, or as high and dived earlier. */
export function beats(a: DiverHistoryRow, b: DiverHistoryRow): boolean {
  return a.total > b.total || (a.total === b.total && divedBefore(a, b) < 0);
}

/**
 * The diver's best total for each `comparisonKey`, of the totals `comparableTotals` admits. A first
 * result is a best; a later total that only equals it does not replace it. Rows follow
 * APPARATUS_ORDER, then the age group in `lang`'s order, then the number of dives.
 */
export function personalBests(history: readonly DiverHistoryRow[], lang: Lang): PersonalBest[] {
  const best = new Map<string, PersonalBest>();
  for (const total of comparableTotals(history)) {
    const key = comparisonKey(total);
    const kept = best.get(key);
    if (kept === undefined || beats(total.result, kept.result)) best.set(key, total);
  }
  return [...best.values()].sort(compareTotals(lang));
}

/** A mixed synchro event is its own event kind. */
export function isMixedSynchro(row: Pick<DiverHistoryRow, "sex" | "apparatus">): boolean {
  return row.sex === "X" && (row.apparatus?.startsWith("synchro") ?? false);
}

/** The order of best totals: APPARATUS_ORDER, the age group in `lang`'s order, then the dives. */
export function compareTotals(lang: Lang): (a: PersonalBest, b: PersonalBest) => number {
  const collator = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
  return (a, b) =>
    APPARATUS_ORDER.indexOf(a.result.apparatus) - APPARATUS_ORDER.indexOf(b.result.apparatus) ||
    Number(a.mixed) - Number(b.mixed) ||
    collator.compare(cleanAgeGroup(a.ageGroup, lang), cleanAgeGroup(b.ageGroup, lang)) ||
    a.dives - b.dives ||
    collator.compare(a.heights.join(), b.heights.join());
}

/** The divers of an entry who set a personal best with it, each with the number of dives compared. */
export async function entryPersonalBests(
  db: D1Database,
  meetSlug: string,
  event: EventDetail,
  entry: EntryRow,
  divers: EntryDiverRow[],
  provinces: Provinces,
): Promise<Array<{ diver: EntryDiverRow; dives: number }>> {
  if (event.apparatus === null || event.apparatus === "team") return [];
  if (entry.status === "exhibition" || entry.has_dives !== 1) return [];
  const found = await Promise.all(
    divers.map(async (diver) => {
      const best = personalBests(await listDiverResults(db, diver.diver_id, provinces), "en").find(
        (b) =>
          b.result.slug === meetSlug &&
          b.result.event_ordinal === event.source_ordinal &&
          b.result.entry_ordinal === entry.source_ordinal,
      );
      return best ? { diver, dives: best.dives } : null;
    }),
  );
  return found.filter((f) => f !== null);
}

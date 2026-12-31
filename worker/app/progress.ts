// A diver's totals over time, and the place of one total among stored results. Both compare totals
// only as worker/app/personal-best.ts keys them.

import { DEFAULT_PROVINCE } from "../../src/domain/province.ts";
import type { Lang } from "../i18n.ts";
import {
  type DiverHistoryRow,
  type DiverResultsRow,
  getPlacePool,
  type PoolResultRow,
} from "./data.ts";
import {
  carryAgeGroup,
  comparableTotals,
  comparisonAgeGroup,
  comparisonKey,
  divedBefore,
  type PersonalBest,
  personalBests,
} from "./personal-best.ts";

/** One line of the progress chart: the comparable totals of dated meets, oldest first. */
export interface ProgressSeries {
  best: PersonalBest;
  totals: PersonalBest[];
}

/**
 * The diver's lines, in the order of the Personal Bests totals. A line needs two results of dated
 * meets: one total shows no progress.
 */
export function progressSeries(history: readonly DiverHistoryRow[], lang: Lang): ProgressSeries[] {
  const byKey = new Map<string, PersonalBest[]>();
  for (const total of comparableTotals(history)) {
    if (total.result.start_date === null) continue;
    const key = comparisonKey(total);
    const line = byKey.get(key);
    if (line) line.push(total);
    else byKey.set(key, [total]);
  }
  return personalBests(history, lang).flatMap((best) => {
    const totals = byKey.get(comparisonKey(best));
    if (!totals || totals.length < 2) return [];
    return [{ best, totals: totals.sort((a, b) => divedBefore(a.result, b.result)) }];
  });
}

/** 1 plus the number of higher totals, among `of` results; equal totals share a place. */
export interface Place {
  place: number;
  of: number;
  tied: boolean;
}

export interface BestPlace {
  best: PersonalBest;
  ageGroup: Place;
  /** null when the result names no club. */
  club: (Place & { name: string }) | null;
}

function placeOf(total: number, totals: readonly number[]): Place {
  return {
    place: 1 + totals.filter((other) => other > total).length,
    of: totals.length,
    tied: totals.filter((other) => other === total).length > 1,
  };
}

/** One result of a pool: its total, linked club id and printed club. */
type PoolTotal = [number, string | null, string | null];

/** The comparable results among a pool's rows by `comparisonKey`, one for each entry. */
function poolTotals(rows: PoolResultRow[]): Record<string, PoolTotal[]> {
  // What a total is made of is read from its diver's own results (a carried prelim).
  const byDiver = new Map<string, PoolResultRow[]>();
  for (const row of rows) {
    const theirs = byDiver.get(row.diver_id);
    if (theirs) theirs.push(row);
    else byDiver.set(row.diver_id, [row]);
  }
  // By entry, so a synchro pair counts once.
  const byKey = new Map<string, Map<string, PoolTotal>>();
  for (const theirs of byDiver.values()) {
    for (const total of comparableTotals(theirs)) {
      const key = comparisonKey(total);
      let entries = byKey.get(key);
      if (!entries) {
        entries = new Map();
        byKey.set(key, entries);
      }
      const { entry_id, total: points, club_id, club } = total.result;
      entries.set(entry_id, [points, club_id, club]);
    }
  }
  return Object.fromEntries([...byKey].map(([key, entries]) => [key, [...entries.values()]]));
}

/**
 * The places of the result of `history` in one meet, event and entry, among the stored results that
 * compare with it from events of the same sex: in the age group, and among those in the club the
 * result names. Null when that result's total cannot be compared.
 */
export async function bestPlace(
  db: D1Database,
  raw: R2Bucket,
  history: readonly DiverResultsRow[],
  slug: string,
  eventOrdinal: number,
  entryOrdinal: number,
): Promise<BestPlace | null> {
  const best = comparableTotals(history).find(
    ({ result: r }) =>
      r.slug === slug && r.event_ordinal === eventOrdinal && r.entry_ordinal === entryOrdinal,
  );
  if (!best) return null;
  const own = best.result;
  // A total is placed among the results of its own meet's province.
  const province = history.find((r) => r.slug === slug)?.province ?? DEFAULT_PROVINCE;
  const ageGroup = comparisonAgeGroup(best.ageGroup);
  // The C1 and C2 prelims too for a C total: a C final's carried dives are counted from them. And
  // events whose title names no group: their entries can print this one.
  const body = await getPlacePool(
    db,
    raw,
    { apparatus: own.apparatus, sex: own.sex, ageGroup },
    (stored) =>
      stored.trim() === "" ||
      comparisonAgeGroup(stored) === ageGroup ||
      carryAgeGroup(stored) === ageGroup,
    (rows) => JSON.stringify(poolTotals(rows)),
    [province],
  );
  const results = (JSON.parse(body) as Record<string, PoolTotal[]>)[comparisonKey(best)] ?? [];

  // A linked club is the same club by id, a club only printed by its printed name.
  const inClub = ([, clubId, club]: PoolTotal) =>
    own.club_id !== null ? clubId === own.club_id : clubId === null && club === own.club;
  return {
    best,
    ageGroup: placeOf(
      own.total,
      results.map(([total]) => total),
    ),
    club: own.club
      ? {
          name: own.club,
          ...placeOf(
            own.total,
            results.filter(inClub).map(([total]) => total),
          ),
        }
      : null,
  };
}

// A diver's totals over time, and the place of one total among stored results. Both compare totals
// only as worker/app/personal-best.ts keys them.

import type { Lang } from "../i18n.ts";
import { type DiverHistoryRow, listPoolResults, type PoolResultRow } from "./data.ts";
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

/**
 * The places of the result of `history` in one meet, event and entry, among the stored results that
 * compare with it from events of the same sex: in the age group, and among those in the club the
 * result names. Null when that result's total cannot be compared.
 */
export async function bestPlace(
  db: D1Database,
  history: readonly DiverHistoryRow[],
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
  const ageGroup = comparisonAgeGroup(best.ageGroup);
  // The C1 and C2 prelims too for a C total: a C final's carried dives are counted from them. And
  // events whose title names no group: their entries can print this one.
  const rows = await listPoolResults(
    db,
    own.apparatus,
    own.sex,
    (stored) =>
      stored.trim() === "" ||
      comparisonAgeGroup(stored) === ageGroup ||
      carryAgeGroup(stored) === ageGroup,
  );

  // What a total is made of is read from its diver's own results (a carried prelim).
  const byDiver = new Map<string, PoolResultRow[]>();
  for (const row of rows) {
    const theirs = byDiver.get(row.diver_id);
    if (theirs) theirs.push(row);
    else byDiver.set(row.diver_id, [row]);
  }
  const key = comparisonKey(best);
  // One result for each entry, so a synchro pair counts once.
  const pool = new Map<string, PoolResultRow>();
  for (const theirs of byDiver.values()) {
    for (const total of comparableTotals(theirs)) {
      if (comparisonKey(total) !== key) continue;
      pool.set(total.result.entry_id, total.result);
    }
  }
  const results = [...pool.values()];

  // A linked club is the same club by id, a club only printed by its printed name.
  const inClub = (r: PoolResultRow) =>
    own.club_id !== null ? r.club_id === own.club_id : r.club_id === null && r.club === own.club;
  return {
    best,
    ageGroup: placeOf(
      own.total,
      results.map((r) => r.total),
    ),
    club: own.club
      ? {
          name: own.club,
          ...placeOf(
            own.total,
            results.filter(inClub).map((r) => r.total),
          ),
        }
      : null,
  };
}

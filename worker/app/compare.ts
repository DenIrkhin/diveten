// Two divers side by side, from each one's visible results (`listDiverResults`). Totals are
// compared by personal-best.ts's key and exclusions alone: this file adds no rule of its own.

import { APPARATUS_ORDER, type Lang } from "../i18n.ts";
import { type FinalRow, type Medals, medalRule } from "./club-stats.ts";
import type { DiverHistoryRow } from "./data.ts";
import {
  compareTotals,
  comparisonKey,
  isMixedSynchro,
  type PersonalBest,
  personalBests,
} from "./personal-best.ts";
import { meetSeason } from "./season.ts";

/** The first diver's value, then the second's. */
export type Pair<T> = [T, T];

/** The two divers' best totals of one kind; null where a diver has none. */
export type TotalsPair = Pair<PersonalBest | null>;

export interface MedalRow {
  apparatus: DiverHistoryRow["apparatus"];
  mixed: boolean;
  counts: Pair<Medals>;
}

/** One side of a comparison: the diver and their visible results. */
export interface ComparedDiver {
  athlete: { id: string };
  results: readonly DiverHistoryRow[];
}

export interface SharedEvent {
  /** One of the two divers' rows of this event, for its label. */
  event: DiverHistoryRow;
  results: Pair<DiverHistoryRow[]>;
}

export interface SharedMeet {
  slug: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  events: SharedEvent[];
}

export interface Comparison {
  totals: TotalsPair[];
  /** Newest season first; only those with a counted total of either diver. */
  seasons: Array<{ season: string; totals: TotalsPair[] }>;
  medals: MedalRow[];
  /** Newest first, undated last. */
  meets: SharedMeet[];
}

function totalsPairs(
  a: readonly DiverHistoryRow[],
  b: readonly DiverHistoryRow[],
  lang: Lang,
): TotalsPair[] {
  const pairs = new Map<string, TotalsPair>();
  for (const [side, history] of [a, b].entries()) {
    for (const best of personalBests(history, lang)) {
      const key = comparisonKey(best);
      let pair = pairs.get(key);
      if (!pair) {
        pair = [null, null];
        pairs.set(key, pair);
      }
      pair[side] = best;
    }
  }
  const order = compareTotals(lang);
  return [...pairs.values()].sort((x, y) =>
    order((x[0] ?? x[1]) as PersonalBest, (y[0] ?? y[1]) as PersonalBest),
  );
}

function bySeason(history: readonly DiverHistoryRow[]): Map<string, DiverHistoryRow[]> {
  const seasons = new Map<string, DiverHistoryRow[]>();
  for (const row of history) {
    const season = meetSeason(row.start_date);
    if (season === null) continue;
    const rows = seasons.get(season);
    if (rows) rows.push(row);
    else seasons.set(season, [row]);
  }
  return seasons;
}

/** Medals per board and event kind, by the club page's rule (`medalRule`). */
function medalRows(a: ComparedDiver, b: ComparedDiver, finals: readonly FinalRow[]): MedalRow[] {
  const medalOf = medalRule(finals);
  const rows = new Map<string, MedalRow>();
  for (const [side, { athlete, results }] of [a, b].entries()) {
    for (const r of results) {
      const medal = medalOf(r, athlete.id);
      if (!medal) continue;
      const mixed = isMixedSynchro(r);
      const key = `${r.apparatus}|${mixed}`;
      let row = rows.get(key);
      if (!row) {
        row = {
          apparatus: r.apparatus,
          mixed,
          counts: [
            { gold: 0, silver: 0, bronze: 0 },
            { gold: 0, silver: 0, bronze: 0 },
          ],
        };
        rows.set(key, row);
      }
      row.counts[side][medal] += 1;
    }
  }
  const position = (row: MedalRow) =>
    row.apparatus === null ? APPARATUS_ORDER.length : APPARATUS_ORDER.indexOf(row.apparatus);
  return [...rows.values()].sort(
    (x, y) => position(x) - position(y) || Number(x.mixed) - Number(y.mixed),
  );
}

/** The meets both have a visible result in, with each one's results event by event. */
function sharedMeets(a: readonly DiverHistoryRow[], b: readonly DiverHistoryRow[]): SharedMeet[] {
  const slugs = new Set(b.map((r) => r.slug));
  const meets = new Map<string, SharedMeet & { byOrdinal: Map<number, SharedEvent> }>();
  for (const [side, history] of [a, b].entries()) {
    for (const r of history) {
      let meet = meets.get(r.slug);
      if (!meet) {
        // Only the first diver opens a meet, so its order is theirs (newest first).
        if (side === 1 || !slugs.has(r.slug)) continue;
        meet = {
          slug: r.slug,
          name: r.name,
          start_date: r.start_date,
          end_date: r.end_date,
          events: [],
          byOrdinal: new Map(),
        };
        meets.set(r.slug, meet);
      }
      let event = meet.byOrdinal.get(r.event_ordinal);
      if (!event) {
        event = { event: r, results: [[], []] };
        meet.byOrdinal.set(r.event_ordinal, event);
      }
      event.results[side].push(r);
    }
  }
  return [...meets.values()].map(({ byOrdinal, ...meet }) => ({
    ...meet,
    events: [...byOrdinal.values()].sort((x, y) => x.event.event_ordinal - y.event.event_ordinal),
  }));
}

export function compareDivers(
  a: ComparedDiver,
  b: ComparedDiver,
  finals: readonly FinalRow[],
  lang: Lang,
): Comparison {
  const seasonsA = bySeason(a.results);
  const seasonsB = bySeason(b.results);
  return {
    totals: totalsPairs(a.results, b.results, lang),
    seasons: [...new Set([...seasonsA.keys(), ...seasonsB.keys()])]
      .sort()
      .reverse()
      .map((season) => ({
        season,
        totals: totalsPairs(seasonsA.get(season) ?? [], seasonsB.get(season) ?? [], lang),
      }))
      .filter((s) => s.totals.length > 0),
    medals: medalRows(a, b, finals),
    meets: sharedMeets(a.results, b.results),
  };
}

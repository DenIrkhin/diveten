// Rankings across athletes: the season ranking and a club's best results ("best in DiveTen").
// Which totals count and which compare is the personal bests' rule (`comparableTotals`); across
// athletes, women's, men's and mixed events are ranked apart too. Only published meets and entries
// with no hidden diver reach these functions (`getSeasonRanking`, `getClubBests`).

import type { EventTable } from "../db.ts";
import { APPARATUS_ORDER, cleanAgeGroup, type Lang } from "../i18n.ts";
import type { DiverHistoryRow } from "./data.ts";
import {
  beats,
  type ComparableTotal,
  comparableTotals,
  comparisonKey,
  divedBefore,
} from "./personal-best.ts";

/** One diver of one entry, as `rankingSql` reads it. */
export interface RankingSourceRow extends DiverHistoryRow {
  entry_id: string;
  diver_id: string;
  display_name: string;
}

export interface RankingRow {
  /** Equal totals share a rank; the next one skips it (1, 1, 3). */
  rank: number;
  /** The diver, or the two divers of a synchro pair in printed order. */
  athletes: Array<{ id: string; name: string }>;
  total: number;
  result: {
    slug: string;
    name: string;
    city: string | null;
    start_date: string | null;
    end_date: string | null;
    event_ordinal: number;
    title: string;
    sex: "F" | "M" | "X" | null;
    age_group: string;
    apparatus: NonNullable<EventTable["apparatus"]>;
    round: EventTable["round"];
    entry_ordinal: number;
    rank: number | null;
    total: number;
    status: DiverHistoryRow["status"];
    club: string | null;
    club_id: string | null;
    has_dives: number;
  };
}

/** Totals that compare with each other, best first. */
export interface RankingList {
  sex: "F" | "M" | "X" | null;
  apparatus: NonNullable<EventTable["apparatus"]>;
  mixed: boolean;
  /** The age group as printed on the top result. */
  ageGroup: string;
  dives: number;
  heights: string[];
  rows: RankingRow[];
}

type Total = ComparableTotal<RankingSourceRow>;

/**
 * One list per sex and comparable key, each athlete (or synchro pair) once with their best total,
 * earliest of equal ones. Lists are unordered (`sortRankingLists` orders them for a language).
 */
export function rankingLists(rows: readonly RankingSourceRow[]): RankingList[] {
  const byDiver = new Map<string, RankingSourceRow[]>();
  const entryDivers = new Map<string, Array<{ id: string; name: string }>>();
  for (const row of rows) {
    const history = byDiver.get(row.diver_id);
    if (history) history.push(row);
    else byDiver.set(row.diver_id, [row]);
    const athlete = { id: row.diver_id, name: row.display_name };
    const divers = entryDivers.get(row.entry_id);
    if (divers) divers.push(athlete);
    else entryDivers.set(row.entry_id, [athlete]);
  }

  // List key, then competitor (the diver, or the pair of a synchro entry), to their best total.
  const lists = new Map<string, Map<string, Total>>();
  for (const history of byDiver.values()) {
    for (const total of comparableTotals(history)) {
      const { result } = total;
      const listKey = `${result.sex}|${comparisonKey(total)}`;
      let list = lists.get(listKey);
      if (!list) {
        list = new Map();
        lists.set(listKey, list);
      }
      const competitor = result.apparatus.startsWith("synchro")
        ? (entryDivers.get(result.entry_id) ?? [])
            .map((d) => d.id)
            .sort()
            .join("+")
        : result.diver_id;
      const kept = list.get(competitor);
      if (kept === undefined || beats(result, kept.result)) list.set(competitor, total);
    }
  }

  return [...lists.values()].map((list) => {
    const best = [...list.values()].sort(
      (a, b) =>
        b.result.total - a.result.total ||
        divedBefore(a.result, b.result) ||
        a.result.display_name.localeCompare(b.result.display_name, "fr"),
    );
    const [top] = best;
    let rank = 0;
    return {
      sex: top.result.sex,
      apparatus: top.result.apparatus,
      mixed: top.mixed,
      ageGroup: top.result.age_group,
      dives: top.dives,
      heights: top.heights,
      rows: best.map(({ result: r }, index) => {
        if (index === 0 || r.total !== best[index - 1].result.total) rank = index + 1;
        return {
          rank,
          athletes: entryDivers.get(r.entry_id) ?? [],
          total: r.total,
          result: {
            slug: r.slug,
            name: r.name,
            city: r.city,
            start_date: r.start_date,
            end_date: r.end_date,
            event_ordinal: r.event_ordinal,
            title: r.title,
            sex: r.sex,
            age_group: r.age_group,
            apparatus: r.apparatus,
            round: r.round,
            entry_ordinal: r.entry_ordinal,
            rank: r.rank,
            total: r.total,
            status: r.status,
            club: r.club,
            club_id: r.club_id,
            has_dives: r.has_dives,
          },
        };
      }),
    };
  });
}

/** Each list cut to its first place (every holder of an equal top total). */
export function topOfEach(lists: readonly RankingList[]): RankingList[] {
  return lists.map((list) => ({ ...list, rows: list.rows.filter((row) => row.rank === 1) }));
}

const AGE_GROUP_ORDER = ["senior", "open"];
const SEX_ORDER = ["F", "M", "X", null];

/** Senior, Open, then the other age groups by name. */
export function compareAgeGroups(a: string, b: string, lang: Lang): number {
  const place = (group: string) => {
    const index = AGE_GROUP_ORDER.indexOf(group.split(" ")[0].toLowerCase());
    return index < 0 ? AGE_GROUP_ORDER.length : index;
  };
  const left = cleanAgeGroup(a, lang);
  const right = cleanAgeGroup(b, lang);
  return (
    place(left) - place(right) ||
    left.localeCompare(right, lang, { sensitivity: "base", numeric: true })
  );
}

/** By age group, then board, sex, number of dives and heights. */
export function sortRankingLists(lists: readonly RankingList[], lang: Lang): RankingList[] {
  return [...lists].sort(
    (a, b) =>
      compareAgeGroups(a.ageGroup, b.ageGroup, lang) ||
      APPARATUS_ORDER.indexOf(a.apparatus) - APPARATUS_ORDER.indexOf(b.apparatus) ||
      SEX_ORDER.indexOf(a.sex) - SEX_ORDER.indexOf(b.sex) ||
      Number(a.mixed) - Number(b.mixed) ||
      a.dives - b.dives ||
      a.heights.join().localeCompare(b.heights.join(), "en", { numeric: true }),
  );
}

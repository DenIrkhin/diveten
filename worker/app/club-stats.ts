// What a club page adds up from the club's own result rows. Only published meets and entries with
// no hidden diver reach these functions (`listClubStatsRows`).
import type { EntryTable, EventTable } from "../db.ts";
import { meetSeason } from "./season.ts";

/** One diver of one of the club's entries, newest meet first. */
export interface ClubStatsRow {
  entry_id: string;
  rank: number | null;
  total: number;
  carried_total: number | null;
  status: EntryTable["status"];
  diver_id: string;
  display_name: string;
  meet_id: string;
  slug: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  event_ordinal: number;
  entry_ordinal: number;
  sex: "F" | "M" | "X" | null;
  age_group: string;
  apparatus: EventTable["apparatus"];
  round: EventTable["round"];
}

/** A final of a meet the club attended, once per diver in it (`null` for a final with none). */
export interface ClubFinalRow
  extends Pick<ClubStatsRow, "meet_id" | "sex" | "age_group" | "apparatus"> {
  diver_id: string | null;
}

export interface Medals {
  gold: number;
  silver: number;
  bronze: number;
}

export interface ClubBestAthlete {
  id: string;
  name: string;
  medals: Medals;
  /** The diver's highest total on this apparatus, without carried points; null when none counts. */
  best: {
    total: number;
    sex: "F" | "M" | "X" | null;
    ageGroup: string;
    eventOrdinal: number;
    meet: { slug: string; name: string; startDate: string | null; endDate: string | null };
  } | null;
}

export interface ClubStats {
  medals: Medals;
  /** Seasons with a dated meet, newest first. */
  seasons: Array<{ season: string; meetCount: number; athleteCount: number; medals: Medals }>;
  ageGroups: Array<{ ageGroup: string; athleteCount: number }>;
  bestByApparatus: Array<{
    apparatus: NonNullable<EventTable["apparatus"]>;
    athletes: ClubBestAthlete[];
  }>;
}

/** Divers shown per apparatus. */
export const BEST_PER_APPARATUS = 3;

// A team's total is not one diver's result, so `team` has no best list.
const BEST_APPARATUS: ReadonlyArray<NonNullable<EventTable["apparatus"]>> = [
  "1m",
  "3m",
  "platform",
  "synchro_3m",
  "synchro_10m",
  "handstand",
  "high_diving",
  "rip",
];

const AGE_GROUP_ORDER = ["Senior", "Open", "A", "B", "C", "D", "E", "F"];

/**
 * The age group of an event's printed label: the letter of `A`…`F` (a birth-year half `C1` or a tier
 * `C - Group Tier II` counts as `C`), `Open`, `Senior`, or an age range as `12-14`; null for a
 * label that names no age ("Other", "Artistic", empty).
 */
export function ageGroupOf(label: string): string | null {
  const text = label.trim();
  const letter = /^([A-F])\d?\b/i.exec(text);
  if (letter) return letter[1].toUpperCase();
  const range = /^(\d{1,2})\s*-\s*(\d{1,2})\b/.exec(text);
  if (range) return `${range[1]}-${range[2]}`;
  if (/^open\b/i.test(text)) return "Open";
  if (/^senior\b/i.test(text)) return "Senior";
  return null;
}

/**
 * What ties a preliminary to its final: meet, sex, board and age group, with a birth-year half
 * (`C1`, `C2`) read as its letter, since those prelims share one final.
 */
function eventKey(row: Omit<ClubFinalRow, "diver_id">): string {
  const group = row.age_group
    .trim()
    .replace(/^([A-F])\d\b/i, "$1")
    .toUpperCase();
  return `${row.meet_id}|${row.sex}|${row.apparatus}|${group}`;
}

/**
 * A diver's place in a final of one meet, sex, board and age group, whatever tier or division words
 * its label adds: a booklet can call a preliminary "D - Groupe Espoir" and its final "D - Groupe".
 */
function finalistKey(row: Omit<ClubFinalRow, "diver_id">, diverId: string): string {
  return `${row.meet_id}|${row.sex}|${row.apparatus}|${ageGroupOf(row.age_group)}|${diverId}`;
}

/**
 * The medal an entry won: rank 1 to 3 of a ranked entry (not a visitor or exhibition) in the round
 * that decides the event. A booklet calls many single rounds "Prelims", so a preliminary or a round
 * with no name decides unless its meet has a final of the same event, or its diver went on to a
 * final of that sex, board and age group.
 */
function medalOf(
  row: ClubStatsRow,
  finals: ReadonlySet<string>,
  finalists: ReadonlySet<string>,
): keyof Medals | null {
  if (row.status !== "ranked" || row.rank === null || row.rank < 1 || row.rank > 3) return null;
  if (row.round !== "final") {
    if (row.round !== null && row.round !== "prelim") return null;
    if (finals.has(eventKey(row)) || finalists.has(finalistKey(row, row.diver_id))) return null;
  }
  return row.rank === 1 ? "gold" : row.rank === 2 ? "silver" : "bronze";
}

const noMedals = (): Medals => ({ gold: 0, silver: 0, bronze: 0 });

function getOrAdd<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) {
    value = make();
    map.set(key, value);
  }
  return value;
}

/**
 * The club's medals, seasons, age groups and best divers by apparatus. A synchro or team entry
 * counts one medal for the club and one for each of its divers. `rows` come newest meet first, so
 * an equal best total keeps the newer one.
 */
export function clubStats(
  rows: readonly ClubStatsRow[],
  finalRows: readonly ClubFinalRow[],
): ClubStats {
  const finals = new Set(finalRows.map(eventKey));
  const finalists = new Set(
    finalRows.flatMap((f) => (f.diver_id === null ? [] : [finalistKey(f, f.diver_id)])),
  );
  const medals = noMedals();
  const counted = new Set<string>();
  const seasons = new Map<string, { meets: Set<string>; divers: Set<string>; medals: Medals }>();
  const ageGroups = new Map<string, Set<string>>();
  const boards = new Map<NonNullable<EventTable["apparatus"]>, Map<string, ClubBestAthlete>>();

  for (const row of rows) {
    const medal = medalOf(row, finals, finalists);
    const seasonName = meetSeason(row.start_date);
    const season =
      seasonName === null
        ? null
        : getOrAdd(seasons, seasonName, () => ({
            meets: new Set<string>(),
            divers: new Set<string>(),
            medals: noMedals(),
          }));
    season?.meets.add(row.meet_id);
    season?.divers.add(row.diver_id);
    if (medal && !counted.has(row.entry_id)) {
      counted.add(row.entry_id);
      medals[medal] += 1;
      if (season) season.medals[medal] += 1;
    }

    const ageGroup = ageGroupOf(row.age_group);
    if (ageGroup) getOrAdd(ageGroups, ageGroup, () => new Set<string>()).add(row.diver_id);

    if (row.apparatus === null) continue;
    const board = getOrAdd(boards, row.apparatus, () => new Map<string, ClubBestAthlete>());
    const athlete = getOrAdd(board, row.diver_id, () => ({
      id: row.diver_id,
      name: row.display_name,
      medals: noMedals(),
      best: null,
    }));
    if (medal) athlete.medals[medal] += 1;
    // A carried total holds points from an earlier round, so it compares with no other total.
    if (
      row.status !== "exhibition" &&
      row.carried_total === null &&
      row.total > (athlete.best?.total ?? 0)
    ) {
      athlete.best = {
        total: row.total,
        sex: row.sex,
        ageGroup: row.age_group,
        eventOrdinal: row.event_ordinal,
        meet: {
          slug: row.slug,
          name: row.name,
          startDate: row.start_date,
          endDate: row.end_date,
        },
      };
    }
  }

  const groupOrder = (group: string) => {
    const index = AGE_GROUP_ORDER.indexOf(group);
    return index < 0 ? AGE_GROUP_ORDER.length : index;
  };

  return {
    medals,
    seasons: [...seasons]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([season, s]) => ({
        season,
        meetCount: s.meets.size,
        athleteCount: s.divers.size,
        medals: s.medals,
      })),
    ageGroups: [...ageGroups]
      .sort(
        ([a], [b]) => groupOrder(a) - groupOrder(b) || a.localeCompare(b, "en", { numeric: true }),
      )
      .map(([ageGroup, divers]) => ({ ageGroup, athleteCount: divers.size })),
    bestByApparatus: BEST_APPARATUS.flatMap((apparatus) => {
      const athletes = [...(boards.get(apparatus)?.values() ?? [])]
        .filter((a) => a.best !== null || a.medals.gold + a.medals.silver + a.medals.bronze > 0)
        .sort(
          (a, b) =>
            b.medals.gold - a.medals.gold ||
            b.medals.silver - a.medals.silver ||
            b.medals.bronze - a.medals.bronze ||
            (b.best?.total ?? 0) - (a.best?.total ?? 0) ||
            a.name.localeCompare(b.name, "fr"),
        )
        .slice(0, BEST_PER_APPARATUS);
      return athletes.length > 0 ? [{ apparatus, athletes }] : [];
    }),
  };
}

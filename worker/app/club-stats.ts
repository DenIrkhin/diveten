// What a club page adds up from the club's own result rows. Only published meets and entries with
// no hidden diver reach these functions (`getClubStats`). The medal rule (`medalRule`) is also the
// compare page's.
import type { EntryTable, EventTable } from "../db.ts";
import { meetSeason } from "./season.ts";

/** One diver of one of the club's entries. */
export interface ClubStatsRow {
  entry_id: string;
  rank: number | null;
  status: EntryTable["status"];
  diver_id: string;
  display_name: string;
  slug: string;
  start_date: string | null;
  sex: "F" | "M" | "X" | null;
  age_group: string;
  apparatus: EventTable["apparatus"];
  round: EventTable["round"];
}

/** What of an entry decides its medal. */
export type MedalEntry = Pick<
  ClubStatsRow,
  "slug" | "sex" | "age_group" | "apparatus" | "round" | "status" | "rank"
>;

/** A final of a meet, once per diver in it (`null` for a final with none). */
export interface FinalRow extends Pick<ClubStatsRow, "slug" | "sex" | "age_group" | "apparatus"> {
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

// `team` has no best list.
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
 * The age group of the final an event's divers go on to: a birth-year half (`C1`, `C2`) is read as
 * its letter, since those prelims share one final.
 */
export function finalAgeGroup(label: string): string {
  return label
    .trim()
    .replace(/^([A-F])\d\b/i, "$1")
    .toUpperCase();
}

/** What ties a preliminary to its final: meet, sex, board and the final's age group. */
function eventKey(row: Omit<FinalRow, "diver_id">): string {
  return `${row.slug}|${row.sex}|${row.apparatus}|${finalAgeGroup(row.age_group)}`;
}

/**
 * A diver's place in a final of one meet, sex, board and age group, whatever tier or division words
 * its label adds: a booklet can call a preliminary "D - Groupe Espoir" and its final "D - Groupe".
 */
function finalistKey(row: Omit<FinalRow, "diver_id">, diverId: string): string {
  return `${row.slug}|${row.sex}|${row.apparatus}|${ageGroupOf(row.age_group)}|${diverId}`;
}

/**
 * The medal a diver's entry won: rank 1 to 3 of a ranked entry (not a visitor or exhibition) in the
 * round that decides the event. A booklet calls many single rounds "Prelims", so a preliminary or a
 * round with no name decides unless its meet has a final of the same event, or its diver went on to
 * a final of that sex, board and age group. `finalRows` are the finals of the entries' meets.
 */
export function medalRule(
  finalRows: readonly FinalRow[],
): (entry: MedalEntry, diverId: string) => keyof Medals | null {
  const finals = new Set(finalRows.map(eventKey));
  const finalists = new Set(
    finalRows.flatMap((f) => (f.diver_id === null ? [] : [finalistKey(f, f.diver_id)])),
  );
  return (entry, diverId) => {
    const { rank, round } = entry;
    if (entry.status !== "ranked" || rank === null || rank < 1 || rank > 3) return null;
    if (round !== "final") {
      if (round !== null && round !== "prelim") return null;
      if (finals.has(eventKey(entry)) || finalists.has(finalistKey(entry, diverId))) return null;
    }
    return rank === 1 ? "gold" : rank === 2 ? "silver" : "bronze";
  };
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
 * The club's medals, seasons, age groups and medalists by apparatus. A synchro or team entry counts
 * one medal for the club and one for each of its divers. No total is compared: the lists rank by
 * medals, then name.
 */
export function clubStats(
  rows: readonly ClubStatsRow[],
  finalRows: readonly FinalRow[],
): ClubStats {
  const medalOf = medalRule(finalRows);
  const medals = noMedals();
  const counted = new Set<string>();
  const seasons = new Map<string, { meets: Set<string>; divers: Set<string>; medals: Medals }>();
  const ageGroups = new Map<string, Set<string>>();
  const boards = new Map<NonNullable<EventTable["apparatus"]>, Map<string, ClubBestAthlete>>();

  for (const row of rows) {
    const medal = medalOf(row, row.diver_id);
    const seasonName = meetSeason(row.start_date);
    const season =
      seasonName === null
        ? null
        : getOrAdd(seasons, seasonName, () => ({
            meets: new Set<string>(),
            divers: new Set<string>(),
            medals: noMedals(),
          }));
    season?.meets.add(row.slug);
    season?.divers.add(row.diver_id);
    if (medal && !counted.has(row.entry_id)) {
      counted.add(row.entry_id);
      medals[medal] += 1;
      if (season) season.medals[medal] += 1;
    }

    const ageGroup = ageGroupOf(row.age_group);
    if (ageGroup) getOrAdd(ageGroups, ageGroup, () => new Set<string>()).add(row.diver_id);

    if (!medal || row.apparatus === null) continue;
    const board = getOrAdd(boards, row.apparatus, () => new Map<string, ClubBestAthlete>());
    const athlete = getOrAdd(board, row.diver_id, () => ({
      id: row.diver_id,
      name: row.display_name,
      medals: noMedals(),
    }));
    athlete.medals[medal] += 1;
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
        .sort(
          (a, b) =>
            b.medals.gold - a.medals.gold ||
            b.medals.silver - a.medals.silver ||
            b.medals.bronze - a.medals.bronze ||
            a.name.localeCompare(b.name, "fr"),
        )
        .slice(0, BEST_PER_APPARATUS);
      return athletes.length > 0 ? [{ apparatus, athletes }] : [];
    }),
  };
}
